// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { FrozenSnapshotFiles } from '../../src/main/workbench/delegation/frozenSnapshotFiles'
import { SnapshotCaptureMetrics } from '../../src/main/workbench/delegation/snapshotCaptureMetrics'
import { extractHtmlResources, type JavaScriptAnalysisCache } from '../../src/main/workbench/htmlImport/extractHtmlResources'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(services.splice(0).map(s => s.cancelRun('parent')))
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-snapshot-physical-')); roots.push(root)
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const service = new DelegationJobService(options); services.push(service)
  const artifact = (job: string, name: string) => path.join(options.directory, hash(job), 'artifacts', hash(name))
  return { root, options, service, artifact }
}
const bytes = (s: string) => new TextEncoder().encode(s)
const sources = (): PreparedTaskSource[] => ['a', 'b'].flatMap(group => [
  { source: `project:${group}/entry`, name: `${group}/entry.js`, mimeType: 'text/javascript', version: 'doc:epoch:8',
    modelRole: 'standard-runtime' as const, bytes: bytes('export {default} from "./implementation";'),
    moduleBindings: { './implementation': { source: `project:${group}/implementation`, version: 'doc:epoch:8' } } },
  { source: `project:${group}/implementation`, name: `${group}/implementation.js`, mimeType: 'text/javascript', version: 'doc:epoch:8',
    modelRole: 'standard-runtime' as const, bytes: bytes('export default 17;') },
])
async function run(h: Awaited<ReturnType<typeof fixture>>, jobId: string, input = sources()) {
  await h.service.startSnapshot({ runId: 'parent', jobId, taskId: jobId, sources: input })
  const status = await h.service.wait('parent', jobId, 10000)
  expect(status.status, status.reason).toBe('ready')
  return status
}
const entity = async (filename: string) => { const s = await fs.stat(filename, { bigint: true }); return `${s.dev}:${s.ino}` }

it('shares actual immutable builtin bytes while preserving both logical paths, exact bindings, parent permission and cold reads', async () => {
  const h = await fixture(), status = await run(h, 'one')
  expect(status.artifacts.map(a => a.name)).toEqual(sources().map(s => s.name))
  expect(status.artifacts[0]!.moduleBindings!['./implementation'].name).toBe('a/implementation.js')
  expect(status.artifacts[2]!.moduleBindings!['./implementation'].name).toBe('b/implementation.js')
  expect(await entity(h.artifact('one', 'a/implementation.js'))).toBe(await entity(h.artifact('one', 'b/implementation.js')))
  expect(await entity(h.artifact('one', 'a/entry.js'))).not.toBe(await entity(h.artifact('one', 'b/entry.js')))
  expect((await fs.stat(h.artifact('one', 'a/implementation.js'))).mode & 0o222).toBe(0)
  const cold = new DelegationJobService(h.options)
  for (const source of sources()) expect((await cold.readArtifact('parent', 'one', source.name)).bytes).toEqual(Buffer.from(source.bytes))
  await expect(cold.readArtifact('foreign', 'one', 'a/implementation.js')).rejects.toMatchObject({ code: 'job-not-authorized' })
  expect((await cold.status('parent', 'one')).snapshotPerformance?.io).toMatchObject({ sourceFiles: 4, linkedCopies: 1, linkedArtifacts: 4 })
  await run(h, 'another')
  expect(await entity(h.artifact('one', 'a/implementation.js'))).not.toBe(await entity(h.artifact('another', 'a/implementation.js')))
})

it('keeps different versions, byte contents, loaders and author source identities physically independent', async () => {
  const h = await fixture(), input = sources().filter(s => s.name.includes('implementation'))
  input.push({ ...input[0]!, name: 'v2.js', version: 'doc:epoch:9' }, { ...input[0]!, name: 'other.js', bytes: bytes('export default 18;') },
    { ...input[0]!, name: 'other.mjs' }, { ...input[0]!, name: 'author-a.js', modelRole: 'author-content' },
    { ...input[1]!, name: 'author-b.js', modelRole: 'author-content' })
  await run(h, 'identities', input)
  const entities = await Promise.all(input.map(s => entity(h.artifact('identities', s.name))))
  expect(new Set(entities).size).toBe(input.length - 1)
})

