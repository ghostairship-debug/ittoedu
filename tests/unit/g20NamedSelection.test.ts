// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { namedSelectionFiles, sceneTarget } from '../helpers/g20NamedSelectionFixture'
import { programSession } from '../helpers/glxProgramSession'
import { captureSelection, SelectionContextController, selectionReference } from '../../src/renderer/workbench/SelectionContextController'
import { executionDocumentReferenceSchema } from '../../src/shared/workbench/executionDesktop'
import { glxObservationTarget, sameObservationTarget } from '../../src/shared/workbench/viewObservation'

it('pins the selected GLX state without granting its base, another state, a sibling or the whole file', async () => {
  const h = await programSession(namedSelectionFiles())
  const before = h.owner.read(), named = sceneTarget('common', 'a'), other = sceneTarget('common', 'b')
  const capture = captureSelection(before, [named, sceneTarget('first', 'a')], 'A 说明')
  const controller = new SelectionContextController(async () => h.owner.read())
  const reference = executionDocumentReferenceSchema.parse(selectionReference(capture, false))
  controller.setManual(h.documentId, capture)
  controller.setPinned([reference])
  controller.setManual(h.documentId, captureSelection(before, [other], 'B 说明'))
  expect(controller.getPinned(h.documentId)?.targets).toEqual(capture.targets)
  expect(reference.writable).toEqual([])
  const tools = h.host.tools
  for (const writable of [reference.writable, [named]]) {
    const runId = randomUUID()
    await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable }] })
    try {
      const issue = (target: typeof named) => tools.issueWritableTargetWithinGrant(runId, h.documentId, target)
      for (const target of [other, sceneTarget('common', null), sceneTarget('first', 'a')]) expect(await issue(target)).toBeNull()
      expect(await issue(named)).toEqual(writable.length ? expect.any(String) : null)
      expect(await tools.execute(runId, randomUUID(), { name: 'file.patch', input: {
        source: 'project', path: 'common.html', oldText: '共用说明', newText: '越权',
      } })).toMatchObject({ kind: 'error' })
      expect(h.owner.read()).toMatchObject({ model: before.model, revision: before.revision, undoDepth: 0, redoDepth: 0 })
    } finally { await tools.stop(runId) }
  }
})

it('distinguishes the initial state, another state and all blocks and refuses missing state fallback', async () => {
  const h = await programSession(namedSelectionFiles()), snapshot = h.owner.read()
  const a = glxObservationTarget(snapshot, {})!, b = glxObservationTarget(snapshot, { stateId: 'b' })!
  expect(a).toMatchObject({ locationId: 'start', stateId: 'a' })
  expect(sameObservationTarget(a, b)).toBe(false)
  expect(sameObservationTarget(a, glxObservationTarget(snapshot, { stateId: null })!)).toBe(false)
  expect(glxObservationTarget(snapshot, { stateId: 'missing' })).toBeUndefined()
  expect(() => captureSelection(snapshot, [sceneTarget('common', 'missing')], '失效')).toThrow()
})
