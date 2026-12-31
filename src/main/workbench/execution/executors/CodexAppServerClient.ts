import childProcess, { type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { acpAgentDefinitions, findAgentComponent } from '../../external/acp/AcpAgentDiscovery'
import { errorMessage, isObject, type Fields } from './types'

export interface CodexAppServerOptions {
  codexPath?: string
  cwd?: string
  /** A full replacement environment, e.g. an isolated CODEX_HOME. */
  env?: NodeJS.ProcessEnv
  spawn?: (command: string, args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams
  experimentalApi?: boolean
  onExit?: (error: Error) => void
}

type RequestHandler = (method: string, params: Fields) => unknown | Promise<unknown>
type NotificationHandler = (method: string, params: Fields) => void
type Pending = { resolve: (result: Fields) => void; reject: (error: Error) => void }

export class CodexRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message)
    this.name = 'CodexRpcError'
  }
}

async function nativeCodex(options: CodexAppServerOptions) {
  const { cwd = process.cwd(), env = process.env } = options
  if (options.codexPath) {
    if (/\.(cmd|bat)$|(^|[\\/])codex-acp(\.|$)/i.test(options.codexPath)) throw new Error('请指定原生 codex 可执行文件')
    return options.codexPath
  }
  if (options.spawn) return 'codex'
  let npmBinary: string | undefined
  const agent = acpAgentDefinitions.find(agent => agent.id === 'codex')!
  const command = await findAgentComponent(agent, 'native', { cwd, env, accept: async candidate => {
    if (process.platform !== 'win32') return path.basename(candidate) === 'codex'
    if (/^codex\.exe$/i.test(path.basename(candidate))) return true
    // npm puts the actual executable next to its platform package, outside PATH.
    if (!npmBinary && /^codex\.cmd$/i.test(path.basename(candidate))) {
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
      const vendor = path.join(path.dirname(candidate), 'node_modules', '@openai', 'codex', 'node_modules',
        '@openai', 'codex-win32-' + process.arch, 'vendor', arch + '-pc-windows-msvc', 'bin', 'codex.exe')
      if (existsSync(vendor)) npmBinary = vendor
    }
    return false
  } })
  if (!command && !npmBinary) throw new Error('未找到原生 Codex，请通过 codexPath 指定 codex.exe')
  return command ?? npmBinary!
}

/** app-server uses bidirectional JSON lines, without ACP's mandatory jsonrpc field. */
export class CodexAppServerClient {
  private child?: ChildProcessWithoutNullStreams
  private handshake?: Promise<Fields>
  private exited?: Error
  private lifetime = new AbortController()
  private pending = new Map<number, Pending>()
  private nextId = 0
  private writes = Promise.resolve()
  private handler?: RequestHandler
  private listeners = new Set<NotificationHandler>()
  private tail = ''
  capabilities: Fields = {}

  constructor(private readonly options: CodexAppServerOptions = {}) {}

  get stderrTail() { return this.tail }

  initialize(): Promise<Fields> {
    return this.handshake ??= this.start().catch(error => {
      this.close(error instanceof Error ? error : new Error(String(error)))
      throw error
    })
  }

  private async start() {
    const command = await nativeCodex(this.options)
    if (this.exited) throw this.exited
    const child = this.child = (this.options.spawn ?? childProcess.spawn)(command, ['app-server', '--stdio'], {
      cwd: this.options.cwd, env: this.options.env, windowsHide: true,
    })
    child.stderr.setEncoding('utf8').on('data', chunk => { this.tail = (this.tail + chunk).slice(-8192) })
    const fail = (error: Error) => this.close(error)
    child.on('error', fail)
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', fail)
    const exited = (code: number | null, signal: string | null) =>
      this.close(new Error(`Codex app-server 已退出 (${code ?? signal ?? 'unknown'})`), false)
    child.once('exit', exited)
    child.once('close', exited)
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', fail)
    lines.on('line', line => {
      if (!line.trim() || this.exited) return
      try { this.receive(JSON.parse(line)) }
      catch (error) { fail(new Error('Codex app-server 无效帧: ' + errorMessage(error))) }
    })
    const info = await this.request('initialize', {
      clientInfo: { name: 'guoling-workbench', title: 'Guoling', version: '1.0.0' },
      capabilities: { experimentalApi: this.options.experimentalApi ?? true },
    })
    this.capabilities = isObject(info.capabilities) ? info.capabilities : {}
    await this.notify('initialized', {})
    return info
  }

