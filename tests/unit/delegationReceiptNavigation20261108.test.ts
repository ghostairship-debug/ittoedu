// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import { projectCurrentToolResult, projectFinalDeliveryContext } from '../../src/main/workbench/execution/ExecutionContextProjection'
import type { ProgrammaticJournalEntry } from '../../src/shared/workbench/programmatic'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareCourseElementEdits } from '../../src/core/course/courseElementInsertion'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'

const sourceId = 'run:receipt-navigation:39'
const payload = (result: ToolResult): Record<string, any> => {
  expect(result.kind, JSON.stringify(result)).toBe('read')
  return (result as Extract<ToolResult, { kind: 'read' }>).data as Record<string, any>
}
const apply = (files: unknown[], path = 'pages/02-场所用水对比.html', extra = {}) => ({ kind: 'read', data: {
  path, commit: 'committed', insertedIds: ['new-object'], currentRevision: 2, files, ...extra,
} }) as ToolResult
const file = (path: string, type = 'data') => ({ path, type, summary: 'repeated directory metadata '.repeat(35),
  frame: { width: 528, height: 390, transform: [1, 0, 0, 1, 22, 83.5] }, note: 'editable source metadata '.repeat(20) })
const final = (result: ToolResult) => {
  const tool = { callId: 'apply', call: { name: 'project.apply', input: {} }, result } as ProgrammaticJournalEntry
  const projected = projectCurrentToolResult(tool, [tool], sourceId)!
  const content = projectFinalDeliveryContext('receipt-navigation', [{ role: 'tool', tool_call_id: 'apply', content: JSON.stringify(projected) }])[0]!.content
  expect(typeof content).toBe('string')
  expect(Buffer.byteLength(content as string)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
  return JSON.parse(content as string) as ToolResult
}

it('keeps data-file navigation for every content operation through both bounds instead of losing the T16 chart/table descendants', () => {
  const paths = ['pages/02-场所用水对比/04-Web 内容/03-图表.data.json', 'pages/02-场所用水对比/05-Web 内容/02-表格.data.json']
  // T16 shape: four page operations, the second has 57 directory entries and nested native data paths.
  const operations = Array.from({ length: 4 }, (_, operationIndex) => {
    const dataPaths = operationIndex === 1 ? [...Array.from({ length: 11 }, (_, i) => `pages/02-场所用水对比/${i}.data.json`), ...paths]
      : Array.from({ length: operationIndex === 0 ? 19 : 1 }, (_, i) => `pages/0${operationIndex + 1}/object-${i}.data.json`)
    const files = [...dataPaths.map(path => file(path)), ...Array.from({ length: operationIndex === 1 ? 44 : 25 }, (_, i) => file(`pages/0${operationIndex + 1}/${i}.view.js`, 'source'))]
    return apply(files, `pages/0${operationIndex + 1}.html`, { operationIndex, generatedSource: { content: 'large-author-source'.repeat(5000), complete: true } })
  })
  const raw = { kind: 'read', data: { commit: 'committed', insertedIds: ['new'],
    diagnostics: Array.from({ length: 27 }, () => ({ severity: 'warning', message: 'keep actual diagnostic '.repeat(30) })), operations } } as ToolResult
  const before = structuredClone(raw)
  for (const projected of [modelToolResult('project.apply', raw, { sourceId }), final(raw)]) {
    const navigation = payload(projected).fileNavigation
    expect(navigation).toHaveLength(4)
    expect(navigation[1]).toMatchObject({ operationIndex: 1, path: 'pages/02.html' })
    expect(navigation[1].files).toEqual(expect.arrayContaining(paths.map(path => ({ path, type: 'data' }))))
    expect(navigation[0].files.every((f: any) => f.path.startsWith('pages/01/'))).toBe(true)
    expect(modelJsonBytes(projected)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    expect((projected as any).modelDelivery).toMatchObject({ complete: false })
    expect(JSON.stringify(navigation)).not.toContain('large-author-source')
  }
  expect(raw).toEqual(before)
})

it('keeps explicit operation and populated-surface ownership without turning failed or arbitrary reads into creation navigation', () => {
  const raw = apply([], 'pages', { operations: [
    { kind: 'read', data: { commit: 'committed', insertedIds: ['page-a', 'page-b'], path: 'pages', operationIndex: 7,
      targets: [{ surfaceId: 'empty' }, { surfaceId: 'page-a' }, { surfaceId: 'page-b' }], contents: [
        { ...payload(apply([{ ...file('pages/A/chart.data.json'), target: 'observed-chart', writable: true }])), surfaceId: 'page-a' },
        { ...payload(apply([{ ...file('pages/B/table.data.json'), target: 'observed-table', writable: false }])), surfaceId: 'page-b' },
      ] } },
    { kind: 'error', code: 'conflict', message: 'not committed' },
    { kind: 'read', data: { commit: 'unknown', insertedIds: ['unknown'], path: 'pages/unknown', files: [file('unknown.data.json')] } },
  ] })
  const navigation = payload(final(raw)).fileNavigation
  expect(navigation).toEqual([
    { operationIndex: 7, surfaceId: 'page-a', path: 'pages/02-场所用水对比.html', commit: 'committed', files: [{ path: 'pages/A/chart.data.json', type: 'data', target: 'observed-chart', writable: true }] },
    { operationIndex: 7, surfaceId: 'page-b', path: 'pages/02-场所用水对比.html', commit: 'committed', files: [{ path: 'pages/B/table.data.json', type: 'data', target: 'observed-table', writable: false }] },
  ])
  const arbitrary = { kind: 'read', data: { files: [file('user-authored.data.json')] } } as ToolResult
  expect(payload(modelToolResult('project.read', arbitrary)).fileNavigation).toBeUndefined()
  expect(payload(modelToolResult('project.apply', arbitrary)).fileNavigation).toBeUndefined()
})

it('delivers measured text loss and all twelve page addresses before bulky object directories and session changes', () => {
  const targets = Array.from({ length: 12 }, (_, index) => ({ surfaceId: randomUUID(), target: randomUUID(),
    title: `档案镜头 ${index + 1}`, order: index, kind: 'slide', path: `pages/${index + 1}-观测记录.json` }))
  const contents = targets.map(({ surfaceId, path }) => ({ surfaceId, path, commit: 'committed', insertedIds: ['object'],
    files: Array.from({ length: 8 }, (_, index) => file(`${path.slice(0, -5)}/独立对象${index}.data.json`)) }))
  const receipt = { status: 'applied', documentId: randomUUID(), operationId: randomUUID(), beforeRevision: 0, revision: 1, persistence: 'recoverable',
    appliedChanges: { affectedTargets: [], changes: contents.flatMap(page => page.files.map(({ path }) => ({ path: [path], exists: true }))) } }
  const pageDiagnostics = [
    { level: 'warning', code: 'html-text-clipped', message: '图注“第二排”行框 y=737–766，超出 720px 页面。', surfaceId: targets[1].surfaceId, path: targets[1].path },
    { level: 'warning', code: 'html-footer-text-overlap', message: '末行“保留空白”与页脚在 y=638–647 重叠。', surfaceId: targets[11].surfaceId, path: targets[11].path },
  ]
  const result: ToolResult = { kind: 'read', data: { path: targets[0].path, commit: 'committed', usability: 'partial', delivery: 'not_requested', pageDiagnostics,
    diagnostics: targets.map(() => ({ level: 'info', code: 'content-design-viewport', message: '页面按默认设计视口进行真实装配。' })),
    insertedIds: targets.slice(1).map(page => page.surfaceId), receipt, targets, contents } }
  for (const projected of [modelToolResult('project.apply', result), final(result)]) {
    expect(payload(projected).targets).toEqual(targets)
    expect(payload(projected).pageDiagnostics).toEqual(pageDiagnostics)
    expect(modelJsonBytes(projected)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
  }
})

it('uses the delivered native data paths for actual Gateway read/update without a directory read or adopting an unread human baseline', async () => {
  let project = createBlankCourseProjectV10('native receipt continuation')
  const surfaceId = project.rootIds[0]!, added: string[] = []
  for (const kind of ['chart', 'table', 'text'] as const) {
    const prepared = prepareCourseElementEdits(project, surfaceId, null, kind, {})
    project = applyComponentOperation(project, captureComponentOperation(project, prepared.edits))
    added.push(prepared.instanceIds[0]!)
  }
  const [chartId, tableId, humanId] = added as [string, string, string]
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('Not a save test') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'receipt.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async plan() { throw new Error('This continuation must not re-plan content') },
    async apply() { throw new Error('This continuation uses the actual native Gateway writer') },
    async source() { throw new Error('This continuation must not read an external source') },
  } }), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  try {
    const beforeHuman = session.read()
    expect(await session.execute({ documentId: beforeHuman.documentId, epoch: beforeHuman.epoch, baseRevision: beforeHuman.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(project,
        [{ type: 'instance.patch', instanceId: humanId, patch: { name: 'unread-human-change' } }]) } })).toMatchObject({ status: 'applied' })
    const humanBefore = structuredClone((session.read().model as any).project.instances[humanId])
    const files = componentProjectFiles(project, { assets: {}, components: {} }).filter(f => f.kind === 'data'
      && f.target?.kind === 'instance' && [chartId, tableId].includes(f.target.instanceId)).map(f => ({ path: f.path, type: f.kind }))
    const projected = final(apply(files)), navigation = payload(projected).fileNavigation[0]
    const calls: string[] = []
    for (const entry of navigation.files) {
      calls.push('project.read')
      const read = payload(await gateway.execute(runId, randomUUID(), { name: 'project.read', input: { path: entry.path, full: true } }))
      expect(JSON.parse(read.content)).toEqual(expect.any(Object))
      expect(read.target).toEqual(expect.any(String))
      calls.push('object.update')
      expect(await gateway.execute(runId, randomUUID(), { name: 'object.update', input: { target: read.target, properties: { label: 'continued from ACK' } } }))
        .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    }
    const after = (session.read().model as any).project
    expect(after.instances[chartId].name).toBe('continued from ACK')
    expect(after.instances[tableId].name).toBe('continued from ACK')
    expect(after.instances[chartId].data).toEqual(project.instances[chartId]!.data)
    expect(after.instances[tableId].data).toEqual(project.instances[tableId]!.data)
    expect(after.instances[humanId]).toEqual(humanBefore)
    expect(JSON.stringify(projected)).not.toContain('unread-human-change')
    expect(calls).toEqual(['project.read', 'object.update', 'project.read', 'object.update'])
  } finally { await gateway.stop(runId) }
})
