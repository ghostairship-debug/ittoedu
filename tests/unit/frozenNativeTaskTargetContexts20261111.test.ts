// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { frozenNativeTaskTargetContexts } from '../../src/main/workbench/delegation/frozenNativeTaskTargetContexts'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { NativeTaskTargetReceipt } from '../../src/shared/workbench/delegation'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'

const ownerRunId = 'original-parent', jobId = 'original-job', childRunId = 'original-child'
const marker = '共享约定、目标、来源版本和成果如下：\n'
const instruction = (brief: Record<string, unknown>) => '完成父任务委派的这一个独立工作单元。宿主冻结来源。' + marker + JSON.stringify(brief)
type Data = Record<string, any>

function fixture(count = 2, summary = false, capturedRevision = 6) {
  const child = langGraphHostRecord('.', [{ id: 'fixture', kind: 'tool', call: { name: 'fixture.read', input: {} } }], childRunId)
  child.status = 'completed'; child.delegatedBy = { runId: ownerRunId, jobId }
  const paths = Array.from({ length: count }, (_, index) => 'pages/0' + (index + 1) + '-中文页面.html')
  const targets = paths.map((_value, index) => ({ kind: 'course-surface' as const, surfaceId: 'surface-' + index }))
  child.input.documents = [{ documentId: 'document', epoch: 'epoch', revision: 6, writable: targets, selection: targets }]
  const sources: Data[] = [], targetSources: Data[] = []
  for (const [index, logicalPath] of paths.entries()) {
    const prefix = '__task_target-' + index + '/', physical = [logicalPath, logicalPath.replace(/html$/, 'json')]
    const files = physical.map((projectPath, offset) => ({ projectPath, path: prefix + projectPath, kind: offset ? 'structure' : 'page' }))
    const context: Data = { documentId: 'document', epoch: 'epoch', revision: capturedRevision, path: logicalPath, fileKind: 'page',
      target: { kind: 'container', container: { kind: 'page', pageId: targets[index]!.surfaceId } },
      inputs: { access: 'frozen-input', entry: { ...files[0], read: { tool: 'file.read', path: files[0]!.path } }, files } }
    const text = JSON.stringify(context), name = '__task_target_context-' + index + '.json'
    const targetSource: Data = { source: 'task-target:' + ownerRunId + (summary ? '' : ':' + index), path: name,
      mimeType: 'application/json', version: documentDigest(context), byteLength: Buffer.byteLength(text),
      ...(summary ? { summary: { ...context, inputs: { ...context.inputs, files: undefined, fileCount: files.length } },
        read: { tool: 'file.read', input: { path: name } } } : { text }) }
    if (summary) delete targetSource.summary.inputs.files
    else sources.push(...files.map(file => ({ source: 'project:document#project:' + file.projectPath, path: file.path,
      mimeType: file.kind === 'page' ? 'text/html' : 'application/json', version: 'document:document:epoch:' + capturedRevision, byteLength: 8 })))
    sources.push(targetSource); targetSources.push(targetSource)
  }
  const brief: Data = { replyToParentJob: jobId, delivery: 'document', formalPage: { documentId: 'document', target: targets[0], targets }, sources }
  const input = { ownerRunId, jobId, childRunId, child, paths }
  const sync = () => { child.input.instruction = instruction(brief) }
  sync()
  return { input, child, paths, brief, sources, targetSources, sync }
}
type Fixture = ReturnType<typeof fixture>
function changeContext(source: Data, change: (context: Data) => void) {
  const context = JSON.parse(source.text); change(context)
  source.text = JSON.stringify(context); source.version = documentDigest(context); source.byteLength = Buffer.byteLength(source.text)
}

function receipt(f: Fixture): NativeTaskTargetReceipt {
  const grant = f.child.input.documents[0]!
  return { version: 1, document: { documentId: grant.documentId, epoch: grant.epoch!, revision: grant.revision!,
    target: f.brief.formalPage.target, targets: f.brief.formalPage.targets },
    contexts: f.targetSources.map(source => { const { inputs: _inputs, ...context } = JSON.parse(source.text); return context }) }
}

