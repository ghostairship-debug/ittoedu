import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ComputeArtifact, ComputeJobInput, ComputeJobLogs, ComputeJobSnapshot, ComputeProgramMember } from '../../../shared/workbench/compute'
import { waitForHostWork } from '../../../shared/workbench/jobWait'
import { flowImageDimensions } from '../../../shared/imageDimensions'
import { wavDuration } from '../admittedMediaResource'
import { JsWasmWorkerComputeBackend } from './JsWasmWorkerComputeBackend'
import type { ComputeBackend, ComputeProcess } from './ComputeBackend'

type OutputDiagnostic = { name: string; code: string; message: string }
type StoredJob = ComputeJobSnapshot & { version: 1 | 2; containerName?: string;
  backend?: ComputeBackend['kind']; executionId?: string; logs: ComputeJobLogs['entries'];
  members?: readonly ComputeProgramMember[];
  outputDiagnostics?: OutputDiagnostic[];
  locations?: { input: string; work: string; output: string };
  inputs?: { name: string; version: string; byteLength: number }[] }
type Active = { runId: string; work: Promise<void>; process?: ComputeProcess; starting: boolean; cancelled: boolean }
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const forbidden = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i
function safeName(name: string): string {
  if (typeof name !== 'string' || name.length < 1 || name.includes('\\') || name.includes(':') || name.includes('\0')) throw new Error('作业文件名无效')
  const parts = name.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ') || forbidden.test(part))) throw new Error('作业文件名无效')
  return parts.join('/')
}

/** A script may resolve a sibling from its own path. Put the whole current
 * source beside the other arguments when possible, otherwise retain the
 * source's private directory and pass that exact entry path. */
function commandInputs(files: NonNullable<ComputeJobInput['inputs']>) {
  if (!files.some(file => file.resourceOf)) return files
  const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
  const parents = (name: string) => {
    const parts = name.split('/')
    return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'))
  }
  const occupied = new Map(files.map(file => [key(file.name), file.bytes]))
  const directories = new Set(files.flatMap(file => parents(key(file.name))))
  const entries = new Map(files.map(file => [file.name, file]))
  const groups = new Map<string, typeof files[number][]>()
  for (const file of files) {
    if (!file.resourceOf) continue
    const owner = entries.get(file.resourceOf)
    if (!owner) continue
    const group = groups.get(owner.name) ?? [owner]
    group.push(file)
    groups.set(owner.name, group)
  }
  const placed = new Map<string, string | null>()
  for (const [owner, group] of groups) {
    const prefix = path.posix.dirname(owner) + '/'
    const moves = group.map(file => ({ file, name: file.name.slice(prefix.length) }))
    if (moves.some(({ file, name }) => {
      if (!file.name.startsWith(prefix)) return true
      const target = key(name), existing = occupied.get(target)
      if (target === '__main__.py' || directories.has(target)
        || parents(target).some(parent => parent === '__main__.py' || occupied.has(parent))) return true
      return existing && (!file.resourceOf || Buffer.compare(existing, file.bytes) !== 0)
    })) continue
    for (const { file, name } of moves) {
      const target = key(name)
      placed.set(file.name, occupied.has(target) ? null : name)
      occupied.set(target, file.bytes)
      for (const parent of parents(target)) directories.add(parent)
    }
  }
  return files.flatMap(file => {
    const name = placed.get(file.name)
    return name === null ? [] : [{ ...file, name: name ?? file.name }]
  })
}
function mime(name: string): string {
  switch (path.extname(name).toLowerCase()) {
    case '.json': return 'application/json'
    case '.csv': return 'text/csv'
    case '.txt': return 'text/plain'
    case '.html': return 'text/html'
    case '.svg': return 'image/svg+xml'
    case '.wasm': return 'application/wasm'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.wav': return 'audio/wav'
    case '.mp3': return 'audio/mpeg'
    case '.mp4': return 'video/mp4'
    case '.png': return 'image/png'
    case '.jpg': case '.jpeg': return 'image/jpeg'
    default: return 'application/octet-stream'
  }
}
export class ComputeJobError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'ComputeJobError' }
}