it('detects corruption through every physical alias and rejects a missing logical artifact after cold recovery', async () => {
  const h = await fixture(); await run(h, 'damage')
  const cold = new DelegationJobService(h.options)
  await fs.unlink(h.artifact('damage', 'a/entry.js'))
  await expect(cold.readArtifact('parent', 'damage', 'a/entry.js')).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await cold.readArtifact('parent', 'damage', 'b/entry.js')).bytes.length).toBeGreaterThan(0)
  await fs.chmod(h.artifact('damage', 'a/implementation.js'), 0o600)
  await fs.writeFile(h.artifact('damage', 'a/implementation.js'), 'export default 99;')
  for (const name of ['a/implementation.js', 'b/implementation.js'])
    await expect(cold.readArtifact('parent', 'damage', name)).rejects.toMatchObject({ code: 'artifact-changed' })
})

it('falls back to independent exclusive bytes when the filesystem cannot create a hard link', async () => {
  const h = await fixture(); vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('fixture unsupported'), { code: 'EXDEV' }))
  const status = await run(h, 'fallback')
  expect(status.snapshotPerformance?.io).toMatchObject({ linkedCopies: 0, linkedArtifacts: 0, copiedFiles: 4, sealedFiles: 4 })
  expect(await entity(h.artifact('fallback', 'a/implementation.js'))).not.toBe(await entity(h.artifact('fallback', 'b/implementation.js')))
  expect((await h.service.readArtifact('parent', 'fallback', 'b/implementation.js')).bytes).toEqual(Buffer.from('export default 17;'))
})

it('reuses unchanged snapshot entities and rereads an alias after its bytes change', async () => {
  const h = await fixture(), metrics = new SnapshotCaptureMetrics(), frozen = new FrozenSnapshotFiles(metrics)
  const input = sources().filter(source => source.name.includes('implementation'))
  const controller = new AbortController(), filenames = input.map((_, index) => path.join(h.root, `${index}.js`))
  for (const [index, source] of input.entries()) await frozen.write(source, filenames[index]!, controller.signal)
  const first = await frozen.read(filenames[0]!, controller.signal)
  const second = await frozen.read(filenames[1]!, controller.signal)
  expect(second).toBe(first)
  expect(metrics.value.io).toMatchObject({ readFiles: 1, readBytes: input[0]!.bytes.byteLength })
  await fs.chmod(filenames[1]!, 0o600)
  await fs.writeFile(filenames[1]!, 'export default 99;')
  expect(new TextDecoder().decode(await frozen.read(filenames[0]!, controller.signal))).toBe('export default 99;')
  expect(metrics.value.io.readFiles).toBe(2)
})

it('captures a fixed repeated runtime with at most one logical payload of file reads', async () => {
  const h = await fixture(), runtime = bytes(`/*${'runtime'.repeat(4096)}*/export default 17;`)
  const input = Array.from({ length: 8 }, (_, index) => `part-${index}`).flatMap(group => sources().slice(0, 2).map(source => ({
    ...source, source: source.source.replace('a/', `${group}/`), name: source.name.replace('a/', `${group}/`),
    ...(source.moduleBindings ? { moduleBindings: { './implementation': { source: `project:${group}/implementation`, version: 'doc:epoch:8' } } } : {}),
    bytes: source.name.endsWith('implementation.js') ? runtime : source.bytes,
  })))
  const status = await run(h, 'repeated-runtime', input), io = status.snapshotPerformance!.io
  const logicalBytes = input.reduce((total, source) => total + source.bytes.byteLength, 0)
  expect(status.artifacts).toHaveLength(input.length)
  for (const source of input) expect((await h.service.readArtifact('parent', 'repeated-runtime', source.name)).bytes).toEqual(Buffer.from(source.bytes))
  expect(io.readBytes).toBeLessThanOrEqual(logicalBytes)
  expect(io.parseCalls).toBe(2)
  console.info('fixed-runtime-capture', JSON.stringify({ logicalFiles: input.length, logicalBytes,
    readFiles: io.readFiles, readBytes: io.readBytes, parseCalls: io.parseCalls, parseCacheHits: io.parseCacheHits,
    mediaParseCalls: io.mediaParseCalls, mediaParseCacheHits: io.mediaParseCacheHits }))
})

