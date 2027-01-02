import { Worker } from 'node:worker_threads'
import type { ComputeBackend, ComputeBackendRequest, ComputeProcess, ComputeProcessResult } from './ComputeBackend'

// A worker receives only structured-cloned input files. No host paths, handles,
// module loader or filesystem RPC cross the boundary. The owner writes outputs.
const bootstrap = String.raw`
'use strict';
(() => {
const { parentPort, workerData } = require('node:worker_threads')
const { registerHooks } = require('node:module')
const send = parentPort.postMessage.bind(parentPort)
const { code, inputs, argv } = workerData
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor
const allowed = new Set(('globalThis Infinity NaN undefined Object Array String Number BigInt Boolean Symbol ' +
  'Date RegExp Math JSON Map Set WeakMap WeakSet Promise Reflect Proxy Intl Iterator ' +
  'Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError ' +
  'ArrayBuffer DataView Uint8Array Int8Array Uint8ClampedArray Int16Array Uint16Array ' +
  'Int32Array Uint32Array Float16Array Float32Array Float64Array BigInt64Array BigUint64Array ' +
  'parseInt parseFloat isNaN isFinite encodeURI decodeURI encodeURIComponent decodeURIComponent ' +
  'TextEncoder TextDecoder WebAssembly').split(' '))
const input = new Map(inputs.map(f => [f.name, f.bytes]))
const output = new Map()
const encoder = new TextEncoder()
function filename(name) {
  if (typeof name !== 'string' || /[:\\\0]/.test(name) || name.split('/').some(p => !p || p === '.' || /[. ]$/.test(p)))
    throw Error('只允许作业内的相对文件名')
  return name
}
function readInput(name) {
  const bytes = input.get(filename(name))
  if (!bytes) throw Error('没有该输入文件')
  return bytes.slice()
}
function writeOutput(name, value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) :
    ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value)
  output.set(filename(name), bytes.slice())
}
let stdout = '', truncated = false
const log = (...args) => {
  const next = stdout + args.join(' ') + '\n'
  truncated ||= next.length > 65536
  stdout = next.slice(0, 65536)
}
async function run() {
  // Dynamic import uses the module loader even inside an AsyncFunction.
  registerHooks({ resolve() { throw Error('禁止加载模块') } })
  for (const fn of [function(){}, async function(){}, function*(){}, async function*(){}])
    Object.defineProperty(Object.getPrototypeOf(fn), 'constructor', { value: undefined, configurable: false, writable: false })
  Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, configurable: false, writable: false })
  for (const key of Reflect.ownKeys(globalThis))
    if (!allowed.has(key) && !Reflect.deleteProperty(globalThis, key)) throw Error('无法隔离运行环境 ' + String(key))
  const script = new AsyncFunction('readInput','writeOutput','argv','console','require','process','module','exports',
    'fetch','XMLHttpRequest','WebSocket','Buffer','"use strict";\n' + code)
  await script(readInput, writeOutput, argv, Object.freeze({ log }))
  send({ stdout, truncated, outputs: Array.from(output, ([name, bytes]) => ({ name, bytes })) })
}
run().catch(error => send({ stderr: String(error), stdout, truncated }))
})()
`

export class JsWasmWorkerComputeBackend implements ComputeBackend {
  readonly kind = 'js-wasm' as const
  private readonly active = new Map<string, ComputeProcess>()
  constructor(private readonly options: { timeoutMs?: number } = {}) {}
  async availability() { return { available: true } }
  async start(request: ComputeBackendRequest): Promise<ComputeProcess> {
    const { executionId, code, argv, inputs = [] } = request
    if (typeof code !== 'string' || this.active.has(executionId)) throw new Error('缺少 JS 源码或作业已在运行')
    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs ?? 30_000
    const worker = new Worker(bootstrap, { eval: true, env: {}, execArgv: [],
      workerData: { code, argv, inputs: inputs.map(({ name, bytes }) => ({ name, bytes: Uint8Array.from(bytes) })) },
      resourceLimits: { maxOldGenerationSizeMb: 256 } })
    const { promise: done, resolve } = Promise.withResolvers<ComputeProcessResult>()
    let ended = false
    const finish = async (result: Partial<ComputeProcessResult>) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      await worker.terminate()
      this.active.delete(executionId)
      resolve({ exitCode: 1, stdout: '', stderr: '', truncated: false, cancelled: false, ...result })
    }
    const timer = setTimeout(() => void finish({ timedOut: true, exitCode: 124, stderr: 'JavaScript 执行超时（' + timeoutMs + 'ms）' }), timeoutMs)
    worker.once('message', ({ outputs, stdout, stderr, truncated }) => void finish({ exitCode: outputs ? 0 : 1, outputs, stdout, truncated, stderr: stderr ?? '' }))
    worker.once('error', error => void finish({ stderr: String(error) }))
    worker.once('exit', code => void finish({ stderr: '计算线程意外退出 ' + code }))
    const job = { done, cancel: async () => { await finish({ cancelled: true, exitCode: null, stderr: '计算已取消' }); await done; return true } }
    this.active.set(executionId, job)
    return job
  }
  async inspectExecution(id: string): Promise<'running' | 'unknown'> { return this.active.has(id) ? 'running' : 'unknown' }
  async stopExecution(id: string) { return await this.active.get(id)?.cancel() ?? false }
}
