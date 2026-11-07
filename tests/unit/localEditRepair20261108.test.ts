// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { testContainerInstance } from '../helpers/glxWorkFixture'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import type { JsonObject } from '../../src/shared/contracts/component-platform'

async function fixture() {
  const project = createBlankCourseProjectV10('Feedback repair'), surface = testContainerInstance(project, 0)
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('No implicit save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'feedback.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async source() { throw new Error('No external source requested') },
    async apply(input) {
      return new ContentApplyService({
        session: { project: () => input.baseline.model.project, resources: () => input.baseline.model.resources,
          dispatch: async command => {
            input.assertActive()
            return session.execute({ documentId: session.documentId, epoch: input.baseline.epoch,
              baseRevision: session.read().revision, operationId: input.operationId, requestDigest: input.requestDigest,
              actor: input.actor, runId: input.runId, runLeaseId: input.runLeaseId, mutation: { type: 'command', command } })
          } },
        async measure() { throw new Error('Data patch does not measure HTML') },
        compilation: { async compile() { throw new Error('Data patch does not compile Source') } },
      }).apply(input.request)
    },
  } }), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const target = await gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId: surface.id })
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  const snapshot = () => {
    const state = session.read()
    if (state.model.kind !== 'course-v10') throw new Error('Expected GLX')
    return { ...state, model: state.model }
  }
  const created = await call('object.insert', { target, kind: 'choice', choice: {
    options: [{ text: '15%', correct: true }, { text: '20%' }], feedback: { success: '按总量计算，不能简单平均，因为基数不同。' },
  } })
  if (created.kind !== 'document-operation') throw new Error(JSON.stringify(created))
  const instanceId = created.products![0].instanceId, current = snapshot()
  const path = componentProjectFiles(current.model.project, current.model.resources).find(file => file.kind === 'data'
    && file.target?.kind === 'instance' && file.target.instanceId === instanceId)!.path
  await call('project.read', { path })
  return { session, snapshot, call, instanceId, path }
}

it('applies a short textual data edit without transporting option IDs, preserving human geometry in one commit', async () => {
  const h = await fixture(), read = h.snapshot(), instance = read.model.project.instances[h.instanceId]
  const humanFrame = { ...instance.frame!, transform: [1, 0, 0, 1, 73, 19] as [number, number, number, number, number, number] }
  await h.session.execute({ documentId: h.session.documentId, epoch: read.epoch, baseRevision: read.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(read.model.project,
      [{ type: 'frame.set', instanceId: h.instanceId, frame: humanFrame }]) } })
  const before = h.snapshot()
  const result = await h.call('project.apply', { path: h.path, edits: [{ old: '因为基数不同。', new: '因为基数不同。先查漏，再节电。' }] })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  const after = h.snapshot(), changed = after.model.project.instances[h.instanceId]
  expect(changed.data).toEqual({ ...instance.data as JsonObject, success: '按总量计算，不能简单平均，因为基数不同。先查漏，再节电。' })
  expect(changed.frame).toEqual(humanFrame)
  expect(after.model.project.definitions).toEqual(before.model.project.definitions)
  expect(after.revision).toBe(before.revision + 1)
})

it('returns only the corrected intent for the actual mistaken edits call, so its original patch can be reused', async () => {
  const h = await fixture(), before = h.snapshot()
  const input = { path: h.path, intent: 'edits', edits: [{ old: '因为基数不同。', new: '因为基数不同。先查漏，再节电。' }] }
  const rejected = await h.call('project.apply', input)
  expect(rejected).toMatchObject({ kind: 'error', code: 'invalid-input', data: {
    inputField: 'intent', repair: { kind: 'input', inputChanges: { intent: 'content' } },
  } })
  expect(h.snapshot()).toEqual(before)
  if (rejected.kind !== 'error') throw new Error('Expected admission rejection')
  const repair = (rejected.data as { repair: { inputChanges: Record<string, unknown> } }).repair
  expect(repair).not.toHaveProperty('read')
  expect(repair).not.toHaveProperty('example')
  expect(JSON.stringify(repair)).not.toContain('option_')
  expect(await h.call('project.apply', { ...input, ...repair.inputChanges })).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  expect(h.snapshot().model.project.instances[h.instanceId].data).toMatchObject({ success: expect.stringContaining('先查漏，再节电。') })
})

it('keeps mismatch and ambiguous original text rejected without side effects', async () => {
  const h = await fixture(), before = h.snapshot()
  expect(await h.call('project.apply', { path: h.path, edits: [{ old: '未读取的猜测文字', new: '替换' }] }))
    .toMatchObject({ kind: 'error', code: 'edit-mismatch' })
  expect(await h.call('project.apply', { path: h.path, edits: [{ old: 'option_', new: 'different_' }] }))
    .toMatchObject({ kind: 'error', code: 'edit-ambiguous' })
  expect(h.snapshot()).toEqual(before)
})