it('reads the complete Job identity without consulting the model brief or source manifest', () => {
  const f = fixture(), original = receipt(f)
  f.child.input.instruction = 'A compact or edited model brief is not an identity protocol'
  f.child.input.context = []
  const result = frozenNativeTaskTargetContexts({ ...f.input, receipt: original })
  expect([...result.keys()]).toEqual(f.paths)
  expect([...result.values()].map(value => value.verification)).toEqual(['host-job-receipt', 'host-job-receipt'])
  expect([...result.values()].every(value => value.context.inputs === undefined)).toBe(true)
  result.get(f.paths[0]!)!.context.path = 'caller-only'
  expect(original.contexts[0]!.path).toBe(f.paths[0])
})

it('rejects a damaged Job identity instead of falling back to an otherwise valid historical brief', () => {
  const f = fixture()
  for (const mutate of [
    (value: NativeTaskTargetReceipt) => { value.contexts = value.contexts.slice(1) },
    (value: NativeTaskTargetReceipt) => { (value.contexts[0]!.target as Data).container.pageId = 'same-name-replacement' },
    (value: NativeTaskTargetReceipt) => { value.document.epoch = 'reopened'; value.contexts.forEach(context => { context.epoch = 'reopened' }) },
    (value: NativeTaskTargetReceipt) => { value.document.targets = [value.document.target] },
  ]) {
    const changed = receipt(f); mutate(changed)
    expect(() => frozenNativeTaskTargetContexts({ ...f.input, receipt: changed }))
      .toThrowError(expect.objectContaining({ code: 'native-task-target-unverified' }))
  }
  expect(frozenNativeTaskTargetContexts(f.input).size).toBe(2)
})

it('reads every full host source by logical path, checks UTF-8/digest and leaves the frozen Run unchanged', () => {
  const f = fixture(), before = structuredClone(f.child)
  const result = frozenNativeTaskTargetContexts(f.input)
  expect([...result.keys()]).toEqual(f.paths)
  expect([...result.values()].map(value => value.verification)).toEqual(['full-source-digest', 'full-source-digest'])
  expect(result.get(f.paths[1]!)!.context.target).toEqual({ kind: 'container', container: { kind: 'page', pageId: 'surface-1' } })
  result.get(f.paths[0]!)!.context.path = 'caller-only-change'
  expect(f.child).toEqual(before)
})

it('keeps a complete single-page compact host summary as identity evidence without claiming a full-source digest', () => {
  const f = fixture(1, true), value = frozenNativeTaskTargetContexts(f.input).get(f.paths[0]!)!
  expect(value.verification).toBe('host-identity-summary')
  expect((value.context.inputs as Data).files).toBeUndefined()
  expect((value.context.inputs as Data).fileCount).toBe(2)
  // The original full-source digest is not the digest of the smaller summary.
  expect(documentDigest(value.context)).not.toBe(f.targetSources[0]!.version)
})

it('accepts source capture after unrelated writes advanced the document beyond the exact original grant', () => {
  const f = fixture(2, false, 7)
  expect([...frozenNativeTaskTargetContexts(f.input).values()].map(value => value.context.revision)).toEqual([7, 7])
})

it('uses the unique current host continuation instead of the inherited first instruction', () => {
  const f = fixture()
  f.child.continuedFrom = 'previous-child'
  f.child.input.instruction = 'An older instruction that is not this Job'
  f.child.input.context = [{ role: 'user', content: '来自父智能体 ' + ownerRunId + ' 的续接要求（不是用户追加授权）：\n' + instruction(f.brief) }]
  expect(frozenNativeTaskTargetContexts(f.input).size).toBe(2)
})