/** Durable, scratch-only compute owner. Canonical file delivery stays with A1/FileService. */
export class ComputeJobService {
  private readonly directory: string
  private readonly active = new Map<string, Active>()
  private readonly cancellations = new Map<string, Promise<ComputeJobSnapshot>>()
  private readonly tails = new Map<string, Promise<unknown>>()
  constructor(options: { directory: string; backend: ComputeBackend; now?: () => Date }) {
    this.javascript = options.backend.kind === 'js-wasm' ? options.backend : new JsWasmWorkerComputeBackend()
    this.directory = path.resolve(options.directory); this.backend = options.backend; this.now = options.now ?? (() => new Date())
  }
  private readonly javascript: ComputeBackend
  private readonly backend: ComputeBackend
  private readonly now: () => Date
  get usesNativePython() { return this.backend.kind === 'native-python' }
  availability(language: ComputeJobInput['language'] = 'python') { return (language === 'javascript' ? this.javascript : this.backend).availability() }
  private folder(jobId: string) {
    if (typeof jobId !== 'string' || !jobId) throw new ComputeJobError('invalid-job', '计算作业身份无效')
    return path.join(this.directory, digest(jobId))
  }
  private stateFile(jobId: string) { return path.join(this.folder(jobId), 'state.json') }
  private serial<T>(jobId: string, action: () => Promise<T>): Promise<T> {
    const prior = this.tails.get(jobId) ?? Promise.resolve()
    const current = prior.catch(() => undefined).then(action)
    const tail = current.catch(() => undefined)
    this.tails.set(jobId, tail)
    void tail.finally(() => { if (this.tails.get(jobId) === tail) this.tails.delete(jobId) })
    return current
  }
  private async save(job: StoredJob): Promise<void> {
    const filename = this.stateFile(job.jobId), temporary = `${filename}.${randomUUID()}.tmp`
    await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 })
    try {
      const handle = await fs.open(temporary, 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify(job)); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
  private async load(jobId: string): Promise<StoredJob | null> {
    let source: string
    try { source = await fs.readFile(this.stateFile(jobId), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    try {
      const job = JSON.parse(source) as StoredJob
      const identity = `guoling-compute-${digest(jobId).slice(0, 32)}`
      if (job.jobId !== jobId || !job.runId || !job.requestDigest
        || !(job.version === 1 && job.containerName === identity
          || job.version === 2 && job.executionId === identity && ['native-python', 'pyodide', 'podman', 'js-wasm'].includes(job.backend!)) || !Array.isArray(job.logs)
        || !Array.isArray(job.outputNames) || !Array.isArray(job.artifacts)) throw new Error()
      return job
    } catch { throw new ComputeJobError('job-corrupt', '计算作业记录损坏，未重新执行') }
  }
  private expose(job: StoredJob): ComputeJobSnapshot {
    const { version: _version, containerName: _containerName, executionId: _executionId, backend: _backend, logs: _logs, members: _members, ...snapshot } = job
    // Keep environment diagnostics in job.logs. A successful program's actual
    // output should not fall off the first page behind dependency installation.
    if (job.status === 'ready') {
      const first = job.logs.findIndex(entry => entry.stream !== 'system')
      if (first > 0) snapshot.programOutputAfter = first
    }
    return structuredClone(snapshot)
  }
  private async update(jobId: string, mutate: (job: StoredJob) => void): Promise<StoredJob> {
    return this.serial(jobId, async () => {
      const job = await this.load(jobId)
      if (!job) throw new ComputeJobError('unknown-job', '计算作业不存在')
      mutate(job); job.updatedAt = this.now().toISOString(); await this.save(job); return job
    })
  }
  private async recoverInterrupted(job: StoredJob): Promise<void> {
    const backend = job.backend === 'js-wasm' ? this.javascript : this.backend
    const sameBackend = (job.version === 1 ? 'podman' : job.backend) === backend.kind
    const identity = job.version === 1 ? job.containerName! : job.executionId!
    const observed = sameBackend ? await backend.inspectExecution?.(identity) ?? 'unknown' : 'unknown'
    const stopped = observed === 'running' ? await backend.stopExecution?.(identity) ?? false : false
    job.status = 'unknown'
    job.reason = observed === 'running'
      ? stopped ? '恢复时发现计算仍运行，已停止；此前输出未知，未自动交付或重放。' : '恢复时发现计算仍运行，但停止未获确认；输出未知，未自动交付或重放。'
      : observed === 'unknown' ? '恢复时无法确认原执行状态；输出未知，未自动交付或重放。'
        : '执行进程已中断，先前输出未知；未自动交付或重放。'
    job.updatedAt = this.now().toISOString()
    await this.save(job)
  }
  private request(input: ComputeJobInput) {
    const js = input.language === 'javascript'
    const backend = js ? this.javascript : this.backend
    if (!input.runId || !input.jobId || !js && (input.language !== 'python' || backend.kind === 'js-wasm')
      || typeof input.code !== 'string' && (js || !input.program)
      || input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 2147483647))
      throw new ComputeJobError('invalid-input', '计算任务身份、语言、源码或超时无效')
    const frozen = (input.inputs ?? []).map(file => ({ name: safeName(file.name), bytes: Uint8Array.from(file.bytes), resourceOf: file.resourceOf }))
    const outputNames = (input.outputNames ?? []).map(safeName)
    const nameKey = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
    if (new Set(frozen.map(file => nameKey(file.name))).size !== frozen.length
      || new Set(outputNames.map(nameKey)).size !== outputNames.length || frozen.some(file => nameKey(file.name) === '__main__.py'))
      throw new ComputeJobError('invalid-input', '计算输入或输出声明重名')
    const files = input.inputArgs ? commandInputs(frozen) : frozen
    const inputs = files.map(({ name, bytes }) => ({ name, bytes }))
    const program = js ? 'javascript' : input.program ?? 'python3', argv = [...(input.argv ?? (!js && input.code !== undefined ? ['/job/input/__main__.py'] : []))]
    if (input.inputArgs) argv.push(...files.filter(file => !file.resourceOf).map(file => js ? file.name : '/job/input/' + file.name))
    if (input.dependencies?.length && backend.kind !== 'native-python')
      throw new ComputeJobError('unsupported-dependencies', '当前计算后端不支持项目依赖，请选择原生 Python。')
    const environment = input.dependencies ? { dependencies: [...input.dependencies],
      ...(input.dependencies.length && { scope: input.scope || input.runId }) } : {}
    const requestDigest = digest(JSON.stringify({ runId: input.runId, language: input.language, code: input.code,
      timeoutMs: input.timeoutMs, program, argv, inputs: inputs.map(file => ({ name: file.name, digest: digest(file.bytes) })), outputNames, ...environment }))
    return { backend, timeoutMs: input.timeoutMs, inputs, outputNames, program, argv, code: input.code, requestDigest, environment }
  }
  async start(input: ComputeJobInput, members: readonly ComputeProgramMember[] = []): Promise<ComputeJobSnapshot> {
    // Capture caller-owned metadata before waiting; request() separately copies input bytes.
    input = { ...input, argv: input.argv ? [...input.argv] : undefined }
    const frozen = this.request(input)
    const bindings = structuredClone(members)
    return this.serial(input.jobId, async () => {
      const prior = await this.load(input.jobId)
      if (prior) {
        if (prior.runId !== input.runId || prior.requestDigest !== frozen.requestDigest) throw new ComputeJobError('job-conflict', '计算作业身份已绑定其他请求')
        if (!this.active.has(input.jobId) && (prior.status === 'preparing' || prior.status === 'running')) {
          await this.recoverInterrupted(prior)
        }
        return this.expose(prior)
      }
      const available = await frozen.backend.availability()
      if (!available.available) throw new ComputeJobError('backend-unavailable', available.reason ?? '受限执行后端未配置')
      const root = this.folder(input.jobId)
      try { await fs.access(root); throw new ComputeJobError('job-create-unknown', '作业目录已存在但没有完整回执，未重复执行；请使用新的作业身份。') }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      await fs.mkdir(path.join(root, 'input'), { recursive: true, mode: 0o700 })
      await fs.mkdir(path.join(root, 'output'), { recursive: true, mode: 0o700 })
      for (const file of frozen.inputs) {
        const filename = path.join(root, 'input', ...file.name.split('/'))
        await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 })
        await fs.writeFile(filename, file.bytes, { flag: 'wx', mode: 0o600 })
      }
      if (input.language === 'python' && input.code !== undefined) await fs.writeFile(path.join(root, 'input', '__main__.py'), input.code, { flag: 'wx', mode: 0o600 })
      const now = this.now().toISOString()
      const executionId = `guoling-compute-${digest(input.jobId).slice(0, 32)}`
      const job: StoredJob = { version: 2, executionId, backend: frozen.backend.kind ?? 'podman', jobId: input.jobId, runId: input.runId, requestDigest: frozen.requestDigest,
        status: 'preparing', createdAt: now, updatedAt: now, stopped: false, outputNames: frozen.outputNames, artifacts: [], logs: [],
        locations: frozen.backend.locations?.(root) ?? { input: '/job/input', work: '/job/work', output: '/job/output' },
        members: bindings,
        inputs: frozen.inputs.map(file => ({ name: file.name, version: `sha256:${digest(file.bytes)}`, byteLength: file.bytes.byteLength })) }
      await this.save(job)
      const active: Active = { runId: input.runId, work: Promise.resolve(), starting: false, cancelled: false }
      this.active.set(input.jobId, active)
      active.work = this.execute(input.jobId, root, frozen, executionId, active).finally(() => { if (this.active.get(input.jobId) === active) this.active.delete(input.jobId) })
      void active.work.catch(() => undefined)
      return this.expose(job)
    })
  }
  private async artifact(root: string, name: string): Promise<{ artifact: ComputeArtifact; bytes: Uint8Array }> {
    const outputRoot = path.join(root, 'output')
    if ((await fs.lstat(outputRoot)).isSymbolicLink()) throw new ComputeJobError('output-symlink', '输出目录不能是链接')
    let current = outputRoot
    for (const segment of name.split('/')) {
      current = path.join(current, segment)
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink()) throw new ComputeJobError('output-symlink', '计算输出包含链接，未登记为成果')
    }
    const stat = await fs.stat(current)
    if (!stat.isFile() || stat.size <= 0) throw new ComputeJobError('output-invalid', '计算输出缺失或为空')
    const bytes = await fs.readFile(current)
    if (name.endsWith('.json')) { try { JSON.parse(bytes.toString('utf8')) } catch { throw new ComputeJobError('output-invalid', 'JSON 计算结果无法解析') } }
    if (name.endsWith('.png') && !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new ComputeJobError('output-invalid', 'PNG 计算结果签名无效')
    const mimeType = mime(name)
    const size = mimeType !== 'image/svg+xml' && mimeType.startsWith('image/') ? flowImageDimensions(bytes, mimeType) : undefined
    const durationSeconds = mimeType === 'audio/wav' ? wavDuration(bytes) : undefined
    return { bytes, artifact: { name, digest: digest(bytes), byteLength: bytes.byteLength, mimeType, ...size,
      ...(durationSeconds !== undefined && { durationSeconds }) } }
  }
  /** Output names are discovered by the owner when the content did not request a fixed list. */
  private async outputNames(root: string, diagnostics: OutputDiagnostic[]): Promise<string[]> {
    const names: string[] = []
    const visit = async (directory: string, prefix: string) => {
      let entries
      try { entries = await fs.readdir(directory, { withFileTypes: true }) }
      catch (error) {
        diagnostics.push({ name: prefix || '.', code: (error as NodeJS.ErrnoException).code ?? 'output-invalid',
          message: error instanceof Error ? error.message : '计算输出目录无法读取' })
        return
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const name = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) await visit(path.join(directory, entry.name), name)
        else names.push(name)
      }
    }
    await visit(path.join(root, 'output'), '')
    return names
  }
  private async execute(jobId: string, root: string, frozen: ReturnType<ComputeJobService['request']>, executionId: string, active: Active): Promise<void> {
    let processStarted = false, processFinished = false
    let artifacts: ComputeArtifact[] = []
    const diagnostics: OutputDiagnostic[] = []
    try {
      if (active.cancelled) return
      active.starting = true
      const process = await frozen.backend.start({ timeoutMs: frozen.timeoutMs, directory: root, program: frozen.program, argv: frozen.argv, executionId,
        code: frozen.code, inputs: frozen.inputs, ...frozen.environment, onLog: line => {
          void this.update(jobId, job => { job.logs = [...job.logs, ...this.logLines('system', line)] }).catch(() => undefined)
        } })
      processStarted = true
      active.process = process; active.starting = false
      if (active.cancelled) await process.cancel()
      else await this.update(jobId, job => { if (!job.stopped) job.status = 'running' })
      const outcome = await process.done
      processFinished = true
      diagnostics.push(...outcome.outputDiagnostics ?? [])
      if (!active.cancelled && !outcome.cancelled && outcome.exitCode === 0) for (const output of outcome.outputs ?? []) {
        if (active.cancelled) break
        try {
          const name = safeName(output.name), filename = path.join(root, 'output', ...name.split('/'))
          let parent = root
          for (const part of ['output', ...name.split('/').slice(0, -1)]) {
            parent = path.join(parent, part)
            try { await fs.mkdir(parent, { mode: 0o700 }) }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
            const stat = await fs.lstat(parent)
            if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('计算输出目录包含链接')
          }
          if (active.cancelled) break
          await fs.writeFile(filename, output.bytes, { flag: 'wx', mode: 0o600 })
        } catch (error) {
          diagnostics.push({ name: output.name, code: 'output-invalid', message: error instanceof Error ? error.message : '计算成果无法保存到作业目录' })
        }
      }
      // Process facts survive even when an output is missing or malformed.
      await this.update(jobId, job => {
        job.logs = [...job.logs, ...this.logLines('stdout', outcome.stdout), ...this.logLines('stderr', outcome.stderr)]
        if (outcome.truncated) job.logs = [...job.logs, ...this.logLines('system', '后端返回的日志已截断')]
        job.exitCode = outcome.exitCode
      })
      const names = outcome.exitCode === 0
        ? frozen.outputNames.length ? frozen.outputNames : await this.outputNames(root, diagnostics) : frozen.outputNames
      if (outcome.exitCode === 0) for (const name of names) {
        try { artifacts.push((await this.artifact(root, safeName(name))).artifact) }
        catch (error) {
          diagnostics.push({ name, code: error instanceof ComputeJobError ? error.code : (error as NodeJS.ErrnoException).code ?? 'output-invalid',
            message: error instanceof Error ? error.message : '计算输出无法读取' })
        }
      }
      await this.update(jobId, job => {
        job.artifacts = artifacts
        job.outputNames = names
        job.outputDiagnostics = diagnostics
        if (diagnostics.length) {
          job.reason = diagnostics.map(item => `${item.name}: ${item.message}`).join('；')
          job.logs = [...job.logs, ...this.logLines('system', job.reason)]
        }
        if (outcome.timedOut) {
          job.status = outcome.exitCode === null ? 'unknown' : 'failed'
          job.reason = outcome.stderr
        } else if (outcome.exitCode === null && !outcome.cancelled) {
          job.status = 'unknown'
          job.reason = active.cancelled || job.stopped ? '计算进程停止未获确认；未交付或重放。' : '计算进程未返回可确认的退出码；未交付或重放。'
        } else if (job.stopped || active.cancelled || outcome.cancelled)
          job.status = outcome.cancelled && !artifacts.length ? 'cancelled' : 'unapplied'
        else if (outcome.exitCode === 0) job.status = diagnostics.length && !artifacts.length ? 'failed' : 'ready'
        else { job.status = 'failed'; job.reason = `计算进程退出码 ${outcome.exitCode ?? 'unknown'}` }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '计算后端失败'
      await this.update(jobId, job => {
        job.status = processStarted && !processFinished ? 'unknown' : 'failed'
        job.reason = message.slice(0, 1000)
        job.artifacts = artifacts
        job.outputDiagnostics = diagnostics
        job.logs = [...job.logs, ...this.logLines('system', message)]
      }).catch(() => undefined)
    }
  }
  private logLines(stream: 'stdout' | 'stderr' | 'system', source: string): ComputeJobLogs['entries'] {
    const now = Date.now()
    return source.split(/\r?\n/).filter(Boolean).map((line, index) => ({ cursor: index + 1, time: now, stream, message: line }))
  }
  private ownedJob(runId: string, jobId: string) {
    return this.serial(jobId, async () => {
      const value = await this.load(jobId)
      if (!value) throw new ComputeJobError('unknown-job', '计算作业不存在')
      if (value.runId !== runId) throw new ComputeJobError('job-not-authorized', '计算作业不属于当前运行')
      if (!this.active.has(jobId) && (value.status === 'preparing' || value.status === 'running')) {
        await this.recoverInterrupted(value)
      }
      return value
    })
  }
  async status(runId: string, jobId: string): Promise<ComputeJobSnapshot> {
    return this.expose(await this.ownedJob(runId, jobId))
  }
  /** Enumerate the owner's original receipts. Looking at the list must not stop an interrupted process. */
  async listJobs(runIds: ReadonlySet<string>) {
    const folders = await fs.readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const matches: Pick<ComputeJobSnapshot, 'jobId' | 'runId' | 'status' | 'createdAt'>[] = []
    for (const folder of folders) {
      if (!/^[a-f0-9]{64}$/.test(folder)) continue
      try {
        const job = JSON.parse(await fs.readFile(path.join(this.directory, folder, 'state.json'), 'utf8')) as StoredJob
        if (!runIds.has(job.runId) || typeof job.jobId !== 'string' || digest(job.jobId) !== folder) continue
        const { runId, jobId, status, createdAt } = job
        matches.push({ runId, jobId, status, createdAt })
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return matches
  }
  async readProgramInput(runId: string, jobId: string, member: ComputeProgramMember): Promise<string | undefined> {
    const job = await this.ownedJob(runId, jobId)
    if (job.status !== 'ready' || job.stopped) throw new ComputeJobError('artifact-not-ready', '计算成果未准备好或已撤销')
    // Older jobs retained the input names and versions but no project binding.
    if (job.members && !job.members.some(saved => saved.projectId === member.projectId
      && saved.instanceId === member.instanceId && saved.name === member.name)) return
    const input = job.inputs?.find(file => file.name === member.name)
    if (!input) return
    const bytes = await fs.readFile(path.join(this.folder(jobId), 'input', ...safeName(input.name).split('/')))
    if (input.version !== 'sha256:' + digest(bytes))
      throw new ComputeJobError('input-changed', '原计算输入已经变化，已保留当前网页原稿。')
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  async wait(runId: string, jobId: string, milliseconds: number, signal?: AbortSignal): Promise<ComputeJobSnapshot> {
    const current = await this.status(runId, jobId)
    if (current.status !== 'preparing' && current.status !== 'running') return current
    await waitForHostWork(this.active.get(jobId)?.work, milliseconds, signal)
    return this.status(runId, jobId)
  }
  async logs(runId: string, jobId: string, after = 0, limit = 100): Promise<ComputeJobLogs> {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1)
      throw new ComputeJobError('invalid-page', '作业日志分页无效：after 须为非负安全整数，limit 须为正安全整数；用 nextCursor 继续读取。')
    const job = await this.load(jobId)
    if (!job) throw new ComputeJobError('unknown-job', '计算作业不存在')
    if (job.runId !== runId) throw new ComputeJobError('job-not-authorized', '计算作业不属于当前运行')
    const entries = job.logs.slice(after, after + Math.min(limit, 100)).map((entry, index) => ({ ...entry, cursor: after + index + 1 }))
    return { entries, nextCursor: entries.at(-1)?.cursor ?? after }
  }
  async cancel(runId: string, jobId: string): Promise<ComputeJobSnapshot> {
    const key = `${runId}\u0000${jobId}`
    const existing = this.cancellations.get(key)
    if (existing) return existing
    const work = this.cancelOnce(runId, jobId)
    this.cancellations.set(key, work)
    try { return await work }
    finally { if (this.cancellations.get(key) === work) this.cancellations.delete(key) }
  }
  private async cancelOnce(runId: string, jobId: string): Promise<ComputeJobSnapshot> {
    const current = await this.status(runId, jobId)
    if (current.status !== 'preparing' && current.status !== 'running') return current
    const active = this.active.get(jobId)
    if (active) active.cancelled = true
    const stopped = active?.process ? await active.process.cancel() : !active?.starting
    const job = await this.update(jobId, value => {
      value.stopped = true
      if (value.status === 'preparing' || value.status === 'running') {
        value.status = stopped ? 'cancelled' : 'unknown'
        value.reason = stopped ? '计算已停止，未向正式文件交付成果。' : '停止请求后的外部进程状态未知；不会自动重放或交付。'
      }
    })
    return this.expose(job)
  }
  /** Called after the run's write authority has been revoked by the Gateway. */
  async cancelRun(runId: string): Promise<void> {
    await Promise.allSettled([...this.active.entries()].filter(([, active]) => active.runId === runId)
      .map(([jobId]) => this.cancel(runId, jobId)))
  }
  async readArtifact(runId: string, jobId: string, name: string): Promise<{ artifact: ComputeArtifact; bytes: Uint8Array }> {
    const job = await this.status(runId, jobId), safe = safeName(name)
    if (job.status !== 'ready' || job.stopped) throw new ComputeJobError('artifact-not-ready', '计算成果未准备好或已撤销')
    const artifact = job.artifacts.find(value => value.name === safe)
    if (!artifact) throw new ComputeJobError('unknown-artifact', '计算成果不在声明输出中')
    const { artifact: fresh, bytes } = await this.artifact(this.folder(jobId), safe)
    if (fresh.digest !== artifact.digest || fresh.byteLength !== artifact.byteLength) throw new ComputeJobError('artifact-changed', '计算成果已变化，未交付到用户文件')
    return { artifact, bytes }
  }
}
