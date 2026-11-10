// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { testContainerInstance } from '../helpers/glxWorkFixture'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { resolveTaskSourceBindings } from '../../src/shared/workbench/taskSourceBindings'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import { delegationArtifactClosure } from '../../src/main/workbench/delegation/delegationArtifactClosure'
import { readComponentSourceClosure, type ComponentSourceAnalysisCache } from '../../src/main/workbench/projectFiles/componentSourceClosure'
import { captureCreationCandidate, currentCreationScopes, recoverCreationCandidate, validateCreationDelivery } from '../../src/main/workbench/execution/creationWorkflow'
import type { CreationCandidate } from '../../src/shared/workbench/creationWorkflow'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const bytes = (text: string) => new TextEncoder().encode(text)
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
async function directory() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'task-source-binding-'))
  cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  return root
}
const sources = (which = 'a'): PreparedTaskSource[] => [
  { source: 'owner:entry', name: 'entry.js', version: 'entry-v1', mimeType: 'text/javascript',
    bytes: bytes("import value from './implementation'; export default value;"),
    moduleBindings: { './implementation': { source: `owner:${which}`, version: `${which}-v1` } } },
  ...['a', 'b'].map(name => ({ source: `owner:${name}`, name: `definitions/${name}.js`, version: `${name}-v1`,
    mimeType: 'text/javascript', bytes: bytes(`export default '${name}';`) })),
]
async function jobs(root: string, options: Omit<ConstructorParameters<typeof DelegationJobService>[0], 'directory' | 'copyRootBase'> = {}) {
  const locations = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const service = new DelegationJobService({ ...locations, ...options })
  cleanups.push(() => service.cancelRun('parent'))
  return { service, locations }
}
async function snapshot(service: DelegationJobService, jobId: string, input: readonly PreparedTaskSource[]) {
  await service.startSnapshot({ runId: 'parent', jobId, taskId: jobId, sources: input })
  return service.wait('parent', jobId, 10000)
}

