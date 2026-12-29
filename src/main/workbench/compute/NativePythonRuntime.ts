import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { unzipSync } from 'fflate'
import { pythonEnvironment, runPythonProcess } from './nativePythonProcess'
import { systemProxyRoute } from '../network/systemProxy'

const UV_VERSION = '0.13.6'
const probe = `import sys,json,importlib
missing=[]
for name in sys.argv[1:]:
    try:
        importlib.import_module(name)
    except ImportError:
        missing.append(name)
print(json.dumps({'executable':sys.executable,'version':list(sys.version_info[:2]),'missing':missing}))`
interface PythonInfo { executable: string; version: number[]; missing: string[] }
interface ProjectEnvironment { scope: string; dependencies: readonly string[] }
interface ProcessControl { signal: AbortSignal; onStop?(confirmed: boolean): void }

// Pass only wheel requirements to the installer. Arbitrary flags, paths, URLs and
// editable installs have different effects from acquiring an ordinary dependency.
const requirement = /^[a-z\d][\w.-]*(?:\[[\w.-]+(?:\s*,\s*[\w.-]+)*\])?(?:\s*(?:!=|~=|==|[<>]=?)\s*[\w.*+!-]+(?:\s*,\s*(?:!=|~=|==|[<>]=?)\s*[\w.*+!-]+)*)?$/i

export interface NativePythonRuntimeOptions {
  directory: string
  /** Explicit candidates are also useful for hosts with a selected interpreter. Empty means provision. */
  candidates?: readonly { executable: string; args?: readonly string[] }[]
  download?: (url: string, signal: AbortSignal) => Promise<Response>
}