const mutations: Array<[string, (f: Fixture) => void]> = [
  ['another parent', f => { f.child.delegatedBy!.runId = 'other-parent' }],
  ['another original Job', f => { f.child.delegatedBy!.jobId = 'other-job' }],
  ['a running child', f => { f.child.status = 'running' }],
  ['a missing requested path', f => { f.input.paths = [f.paths[0]!] }],
  ['duplicate requested paths', f => { f.input.paths = [f.paths[0]!, f.paths[0]!] }],
  ['a foreign task source', f => { f.targetSources[0]!.source = 'task-target:other-parent:0' }],
  ['a UTF-16 length substituted for UTF-8 bytes', f => { f.targetSources[0]!.byteLength = f.targetSources[0]!.text.length }],
  ['a changed original digest', f => { f.targetSources[0]!.version = '0'.repeat(64) }],
  ['a missing full source and no host summary', f => { delete f.targetSources[0]!.text }],
  ['duplicate logical paths', f => changeContext(f.targetSources[1]!, context => { context.path = f.paths[0] })],
  ['a same-name replacement with another stable page', f => changeContext(f.targetSources[0]!, context => { context.target.container.pageId = 'replacement' })],
  ['another document', f => changeContext(f.targetSources[0]!, context => { context.documentId = 'other-document' })],
  ['another document epoch', f => changeContext(f.targetSources[0]!, context => { context.epoch = 'reopened' })],
  ['a capture older than the original grant', f => changeContext(f.targetSources[0]!, context => { context.revision = 5 })],
  ['a different presentation state', f => changeContext(f.targetSources[0]!, context => { context.editingContext = { surfaceId: 'surface-0', stateId: 'other-state' } })],
  ['a different formal page declaration', f => { f.brief.formalPage.targets = [f.brief.formalPage.targets[0]] }],
  ['a missing source-closure file', f => { f.sources.splice(0, 1) }],
  ['a different source-closure version', f => { f.sources[0]!.version = 'document:document:epoch:8' }],
]
it.each(mutations)('rejects %s instead of guessing a path or authorizing a replacement', (_name, mutate) => {
  const f = fixture(); mutate(f); f.sync()
  expect(() => frozenNativeTaskTargetContexts(f.input)).toThrowError(expect.objectContaining({ code: 'native-task-target-unverified' }))
})

it('rejects missing or duplicate continuation wrappers without falling back to the old instruction', () => {
  const f = fixture(); f.child.continuedFrom = 'previous-child'
  expect(() => frozenNativeTaskTargetContexts(f.input)).toThrow()
  const content = '来自父智能体 ' + ownerRunId + ' 的续接要求（不是用户追加授权）：\n' + instruction(f.brief)
  f.child.input.context = [{ role: 'user', content }, { role: 'user', content }]
  expect(() => frozenNativeTaskTargetContexts(f.input)).toThrow()
})

it('rejects a compact summary for multiple pages and a summary with a different exact grant', () => {
  const multiple = fixture(2, true)
  expect(() => frozenNativeTaskTargetContexts(multiple.input)).toThrow()
  const single = fixture(1, true)
  single.targetSources[0]!.summary.target.container.pageId = 'replacement'; single.sync()
  expect(() => frozenNativeTaskTargetContexts(single.input)).toThrow()
})

// Optional retained evidence is never required on another developer's machine.
// When present, exercise the production helper on all original host inputs, not
// an extracted fixture or a mutable child workspace; no model or browser runs.
const originalsPath = path.resolve('output/creation-remediation-20261111/real-creation-v2/24pages-creation-bHxvVi/creation-Oa3IVK/limited-original-records.json')
it.runIf(existsSync(originalsPath))('rejects legacy surface identities in the five archived RunStore briefs and verifies the same 24-page workload using page identities', () => {
  const originals = JSON.parse(readFileSync(originalsPath, 'utf8')) as {
    runs: ExecutionRunRecord[]; jobs: Array<{ runId: string; jobId: string; childRunId: string;
      nativeIntent: { target: { path: string; paths: string[] } } }>
  }
  const before = readFileSync(originalsPath), counts: number[] = []
  for (const job of originals.jobs) {
    const child = originals.runs.find(run => run.runId === job.childRunId)!
    const paths = [...new Set([job.nativeIntent.target.path, ...job.nativeIntent.target.paths])]
    expect(() => frozenNativeTaskTargetContexts({ ownerRunId: job.runId, jobId: job.jobId, childRunId: job.childRunId, child, paths })).toThrow('目标不是原正式页面')
    const contexts = frozenNativeTaskTargetContexts(fixture(paths.length).input)
    expect(contexts.size).toBe(paths.length)
    expect([...contexts.values()].every(value => value.verification === 'full-source-digest')).toBe(true)
    counts.push(contexts.size)
  }
  expect(counts.sort()).toEqual([4, 5, 5, 5, 5])
  expect(counts.reduce((total, count) => total + count, 0)).toBe(24)
  expect(readFileSync(originalsPath).equals(before)).toBe(true)
})