it('keeps an already-ready snapshot when cancellation arrives during its final measurement receipt', async () => {
  const h = await fixture(), update = (h.service as any).update.bind(h.service)
  let lateCancellation = false
  vi.spyOn(h.service as any, 'update').mockImplementation(async (...args: any[]) => {
    const result = await update(...args)
    if (args[0] === 'terminal-race' && result.status === 'ready' && !result.snapshotPerformance) {
      lateCancellation = true
      expect(await h.service.cancel('parent', 'terminal-race')).toMatchObject({ status: 'ready', stopped: false })
    }
    return result
  })
  await run(h, 'terminal-race')
  expect(lateCancellation).toBe(true)
  expect((await new DelegationJobService(h.options).readArtifact('parent', 'terminal-race', 'a/implementation.js')).bytes)
    .toEqual(Buffer.from('export default 17;'))
})

it('cancels in-flight materialization and removes only its owned partial copy and artifacts before settlement', async () => {
  const h = await fixture(); await run(h, 'retained')
  const retainedEntity = await entity(h.artifact('retained', 'a/implementation.js'))
  let reached!: () => void, release!: () => void
  const atWrite = new Promise<void>(r => { reached = r }), held = new Promise<void>(r => { release = r })
  const write = fs.writeFile.bind(fs)
  vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
    if (String(args[0]).startsWith(h.options.copyRootBase) && String(args[0]).endsWith('second.js')) { reached(); await held }
    return write(...args)
  })
  await h.service.startSnapshot({ runId: 'parent', jobId: 'cancelled', taskId: 'cancelled', sources: [
    { source: 'first', name: 'first.js', mimeType: 'text/javascript', version: '1', bytes: bytes('export default 1') },
    { source: 'second', name: 'second.js', mimeType: 'text/javascript', version: '2', bytes: bytes('export default 2') },
  ] })
  await atWrite
  const cancelled = h.service.cancel('parent', 'cancelled'); release()
  expect(await cancelled).toMatchObject({ status: 'cancelled', stopped: true })
  const receipt = JSON.parse(await fs.readFile(path.join(h.options.directory, hash('cancelled'), 'state.json'), 'utf8'))
  await expect(fs.stat(receipt.copyRoot)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(h.service.readArtifact('parent', 'cancelled', 'first.js')).rejects.toMatchObject({ code: 'artifact-not-ready' })
  expect(await entity(h.artifact('retained', 'a/implementation.js'))).toBe(retainedEntity)
  expect((await h.service.readArtifact('parent', 'retained', 'a/implementation.js')).bytes).toEqual(Buffer.from('export default 17;'))
})

it('reuses only pure parsing/proof while resolving identical script text against each original directory and media bytes', () => {
  const cache: JavaScriptAnalysisCache = new Map(), hits: boolean[] = []
  const code = 'const img = document.createElement("img"); img.src = "./asset.svg"; document.body.append(img);'
  const make = (base: string, color: string) => ({ html: `<script type="module" src="./${base}/entry.js"></script>`, siblingFiles: new Map([
    [`${base}/entry.js`, bytes(code)], [`${base}/asset.svg`, bytes(`<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${color}"/></svg>`)],
  ]) })
  const a = make('a', 'red'), b = make('b', 'blue')
  for (const input of [a, b]) expect(extractHtmlResources({ ...input, javascriptAnalysisCache: cache,
    onJavaScriptAnalysis: hit => hits.push(hit) })).toEqual(extractHtmlResources(input))
  expect(hits).toEqual([false, true])
  expect(extractHtmlResources(b).localReferences).toContain('b/asset.svg')
  expect(extractHtmlResources(b).resources[0]!.bytes).not.toEqual(extractHtmlResources(a).resources[0]!.bytes)
  const lookup = 'const target=document.getElementById("consumer"); target.src="./asset.svg";'
  for (const tag of ['img', 'script']) {
    const input = { html: `<${tag} id="consumer"></${tag}><script type="module" src="./entry.js"></script>`,
      siblingFiles: new Map([['entry.js', bytes(lookup)], ['asset.svg', bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')]]) }
    expect(extractHtmlResources({ ...input, javascriptAnalysisCache: cache })).toEqual(extractHtmlResources(input))
  }
})