  onServerRequest(handler: RequestHandler) {
    this.handler = handler
    return () => { if (this.handler === handler) this.handler = undefined }
  }

  onNotification(listener: NotificationHandler) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  request(method: string, params: Fields, signal?: AbortSignal): Promise<Fields> {
    if (this.exited) return Promise.reject(this.exited)
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = ++this.nextId
    const abort = () => this.pending.get(id)?.reject(signal!.reason)
    return new Promise<Fields>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      signal?.addEventListener('abort', abort, { once: true })
      this.write({ id, method, params }, signal).catch(reject)
    }).finally(() => {
      this.pending.delete(id)
      signal?.removeEventListener('abort', abort)
    })
  }

  notify(method: string, params: Fields = {}) { return this.write({ method, params }) }

  private write(frame: Fields, signal?: AbortSignal) {
    const sent = this.writes.then(async () => {
      if (this.exited) throw this.exited
      if (signal?.aborted) return
      if (!this.child) throw new Error('Codex app-server 尚未启动')
      const { stdin } = this.child
      if (!stdin.write(JSON.stringify(frame) + '\n')) await once(stdin, 'drain', { signal: this.lifetime.signal })
    })
    this.writes = sent.catch(error => this.close(error))
    return sent
  }

  private receive(frame: unknown) {
    if (!isObject(frame)) throw new Error('需要 JSON 对象')
    const { id, method, error, result } = frame
    if (typeof method === 'string') {
      const params = isObject(frame.params) ? frame.params : {}
      if (id === undefined) {
        for (const listener of this.listeners) listener(method, params)
      } else {
        void this.respond(id, method, params).catch(error => this.close(error))
      }
      return
    }
    if (typeof id !== 'number') throw new Error('缺少响应 ID')
    const pending = this.pending.get(id)
    if (!pending) return
    if (isObject(error)) pending.reject(new CodexRpcError(Number(error.code), String(error.message), error.data))
    else if ('result' in frame) pending.resolve(isObject(result) ? result : {})
    else pending.reject(new Error('Codex 响应缺少 result 或 error'))
  }

  private async respond(id: unknown, method: string, params: Fields) {
    let frame: Fields
    try {
      if (!this.handler) throw new CodexRpcError(-32601, '未处理的请求 ' + method)
      frame = { id, result: (await this.handler(method, params)) ?? {} }
    } catch (error) {
      frame = { id, error: { code: error instanceof CodexRpcError ? error.code : -32603, message: errorMessage(error) } }
    }
    if (!this.exited) await this.write(frame)
  }

  private close(error: Error, kill = true) {
    if (this.exited) return
    this.exited = error
    this.lifetime.abort()
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    this.listeners.clear()
    this.handler = undefined
    if (kill && this.child) {
      const child = this.child
      child.stdin.end()
      child.kill()
      // killed only means that a signal was sent. Never target a PID after its owner exited.
      const pid = child.pid
      if (process.platform === 'win32' && pid && pid > 0 && child.exitCode === null && child.signalCode === null) {
        const fallback = setTimeout(() => {
          if (child.exitCode !== null || child.signalCode !== null) return
          childProcess.spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
            .once('error', () => child.kill())
        }, 1000)
        fallback.unref()
        const cancel = () => clearTimeout(fallback)
        child.once('exit', cancel)
        child.once('close', cancel)
      }
    }
    this.options.onExit?.(error)
  }

  dispose() { this.close(new Error('Codex app-server 已关闭')) }
}