/** Reuse an available interpreter, but install only into app-owned virtual environments. */
export class NativePythonRuntime {
  private readonly ready = new Map<string, string>()
  private tail: Promise<unknown> = Promise.resolve()
  constructor(private readonly options: NativePythonRuntimeOptions) {}
  ensure(signal: AbortSignal, log: (line: string) => void, project?: ProjectEnvironment, onStop?: ProcessControl['onStop']): Promise<string> {
    let entered = false
    const work = this.tail.catch(() => undefined).then(async () => {
      signal.throwIfAborted()
      entered = true
      const invalid = project?.dependencies.find(item => !requirement.test(item))
      if (invalid !== undefined) throw new Error('请使用 PyPI 包名及可选版本要求，例如 openpyxl==3.1.5。无法安装：' + invalid)
      const key = JSON.stringify([project?.dependencies.length ? project.scope : undefined, project?.dependencies])
      const cached = this.ready.get(key)
      const exists = cached ? await fs.stat(cached).then(s => s.isFile(), () => false) : false
      const executable = exists ? cached! : await this.prepare({ signal, onStop }, log, project)
      this.ready.set(key, executable)
      return executable
    })
    this.tail = work.catch(() => undefined)
    return new Promise<string>((resolve, reject) => {
      // Queued callers can stop immediately; the current preparer must await
      // its download/process cleanup before reporting a confirmed cancellation.
      const abort = () => { if (!entered) reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }
  private async environment(url: string): Promise<NodeJS.ProcessEnv> {
    const proxy = await systemProxyRoute(url)
    const inherited = pythonEnvironment()
    const address = proxy.kind === 'direct' ? undefined : `${proxy.kind === 'http' ? 'http' : 'socks5'}://${proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host}:${proxy.port}`
    return { ...inherited, ...(address && !inherited.HTTPS_PROXY && !inherited.https_proxy ? { HTTPS_PROXY: address, HTTP_PROXY: address } : {}),
      UV_PYTHON_INSTALL_DIR: path.join(this.options.directory, 'interpreters'),
      UV_PYTHON_BIN_DIR: path.join(this.options.directory, 'bin'),
      UV_CACHE_DIR: path.join(this.options.directory, 'cache'), UV_NO_PROGRESS: '1', UV_PYTHON_DOWNLOADS: 'automatic' }
  }
  private async inspect(executable: string, args: readonly string[], control: ProcessControl, libraries: string[]): Promise<PythonInfo | undefined> {
    try {
      const result = await runPythonProcess(executable, [...args, '-E', '-X', 'utf8', '-c', probe, ...libraries], { ...control, timeoutMs: 10_000 })
      if (result.code !== 0) return undefined
      const info = JSON.parse(result.stdout.trim()) as PythonInfo
      return path.isAbsolute(info.executable) && info.version[0] === 3 && info.version[1] >= 10 ? info : undefined
    } catch (error) { control.signal.throwIfAborted(); return undefined }
  }
  private async candidates() {
    if (this.options.candidates) return this.options.candidates
    const result: { executable: string; args?: readonly string[] }[] = []
    for (const root of [process.env.VIRTUAL_ENV, process.env.CONDA_PREFIX])
      if (root) result.push({ executable: path.join(root, process.platform === 'win32' ? 'python.exe' : 'bin/python') })
    result.push({ executable: 'python' }, { executable: 'python3' })
    if (process.platform === 'win32') {
      result.push({ executable: 'py', args: ['-3'] })
      const directory = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python')
      for (const item of await fs.readdir(directory, { withFileTypes: true }).catch(() => []))
        if (item.isDirectory() && /^Python\d+$/.test(item.name)) result.push({ executable: path.join(directory, item.name, 'python.exe') })
    }
    return result
  }
  private async prepare(control: ProcessControl, log: (line: string) => void, project?: ProjectEnvironment): Promise<string> {
    const { signal } = control
    const receipt = path.join(this.options.directory, 'python.json')
    const managed = await fs.readFile(receipt, 'utf8').then(text => (JSON.parse(text) as { executable: string }).executable, () => undefined)
    // A script declaring its own dependencies should not need an unrelated
    // numerical/plotting stack. Plain compute requests retain the default stack.
    const builtins = project ? [] : ['numpy', 'pandas', 'matplotlib']
    let existing: PythonInfo | undefined
    for (const candidate of [...await this.candidates(), ...(managed ? [{ executable: managed }] : [])]) {
      const info = await this.inspect(candidate.executable, candidate.args ?? [], control, builtins)
      if (!info) continue
      if (!info.missing.length) { existing = info; break }
      existing ??= info
    }
    if (!project?.dependencies.length && existing && !existing.missing.length) {
      log(`使用原生 Python：${existing.executable}`)
      return existing.executable
    }

    // Per-scope environments are immutable between jobs. A version change must
    // not mutate another running script's imports, or write through workspace links.
    const key = createHash('sha256').update(JSON.stringify([project?.scope, project?.dependencies, existing?.executable, existing?.version])).digest('hex').slice(0, 24)
    const directory = path.join(this.options.directory, 'envs', key)
    const executable = path.join(directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const ready = path.join(directory, 'dependencies.json')
    if (await fs.stat(ready).then(stat => stat.isFile(), () => false)) {
      const current = await this.inspect(executable, [], control, builtins)
      if (current && !current.missing.length) {
        log(`复用独立 Python 环境：${current.executable}`)
        return current.executable
      }
    }
    const uv = await this.prepareUv(signal, log)
    const run = async (args: string[]) => {
      const options = { ...control, env: await this.environment(args[0] === 'python' ? 'https://github.com' : 'https://pypi.org') }
      const command = [...args, '--no-config']
      let result = await runPythonProcess(uv, command, options)
      // uv may try to refresh expired index data even when every wheel is cached.
      // Keep normal resolution first. Only a transport failure warrants asking
      // the same resolver to satisfy the entire request from its cache.
      if (args[0] === 'pip' && result.code && /error sending request for url/i.test(result.stderr)
        && /tcp connect error|dns error|operation timed out/i.test(result.stderr)) {
        signal.throwIfAborted()
        log('连接 Python 包源失败，正在按原依赖要求尝试本地缓存。')
        const cached = await runPythonProcess(uv, [...command, '--offline'], options)
        if (cached.code !== 0) throw new Error(`Python 环境准备失败：${result.stderr}\n本地缓存安装失败：${cached.stderr || cached.stdout}`)
        result = cached
      }
      if (result.code !== 0) throw new Error(`Python 环境准备失败：${result.stderr || result.stdout}`)
      if (result.stderr) log(result.stderr)
      return result.stdout.trim()
    }
    let interpreter = existing?.executable
    if (!interpreter) {
      log('未发现可用 Python，正在按需下载原生 Python。')
      await run(['python', 'install', '3.13'])
      interpreter = await run(['python', 'find', '--managed-python', '3.13'])
      if (project?.dependencies.length === 0) {
        await fs.writeFile(receipt, JSON.stringify({ executable: interpreter }))
        return interpreter
      }
    }
    log('正在为本次计算准备独立环境，保留已有 Python 和工程依赖。')
    await fs.mkdir(path.dirname(directory), { recursive: true })
    await run(['venv', '--no-project', '--allow-existing', ...(!project ? ['--system-site-packages'] : []), '--python', interpreter, directory])
    // A venv derived from another venv can see its base installation, but
    // need not inherit its packages. Inspect the actual child before installing.
    const libraries = project?.dependencies ?? (await this.inspect(executable, [], control, builtins))?.missing
    if (!libraries) throw new Error('无法启动独立 Python 环境。')
    if (libraries.length) await run(['pip', 'install', '--python', executable, '--only-binary', ':all:', '--link-mode', 'copy', ...libraries])
    const info = await this.inspect(executable, [], control, builtins)
    if (!info || info.missing.length) throw new Error('Python 计算库未准备完整，请检查环境或重试计算。')
    signal.throwIfAborted()
    await fs.writeFile(ready, JSON.stringify(libraries))
    if (!project) await fs.writeFile(receipt, JSON.stringify({ executable }))
    log(`使用独立 Python 环境：${executable}`)
    return executable
  }
  private async prepareUv(signal: AbortSignal, log: (line: string) => void): Promise<string> {
    const executable = path.join(this.options.directory, `uv-${UV_VERSION}`, 'uv.exe')
    if (await fs.stat(executable).then(s => s.isFile(), () => false)) return executable
    // An explicit empty candidate list requests managed provisioning.
    if (this.options.candidates?.length !== 0) {
      for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
        if (!path.isAbsolute(directory)) continue
        const installed = path.join(directory, process.platform === 'win32' ? 'uv.exe' : 'uv')
        if (await fs.stat(installed).then(s => s.isFile(), () => false)) return installed
      }
    }
    if (process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch))
      throw new Error('未发现 uv。自动下载支持 Windows x64/ARM64，其他平台请先安装 uv。')
    const platform = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const base = `https://releases.astral.sh/github/uv/releases/download/${UV_VERSION}/uv-${platform}-pc-windows-msvc.zip`
    const download = this.options.download ?? ((url, signal) => fetch(url, { signal }))
    const read = async (url: string) => {
      const response = await download(url, signal)
      if (!response.ok) throw new Error(`Python 安装工具下载失败：HTTP ${response.status}`)
      return new Uint8Array(await response.arrayBuffer())
    }
    log('正在下载 Python 环境安装工具 uv（仅保存到果铃用户数据目录）。')
    const archive = await read(base), checksum = new TextDecoder().decode(await read(`${base}.sha256`)).trim().split(/\s+/)[0]
    // Downloaded executable identity, not a general correctness gate.
    if (!/^[a-f0-9]{64}$/i.test(checksum) || createHash('sha256').update(archive).digest('hex') !== checksum.toLowerCase())
      throw new Error('Python 安装工具下载不完整，请重试。')
    const contents = unzipSync(archive, { filter: entry => entry.name === 'uv.exe' })['uv.exe']
    if (!contents) throw new Error('Python 安装工具归档缺少 uv.exe')
    signal.throwIfAborted()
    await fs.mkdir(path.dirname(executable), { recursive: true })
    const temporary = `${executable}.${randomUUID()}.tmp`
    try { await fs.writeFile(temporary, contents); signal.throwIfAborted(); await fs.rename(temporary, executable) }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    return executable
  }
}
