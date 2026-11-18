import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
import { unzipSync, strFromU8 } from 'fflate'
import { ComponentProjectFileCoordinator, type ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { captureCreationCandidate, recoverCreationCandidate } from '../../src/main/workbench/execution/creationWorkflow'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { CreationCandidate } from '../../src/shared/workbench/creationWorkflow'

// No provider or writer is created. Original inputs are opened read-only; each run owns fresh output Jobs.
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const output = path.resolve('output/creation-remediation-20261111/performance')
const originalRoot = 'output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm'
const recordPath = path.join(originalRoot, 'limited-original-records.json')
const glxPath = path.join(originalRoot, 'workspace/雨水与海绵校园24页.glx')
const fixture = path.join(output, 'fixed-input')
const label = process.argv[2] ?? 'after'
const Service: typeof DelegationJobService = label === 'baseline-counts'
  ? createRequire(import.meta.url)(path.join(output, 'baseline-service.cjs')).DelegationJobService : DelegationJobService

async function physical(directory: string) {
  const entities = new Map<string, number>(); let files = 0, logicalBytes = 0
  async function walk(dir: string) {
    for (const file of await fs.readdir(dir, { withFileTypes: true })) {
      const filename = path.join(dir, file.name)
      if (file.isDirectory()) await walk(filename)
      else if (file.isFile() && file.name !== 'state.json') {
        const stat = await fs.stat(filename, { bigint: true }); files++; logicalBytes += Number(stat.size)
        entities.set(`${stat.dev}:${stat.ino}`, Number(stat.size))
      }
    }
  }
  await walk(directory)
  return { files, logicalBytes, physicalEntities: entities.size, physicalBytes: [...entities.values()].reduce((a, b) => a + b, 0) }
}

async function main() {
  const recordsBytes = await fs.readFile(recordPath), glxBytes = await fs.readFile(glxPath)
  assert.equal(hash(recordsBytes), '6d3933cf967a466f9bc9b4e7696d8477a04e8bc2826db2eea7e8647164fe862a')
  assert.equal(hash(glxBytes), '723d6fdeed462b60f07b95858eecfbeab5cc957ef0922ec6dae61aa77c35e3ff')
  const records = JSON.parse(recordsBytes.toString()), project = JSON.parse(strFromU8(unzipSync(glxBytes)['project.json']!))
  const calls = records.runs.flatMap((run: any) => run.tools).filter((tool: any) => tool.call.name === 'workflow.candidate' && tool.result?.data?.candidate)
  assert.equal(calls.length, 5)
  await fs.mkdir(output, { recursive: true })
  const directory = await fs.mkdtemp(path.join(output, `${label}-`)), rows: any[] = []
  const locations = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') }
  const jobs = new Service(locations)
  process.stdout.write(JSON.stringify({ directory, label }) + '\n')
  for (const [index, call] of calls.entries()) {
    const prior = call.result.data.candidate as CreationCandidate, jobId = `delegate-perf-${label}-${index + 1}`
    const fixedIndex = path.join(fixture, `group-${index + 1}.json`)
    let sourceSummary: any
    const seal = async (sources: readonly PreparedTaskSource[]) => {
      const originals = new Map(prior.files.map(file => [file.name, file]))
      for (const source of sources) if (source.name !== '__creation_candidate.json') {
        const original = originals.get(source.name); assert(original)
        assert.equal(hash(source.bytes), original.digest); assert.equal(source.bytes.byteLength, original.byteLength)
      }
      const identities = new Map<string, number>()
      for (const source of sources) {
        const key = JSON.stringify([source.source, source.version, hash(source.bytes)])
        identities.set(key, (identities.get(key) ?? 0) + 1)
      }
      sourceSummary = { files: sources.length, bytes: sources.reduce((sum, s) => sum + s.bytes.length, 0),
        identityEntities: identities.size, repeatedIdentityFiles: [...identities.values()].reduce((sum, n) => sum + Math.max(0, n - 1), 0),
        runtimeFiles: sources.filter(s => s.modelRole === 'standard-runtime').length,
        runtimeBytes: sources.filter(s => s.modelRole === 'standard-runtime').reduce((sum, s) => sum + s.bytes.length, 0) }
      const io = { readFiles: 0, readBytes: 0, writeFiles: 0, writeBytes: 0, links: 0 }
      const parserCounts = { moduleEntryParses: 0, mediaEntryParses: 0, mediaProofCalls: 0, mediaValidationParses: 0 }
      ;(globalThis as any).__guolingSnapshotParseCounts = parserCounts
      const readFile = fs.readFile.bind(fs), writeFile = fs.writeFile.bind(fs), link = fs.link.bind(fs)
      const counted = (name: unknown) => typeof name === 'string' && (name.startsWith(locations.copyRootBase) || name.includes(`${path.sep}artifacts${path.sep}`) && name.startsWith(locations.directory))
      fs.readFile = (async (...args: any[]) => { const value = await (readFile as any)(...args); if (counted(args[0])) { io.readFiles++; io.readBytes += Buffer.byteLength(value) }; return value }) as typeof fs.readFile
      fs.writeFile = (async (...args: any[]) => { await (writeFile as any)(...args); if (counted(args[0])) { io.writeFiles++; io.writeBytes += Buffer.byteLength(args[1]) } }) as typeof fs.writeFile
      fs.link = (async (...args: any[]) => { await (link as any)(...args); if (counted(args[1])) io.links++ }) as typeof fs.link
      let peakRss = process.memoryUsage().rss; const sample = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 25)
      const start = performance.now()
      let status
      try {
        await jobs.startSnapshot({ runId: 'performance-fixed-input', jobId, taskId: jobId, sources })
        status = await jobs.wait('performance-fixed-input', jobId, 10000)
        while (!status.terminal) status = await jobs.wait('performance-fixed-input', jobId, 10000)
        // Await the original owner, including the durable performance receipt.
        await (jobs as any).active.get(jobId)?.work
        status = await jobs.status('performance-fixed-input', jobId)
      } finally { clearInterval(sample); fs.readFile = readFile; fs.writeFile = writeFile; fs.link = link }
      const wallMs = performance.now() - start
      assert.equal(status.status, 'ready', status.reason ?? 'Snapshot did not become ready')
      const cold = new Service(locations), coldStatus = await cold.status('performance-fixed-input', jobId)
      assert.deepEqual(coldStatus.artifacts, status.artifacts)
      const manifest = await cold.readArtifact('performance-fixed-input', jobId, '__creation_candidate.json')
      const recovered = recoverCreationCandidate(manifest.bytes, status.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) })))
      for (const source of sources) {
        const read = await cold.readArtifact('performance-fixed-input', jobId, source.name)
        assert.equal(hash(read.bytes), hash(source.bytes)); assert.equal(read.bytes.length, source.bytes.length)
      }
      const state = JSON.parse(await fs.readFile(path.join(locations.directory, hash(jobId), 'state.json'), 'utf8'))
      const sealed = await physical(path.join(locations.directory, hash(jobId), 'artifacts'))
      const copies = await physical(state.copyRoot)
      const row = { index: index + 1, jobId, originalCandidate: prior.id, fixedInput: sourceSummary, wallMs, peakRss,
        io, ...(label === 'baseline-counts' ? { parserCounts } : {}), performance: status.snapshotPerformance, sealed, copies, coldRecovery: true, allLogicalBytesVerified: true,
        recoveredCandidateId: (recovered as any).data.candidate.id }
      rows.push(row)
      await fs.writeFile(path.join(directory, `group-${index + 1}.json`), JSON.stringify(row, null, 2))
      process.stdout.write(JSON.stringify({ group: index + 1, wallMs, sourceSummary, sealed, io }) + '\n')
      return status.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) }))
    }
    if (label === 'before') {
      const scope = prior.scopes[0]!, snapshot = { documentId: scope.documentId, epoch: scope.epoch, revision: 8,
        model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } } as ComponentProjectSnapshot
      const coordinator = new ComponentProjectFileCoordinator({ document: async () => snapshot,
        scope: () => ({ kind: 'surfaces', surfaces: prior.scopes.map(scope => ({ surfaceId: (scope.target as any).container.surfaceId })) }),
        apply: async () => { throw new Error('read-only fixed input') }, source: async () => { throw new Error('No live source reads') } })
      await captureCreationCandidate(call.call.input, { prepareTarget: target => coordinator.prepareTaskTargetInputs('original-readonly', target), seal: async sources => {
        await fs.mkdir(path.join(fixture, 'bytes'), { recursive: true })
        const entries = []
        for (const { bytes, ...source } of sources) {
          const digest = hash(bytes), filename = path.join(fixture, 'bytes', digest)
          try { await fs.writeFile(filename, bytes, { flag: 'wx' }) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; assert.equal(hash(await fs.readFile(filename)), digest) }
          entries.push({ ...source, digest })
        }
        await fs.writeFile(fixedIndex, JSON.stringify(entries), { flag: 'wx' })
        return seal(sources)
      } })
    } else {
      const entries = JSON.parse(await fs.readFile(fixedIndex, 'utf8'))
      const sources = await Promise.all(entries.map(async ({ digest, ...source }: any) => {
        const bytes = new Uint8Array(await fs.readFile(path.join(fixture, 'bytes', digest))); assert.equal(hash(bytes), digest)
        return { ...source, bytes }
      }))
      await seal(sources)
    }
  }
  assert.equal(hash(await fs.readFile(recordPath)), hash(recordsBytes)); assert.equal(hash(await fs.readFile(glxPath)), hash(glxBytes))
  const result = { label, directory, modelRequests: 0, originalInputsUnchanged: true,
    original: { recordPath, recordsSha256: hash(recordsBytes), glxPath, glxSha256: hash(glxBytes) },
    boundary: 'Five exact fixed source groups from original GLX through Coordinator and candidate capture; actual snapshot Job, closure and cold recovery. Timings are sequential isolated service wall time, not root creation latency; cold OS cache not claimed. Parse counts describe source closure parser calls/cache hits, not all HTML parser operations.',
    rows, totals: { wallMs: rows.reduce((s, r) => s + r.wallMs, 0), physical: await physical(directory),
      sealedPhysicalBytes: rows.reduce((s, r) => s + r.sealed.physicalBytes, 0), sealedEntities: rows.reduce((s, r) => s + r.sealed.physicalEntities, 0),
      writeBytes: rows.reduce((s, r) => s + r.io.writeBytes, 0), readBytes: rows.reduce((s, r) => s + r.io.readBytes, 0),
      parseCalls: rows.reduce((s, r) => s + (r.performance?.io.parseCalls ?? 0), 0), parseCacheHits: rows.reduce((s, r) => s + (r.performance?.io.parseCacheHits ?? 0), 0) } }
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
  await fs.writeFile(path.join(output, `${label}-latest.json`), JSON.stringify({ directory, result: path.join(directory, 'result.json') }, null, 2))
  process.stdout.write(JSON.stringify({ result: path.join(directory, 'result.json'), totals: result.totals }) + '\n')
}
void main().catch(error => { process.stderr.write(String(error.stack ?? error) + '\n'); process.exitCode = 1 })