it('consumes actual builtin and authored owner bindings from Gateway capture through the original snapshot seal', async () => {
  const root = await directory(), host = new DocumentHostService(path.join(root, 'documents'))
  const project = createBlankCourseProjectV10('binding capture')
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.definitions.custom = { ...TEXT_DEFINITION, id: 'custom', implementation: { kind: 'source', language: 'javascript',
    source: "import helper from './implementation'; export default helper;", moduleBindings: { './implementation': 'helper', './dormant': 'missing-unused' } } }
  project.definitions.helper = { ...TEXT_DEFINITION, id: 'helper', implementation: { kind: 'source', language: 'javascript',
    source: 'export default { mount() { return { dispose() {} }; } };' } }
  for (const [id, definitionId] of [['native-text', TEXT_DEFINITION.id], ['custom-text', 'custom']])
    project.instances[id!] = { id: id!, definitionId: definitionId!, data: JSON.parse(JSON.stringify(createTextComponentData(id!))),
      frame: { width: 100, height: 40, transform: [1, 0, 0, 1, 0, 0] } }
  testContainerInstance(project, 0).childIds = ['native-text', 'custom-text']
  const opened = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'capture.glx')
  cleanups.push(async () => { await host.tools.stop('parent'); await host.settleSaveObservations()
    await host.operate({ type: 'close', documentId: opened.documentId, discardDirty: true }) })
  await host.tools.beginRun({ runId: 'parent', actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
  await host.tools.execute('parent', 'list', { name: 'project.list', input: {} })
  const page = componentProjectFiles(project, { assets: {}, components: {} }).find(file => file.kind === 'structure' && file.path.startsWith('pages/'))!
  const captured = await host.tools.prepareTaskTargetInputs('parent', { path: page.path })
  const bound = captured.sources.filter(source => source.moduleBindings)
  expect(bound.length).toBeGreaterThan(2)
  expect(bound.some(source => source.modelRole === 'author-content')).toBe(true)
  for (const source of bound) for (const reference of Object.values(source.moduleBindings!))
    expect(captured.sources.filter(target => target.source === reference.source && target.version === reference.version)).toHaveLength(1)
  const { service, locations } = await jobs(root), sealed = await snapshot(service, 'actual-owner', captured.sources)
  expect(sealed, sealed.reason).toMatchObject({ status: 'ready', executionKind: 'snapshot' })
  expect((await service.logs('parent', sealed.jobId)).entries.some(entry => entry.message.includes('相对依赖 ./implementation'))).toBe(false)
  expect(sealed.artifacts).toHaveLength(captured.sources.length)
  const cold = new DelegationJobService(locations)
  for (const source of captured.sources) {
    const actual = await cold.readArtifact('parent', sealed.jobId, source.name)
    expect(new Uint8Array(actual.bytes)).toEqual(source.bytes)
    expect(actual.artifact.digest).toBe(hash(source.bytes))
    expect(!!actual.artifact.moduleBindings).toBe(!!source.moduleBindings)
  }
}, 20000)

it('carries sealed aliases through the real Host source group and a second Job after cold read', async () => {
  const root = await directory(), first = await jobs(root)
  const original = sources(), initial = await snapshot(first.service, 'delegate-original', original)
  expect(initial.status).toBe('ready')
  let received: readonly PreparedTaskSource[] = []
  const cold = new DelegationJobService({ ...first.locations, nativeRunner: { available: () => true, message: async () => {}, run: async request => {
    received = request.sources
    const entry = received.find(source => source.source === delegationArtifactSource('delegate-original', 'entry.js'))!
    await fs.writeFile(path.join(request.copyRoot, 'handoff.js'), `export { default } from './${entry.name}';`)
    return { taskId: request.taskId, status: 'verified', candidateComplete: true, artifacts: [], reason: 'zero-model handoff', externalChangesPossible: false }
  } } })
  cleanups.push(() => cold.cancelRun('parent'))
  const status: NonNullable<HostToolServices['jobs']>['status'] = async ref => {
    const snapshot = await cold.status(ref.runId, ref.jobId)
    return { ...ref, status: snapshot.status, terminal: snapshot.terminal, snapshot }
  }
  const registry = new DocumentRegistry({ drivers: [], createId: () => 'unused', bindingKey: binding => binding.path,
    persistence: { async append() { throw new Error('no document writes') }, async save() { throw new Error('no document writes') } } })
  const host = new HostToolCoordinator({ delegation: { availability: () => ({ ready: true, reason: 'test' }),
    startManaged: input => cold.startManaged(input), startNative: input => cold.startNative(input),
    readArtifact: (...args) => cold.readArtifact(...args), cancel: (...args) => cold.cancel(...args), cancelRun: runId => cold.cancelRun(runId) },
  jobs: { status, wait: status, logs: async () => ({}), cancel: status } }, registry, {
    resolveImage: async () => { throw new Error('no images') }, active() { throw new Error('no documents') }, ownsDocument: () => false,
    provideImage: async () => { throw new Error('no images') }, readImage: async () => { throw new Error('no images') } })
  await host.beginRun({ runId: 'parent', actor: 'agent', documents: [], fileAccess: { workspaceRoot: root, permission: 'workspace' } })
  const result = await host.runNativeDelegate('parent', 'cold-handoff', { goal: 'Keep original sources',
    sources: [delegationArtifactSource('delegate-original', 'entry.js')], outputs: ['handoff.js'] })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  const jobId = (result as { data: { job: string } }).data.job
  const ready = await cold.wait('parent', jobId, 10000)
  expect(ready, ready.reason).toMatchObject({ status: 'ready' })
  expect(received).toHaveLength(3)
  const entry = received.find(source => source.source === delegationArtifactSource('delegate-original', 'entry.js'))!
  expect(entry.moduleBindings).toEqual({ './implementation': { source: delegationArtifactSource('delegate-original', 'definitions/a.js'), version: hash(original[1]!.bytes) } })
  expect(ready.artifacts.find(file => file.name === entry.name)?.moduleBindings).toEqual({ './implementation': {
    name: 'jobs/delegate-original/definitions/a.js', digest: hash(original[1]!.bytes) } })
  expect((await cold.logs('parent', jobId)).entries.filter(entry => entry.message.includes('无法读取组件源码'))).toEqual([])
})

it.each(['missing', 'wrong-version', 'conflicting-bytes', 'conflicting-bindings', 'conflicting-mime', 'conflicting-loader'] as const)('fails an unresolvable captured binding before executing (%s)', async mode => {
  const root = await directory(), { service } = await jobs(root), input = sources()
  if (mode === 'missing') input.splice(1, 1)
  if (mode === 'wrong-version') input[1]!.version = 'a-v2'
  if (mode.startsWith('conflicting-')) input.push({ ...input[1]!, name: mode === 'conflicting-loader' ? 'duplicate/a.ts' : 'duplicate/a.js',
    ...(mode === 'conflicting-bytes' ? { bytes: bytes('export default "conflicting";') } : {}),
    ...(mode === 'conflicting-bindings' ? { moduleBindings: { './hidden': { source: 'owner:b', version: 'b-v1' } } } : {}),
    ...(mode === 'conflicting-mime' ? { mimeType: 'text/typescript' } : {}),
  })
  const result = await snapshot(service, mode, input)
  expect(result).toMatchObject({ status: 'failed', artifacts: [], failure: { phase: 'preparation', code: 'invalid-source-binding' } })
})

it('seals repeated authorized copies only when identity, bytes and interpretation agree, independent of capture order', async () => {
  const root = await directory(), { service, locations } = await jobs(root), input = sources()
  input[1] = { ...input[1]!, bytes: bytes("import left from './left'; import right from './right'; export default [left, right];"), moduleBindings: {
    './right': { source: 'owner:b', version: 'b-v1' }, './left': { source: 'owner:b', version: 'b-v1' },
  } }
  input.push({ ...input[1]!, name: 'copied-page/a.js', bytes: Uint8Array.from(input[1]!.bytes), moduleBindings: {
    './left': { source: 'owner:b', version: 'b-v1' }, './right': { source: 'owner:b', version: 'b-v1' },
  } })
  const frozen = resolveTaskSourceBindings(input, hash), reversed = resolveTaskSourceBindings([...input].reverse(), hash)
  expect(frozen.find(value => value.name === 'entry.js')).toEqual(reversed.find(value => value.name === 'entry.js'))
  expect(frozen.find(value => value.name === 'entry.js')!.moduleBindings).toEqual({
    './implementation': { name: 'copied-page/a.js', digest: hash(input[1]!.bytes) },
  })
  const sealed = await snapshot(service, 'equivalent-copies', input)
  expect(sealed, sealed.reason).toMatchObject({ status: 'ready', executionKind: 'snapshot' })
  expect(sealed.artifacts).toHaveLength(input.length)
  const cold = new DelegationJobService(locations)
  for (const source of input) {
    const retained = await cold.readArtifact('parent', sealed.jobId, source.name)
    expect(new Uint8Array(retained.bytes)).toEqual(source.bytes)
    expect(retained.artifact.digest).toBe(hash(source.bytes))
  }
  expect((await cold.readArtifact('parent', sealed.jobId, 'entry.js')).artifact.moduleBindings).toEqual(frozen[0]!.moduleBindings)
})

it.each(['implicit-relative', 'dynamic-import', 'import-meta', 'unparsed-tsx'] as const)('rejects unproved duplicate directory interpretation without changing single-source admission (%s)', async mode => {
  const root = await directory(), { service } = await jobs(root), input = sources()
  const code = mode === 'implicit-relative' ? "import dep from './dep.js'; export default dep;"
    : mode === 'dynamic-import' ? 'export default name => import(name);'
      : mode === 'import-meta' ? 'export default import.meta.url;' : 'export default <div />;'
  input[1] = { ...input[1]!, bytes: bytes(code), ...(mode === 'unparsed-tsx' ? { name: 'definitions/a.tsx', mimeType: 'text/tsx' } : {}) }
  input.push({ source: 'owner:first-dependency', version: 'first-v1', name: 'definitions/dep.js', mimeType: 'text/javascript', bytes: bytes("export default 'first';") },
    { source: 'owner:second-dependency', version: 'second-v1', name: 'duplicate/dep.js', mimeType: 'text/javascript', bytes: bytes("export default 'second';") })
  expect(await snapshot(service, mode + '-single', input)).toMatchObject({ status: 'ready' })
  input.push({ ...input[1]!, name: mode === 'unparsed-tsx' ? 'duplicate/a.tsx' : 'duplicate/a.js', bytes: Uint8Array.from(input[1]!.bytes) })
  expect(await snapshot(service, mode + '-duplicate', input)).toMatchObject({
    status: 'failed', artifacts: [], failure: { phase: 'preparation', code: 'invalid-source-binding' },
  })
})

it('rejects changed alias targets and duplicate binding owners, while old relative files retain honest missing diagnostics', async () => {
  const root = await directory(), input = sources(), binding = resolveTaskSourceBindings(input, hash)
  for (const source of input) { await fs.mkdir(path.dirname(path.join(root, source.name)), { recursive: true }); await fs.writeFile(path.join(root, source.name), source.bytes) }
  const controller = new AbortController()
  expect(await delegationArtifactClosure(root, ['entry.js'], controller.signal, binding)).toMatchObject({ diagnostics: [] })
  await expect(delegationArtifactClosure(root, ['entry.js'], controller.signal, [...binding, ...binding])).rejects.toMatchObject({ code: 'invalid-source-binding' })
  await fs.writeFile(path.join(root, 'definitions/a.js'), 'export default "changed";')
  await expect(delegationArtifactClosure(root, ['entry.js'], controller.signal, binding)).rejects.toMatchObject({ code: 'invalid-source-binding' })
  const legacy = await delegationArtifactClosure(root, ['entry.js'], controller.signal)
  expect(legacy.diagnostics.join('\n')).toContain('相对依赖 ./implementation')
  expect(legacy.names).toEqual(['entry.js'])
})

it('reuses only exact text and loader analysis while resolving identical entries against each distinct base', async () => {
  const root = await directory(), text = "import value from './dep.js'; export default value;", cache: ComponentSourceAnalysisCache = new Map()
  for (const name of ['left', 'right']) {
    await fs.mkdir(path.join(root, name)); await fs.writeFile(path.join(root, name, 'entry.js'), text)
    await fs.writeFile(path.join(root, name, 'dep.js'), `export default '${name}';`)
    const closure = await readComponentSourceClosure({ rootDir: root, filename: path.join(root, name, 'entry.js'), text, bytes: bytes(text), analysisCache: cache })
    expect(new TextDecoder().decode(closure.files.get(`${name}/dep.js`))).toBe(`export default '${name}';`)
    expect(closure.files.has(`${name === 'left' ? 'right' : 'left'}/dep.js`)).toBe(false)
  }
  expect(cache.get('js')?.size).toBe(3)
  await fs.writeFile(path.join(root, 'left/entry.ts'), text)
  await readComponentSourceClosure({ rootDir: root, filename: path.join(root, 'left/entry.ts'), text, bytes: bytes(text), analysisCache: cache })
  expect(cache.get('ts')?.size).toBe(1)
})

it('includes interpretation in candidate scope versions and verifies original manifest bindings on cold recovery', async () => {
  const root = await directory(), { service, locations } = await jobs(root)
  const prepared = (which: string, revision = 1) => ({ context: { documentId: 'doc', epoch: 'epoch', revision, path: 'page.json',
    target: { kind: 'container', container: { kind: 'surface', surfaceId: 'page' } } }, sources: sources(which) })
  const scopeInput = { project: 'project', paths: ['page.json'] }
  const left = await currentCreationScopes(scopeInput, async () => prepared('a'))
  const right = await currentCreationScopes(scopeInput, async () => prepared('b'))
  expect(left[0]!.version).not.toBe(right[0]!.version)
  expect((await currentCreationScopes(scopeInput, async () => prepared('a', 9)))[0]!.version).toBe(left[0]!.version)
  const result = await captureCreationCandidate({ ...scopeInput, producer: 'producer', production: { kind: 'read', data: {
    status: 'ready', candidateComplete: true, documentDelivery: { documentId: 'doc', epoch: 'epoch', status: 'committed',
      target: { kind: 'course-surface', surfaceId: 'page' }, commits: [{ status: 'applied' }] } } } }, {
    prepareTarget: async () => prepared('a'), seal: async input => {
      const ready = await snapshot(service, 'delegate-candidate', input)
      expect(ready, ready.reason).toMatchObject({ status: 'ready' })
      return ready.artifacts.map(file => ({ ...file, source: delegationArtifactSource(ready.jobId, file.name) }))
    } })
  const candidate = (result as { data: { candidate: CreationCandidate } }).data.candidate
  const cold = new DelegationJobService(locations), ready = await cold.status('parent', 'delegate-candidate')
  const manifest = await cold.readArtifact('parent', 'delegate-candidate', '__creation_candidate.json')
  const sealed = ready.artifacts.map(file => ({ ...file, source: delegationArtifactSource('delegate-candidate', file.name) }))
  expect((recoverCreationCandidate(manifest.bytes, sealed) as { data: { candidate: CreationCandidate } }).data.candidate).toEqual(candidate)
  expect(() => recoverCreationCandidate(manifest.bytes, sealed.map(({ moduleBindings: _bindings, ...file }) => file))).toThrow('模块')
  // Historical format stays readable; missing historical interpretation cannot
  // authorize a current delivery merely because its source bytes look familiar.
  const legacy = await captureCreationCandidate({ ...scopeInput, producer: 'legacy-producer', production: { kind: 'read', data: {
    status: 'ready', candidateComplete: true, documentDelivery: { documentId: 'doc', epoch: 'epoch', status: 'committed',
      target: { kind: 'course-surface', surfaceId: 'page' }, commits: [{ status: 'applied' }] } } } }, {
    prepareTarget: async () => ({ ...prepared('a'), sources: sources().map(({ moduleBindings: _bindings, ...source }) => source) }),
    seal: async input => { const ready = await snapshot(service, 'delegate-legacy', input)
      expect(ready.status).toBe('ready')
      return ready.artifacts.map(file => ({ ...file, source: delegationArtifactSource(ready.jobId, file.name) })) },
  })
  const legacyReady = await cold.status('parent', 'delegate-legacy')
  const legacyManifest = await cold.readArtifact('parent', 'delegate-legacy', '__creation_candidate.json')
  expect(recoverCreationCandidate(legacyManifest.bytes, legacyReady.artifacts.map(file => ({ ...file,
    source: delegationArtifactSource('delegate-legacy', file.name) })))).toEqual(legacy)
  await expect(validateCreationDelivery({ project: 'project', units: [{ name: 'legacy', attempts: [{ candidate: 'candidate' }] }] }, {
    status: () => 'succeeded', output: () => legacy, currentScopes: input => currentCreationScopes(input, async () => prepared('a')),
  })).rejects.toMatchObject({ code: 'creation-candidate-interpretation-unverified' })
  const manifestFile = path.join(locations.directory, hash('delegate-candidate'), 'state.json')
  const stored = JSON.parse(await fs.readFile(manifestFile, 'utf8'))
  delete stored.artifacts.find((file: { moduleBindings?: unknown }) => file.moduleBindings).moduleBindings
  await fs.writeFile(manifestFile, JSON.stringify(stored))
  await expect(new DelegationJobService(locations).readArtifact('parent', 'delegate-candidate', sealed[0]!.name)).rejects.toMatchObject({ code: 'job-corrupt' })
})
