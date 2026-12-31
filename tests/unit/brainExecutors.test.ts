// @vitest-environment node
import childProcess, { type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { ModelChatMessage, ModelEvent, ModelToolDefinition } from '../../src/shared/workbench/modelProvider'
import type { AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession'
import {
  AcpCliExecutor, assertToolAdmitted, ClaudeCliExecutor, claudeArgs, CodexAppServerClient, CodexAppServerExecutor,
  ControlledModeUnsupportedError, projectNodeTools, RawModelExecutor, SupersededProposalError,
  type BrainTurnEvent, type BrainTurnRequest, type ClaudeTransport,
} from '../../src/main/workbench/execution/executors'

const tools: ModelToolDefinition[] = [
  { name: 'read', description: '读取', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'write', description: '交稿', inputSchema: { type: 'object' } },
]
const projection = projectNodeTools(tools, 'author')
const mcpServer = (names: readonly string[]) => ({ name: 'guoling', command: 'mock-mcp', args: names })
const request = (overrides: Partial<BrainTurnRequest> = {}): BrainTurnRequest => ({
  mode: 'controlled', toolProjection: projection, prompt: '测试', sessionAffinityKey: 'page-1',
  signal: new AbortController().signal, cwd: process.cwd(), ...overrides,
})
const open = () => request({ mode: 'open', toolProjection: projectNodeTools(tools, 'open-agent') })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe('GuolingToolProjection', () => {
  it('preserves the node definitions and guards exactly those tool names', () => {
    expect(projection.apiTools).toBe(tools)
    expect(projection.codexDynamicTools).toEqual(tools)
    expect(projection.codexDynamicTools[0].inputSchema).toBe(tools[0].inputSchema)
    expect(projection.mcpAllowList).toEqual(['read', 'write'])
    expect(projection.admittedNames).toEqual(new Set(['read', 'write']))
    assertToolAdmitted(projection, 'read')
    expect(() => assertToolAdmitted(projection, 'shell')).toThrowError(expect.objectContaining({
      code: 'TOOL_NOT_ADMITTED', profile: 'author', toolName: 'shell',
    }))
  })

  it('canonicalizes key and tool order but notices changed schemas, descriptions and membership', () => {
    const digest = (...defs: ModelToolDefinition[]) => projectNodeTools(defs, 'author').digest
    const [read, write] = tools
    expect(projection.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(digest(write, { ...read, inputSchema: { properties: read.inputSchema.properties, type: 'object' } })).toBe(projection.digest)
    expect(digest(read, { ...write, description: '新版' })).not.toBe(projection.digest)
    expect(digest({ ...read, inputSchema: {} }, write)).not.toBe(projection.digest)
    expect(digest(read)).not.toBe(projection.digest)
  })
})

// Simulate the two independent ID spaces, including server request ID zero.
type Frame = { method?: string; id?: number | string; params?: Record<string, any>; result?: any; error?: any; jsonrpc?: string }
class AppServer extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new Writable({ highWaterMark: 1, write: (chunk, _, done) => {
    const frame: Frame = JSON.parse(String(chunk))
    this.frames.push(frame)
    this.emit('sent')
    this.receive(frame)
    if (this.pause) this.drain = done
    else done()
  } })
  pause = false
  drain?: () => void
  frames: Frame[] = []
  starts = 0
  turns = 0
  reverse = 0
  isolationError?: { code: number; message: string }
  delayStart = false
  spawn = vi.fn(() => this as unknown as ChildProcessWithoutNullStreams)
  kill = vi.fn(() => true)
  send(...frames: Frame[]) {
    this.stdout.write(frames.map(frame => JSON.stringify(frame) + '\r\n').join(''))
  }
  receive({ id, method, params }: Frame) {
    if (method === 'initialize') this.send({ id, result: { capabilities: { mock: true } } })
    if (method === 'thread/start') {
      if (this.isolationError && params?.isolatedDynamicTools) this.send({ id, error: this.isolationError })
      else this.send({ id, result: { thread: { id: 't' + ++this.starts } } })
    }
    if (method === 'turn/start' && !this.delayStart) {
      this.send({ id, result: { turn: { id: 'u' + ++this.turns, status: 'inProgress' } } })
    }
    if (method === 'turn/interrupt') this.send({ id, result: {} })
  }
  async frame(predicate: (frame: Frame) => boolean, index = 0) {
    while (!this.frames.filter(predicate)[index]) await once(this, 'sent')
    return this.frames.filter(predicate)[index]
  }
  async sent(method: string, index = 0) {
    return (await this.frame(frame => frame.method === method, index)).params!
  }
  async ask(method: string, params: Record<string, unknown>) {
    const id = this.reverse++
    this.send({ id, method, params })
    return (await this.frame(frame => frame.id === id && !frame.method)).result
  }
  call(overrides = {}) {
    return this.ask('item/tool/call', { threadId: 't1', turnId: 'u1', callId: 'c1', tool: 'write', arguments: {}, ...overrides })
  }
  complete(threadId = 't1', id = 'u1', status = 'completed') {
    this.send({ method: 'turn/completed', params: { threadId, turn: { id, status } } })
  }
  exit() { this.emit('exit', 2, null) }
}

describe('CodexAppServerClient', () => {
  it('uses NDJSON in both directions, handles split UTF-8, drains stderr and rejects pending work on exit', async () => {
    const server = new AppServer()
    const onExit = vi.fn()
    const env = { CODEX_HOME: 'isolated' }
    const client = new CodexAppServerClient({ spawn: server.spawn, codexPath: 'codex.exe', onExit, env })
    const notice = vi.fn()
    client.onNotification(notice)
    client.onServerRequest((method, params) => ({ method, params }))
    await client.initialize()
    expect(server.spawn).toHaveBeenCalledWith('codex.exe', ['app-server', '--stdio'], expect.objectContaining({ env, windowsHide: true }))
    expect(server.frames.map(f => f.method)).toEqual(['initialize', 'initialized'])
    expect(server.frames[0].params?.capabilities.experimentalApi).toBe(true)
    expect(client.capabilities).toEqual({ mock: true })
    const pieces = Buffer.from('{"method":"update","params":{"text":"汉"}}\n')
    const split = pieces.indexOf(Buffer.from('汉')) + 1
    server.stdout.write(pieces.subarray(0, split))
    server.stdout.write(pieces.subarray(split))
    expect(notice).toHaveBeenCalledWith('update', { text: '汉' })
    expect(await server.ask('item/tool/call', { tool: 'read' })).toEqual({ method: 'item/tool/call', params: { tool: 'read' } })
    expect(server.frames.every(frame => !frame.jsonrpc)).toBe(true)
    server.stderr.write('x'.repeat(100000) + 'tail')
    expect(client.stderrTail).toHaveLength(8192)
    expect(client.stderrTail.endsWith('tail')).toBe(true)
    const pending = Promise.allSettled([client.request('a', {}), client.request('b', {})])
    await server.sent('b')
    server.exit()
    expect((await pending).map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('holds later writes until drain and removes a cancelled request without breaking the connection', async () => {
    const server = new AppServer()
    const client = new CodexAppServerClient({ spawn: server.spawn })
    await client.initialize()
    server.pause = true
    const first = client.notify('first')
    const stop = new AbortController()
    const cancelled = client.request('cancelled', {}, stop.signal)
    const second = client.notify('second')
    await server.sent('first')
    stop.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(server.frames.at(-1)?.method).toBe('first')
    server.pause = false
    server.drain!()
    await Promise.all([first, second])
    expect(server.frames.slice(-2).map(f => f.method)).toEqual(['first', 'second'])
    client.dispose()
    expect(server.kill).toHaveBeenCalledOnce()
  })

  it.runIf(process.platform === 'win32')('falls back to taskkill only for a still-live child with a PID', async () => {
    const spawn = vi.spyOn(childProcess, 'spawn').mockReturnValue(new EventEmitter() as ChildProcessWithoutNullStreams)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const pid of [undefined, 101, 102]) {
        const server = Object.assign(new AppServer(), { pid, exitCode: null, signalCode: null })
        const client = new CodexAppServerClient({ spawn: server.spawn })
        await client.initialize()
        client.dispose()
        expect(server.stdin.writableEnded).toBe(true)
        expect(server.kill).toHaveBeenCalledOnce()
        if (pid === 101) server.exit()
      }
      expect(spawn).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1500)
      expect(spawn).toHaveBeenCalledExactlyOnceWith('taskkill', ['/T', '/F', '/PID', '102'],
        { windowsHide: true, stdio: 'ignore' })
    } finally { vi.useRealTimers(); spawn.mockRestore() }
  })
})

describe('CodexAppServerExecutor', () => {
  it('reuses an isolated thread, streams deltas and usage, checks ownership and maps observations both ways', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const execute = vi.fn(async () => ({ text: '预览', images: [{ imageUrl: 'data:image/png;base64,AQ==' }] }))
    const events: BrainTurnEvent[] = []
    const req = request({ toolExecutor: { execute }, baseInstructions: 'base', developerInstructions: 'dev',
      images: [{ kind: 'url', url: 'data:image/png;base64,Ag==' }, { kind: 'local-path', path: 'local.png' }] })
    const first = executor.runTurn(req, e => events.push(e))
    expect(await server.sent('thread/start')).toEqual({ ephemeral: true, isolatedDynamicTools: true, environments: [],
      baseInstructions: 'base', developerInstructions: 'dev', dynamicTools: tools.map(tool => ({ ...tool, type: 'function' })) })
    expect(await server.sent('turn/start')).toEqual({ threadId: 't1', input: [
      { type: 'text', text: '测试' }, { type: 'image', url: 'data:image/png;base64,Ag==' }, { type: 'localImage', path: 'local.png' },
    ] })
    const scope = { threadId: 't1', turnId: 'u1' }
    server.send({ method: 'item/reasoning/summaryTextDelta', params: { ...scope, delta: '想' } },
      { method: 'item/agentMessage/delta', params: { ...scope, delta: '完成' } },
      { method: 'thread/tokenUsage/updated', params: { ...scope, tokenUsage: { total: { totalTokens: 27 } } } })
    expect(await server.call({ tool: 'read', arguments: { id: 'page' } })).toEqual({ success: true, contentItems: [
      { type: 'inputText', text: '预览' }, { type: 'inputImage', imageUrl: 'data:image/png;base64,AQ==' },
    ] })
    expect(execute).toHaveBeenCalledWith({ ...scope, callId: 'c1', name: 'read', input: { id: 'page' } }, expect.any(AbortSignal))
    for (const invalid of [{}, { callId: '' }, { callId: 'c2', tool: 'shell' }, { threadId: 'wrong' }, { turnId: 'wrong' }]) {
      expect((await server.call(invalid)).success).toBe(false)
    }
    server.send({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'completed',
      items: [{ type: 'agentMessage', phase: 'final_answer', text: '完成' }] } } })
    expect(await first).toMatchObject({ outcome: 'completed', text: '完成', usage: { totalTokens: 27 }, ...scope })
    expect(events.filter(e => e.type === 'text-delta')).toEqual([{ type: 'text-delta', text: '完成' }])
    expect(events.map(e => e.type)).toEqual(['reasoning-delta', 'text-delta', 'usage', 'tool-call', 'tool-result', 'completed'])
    const second = executor.runTurn(req)
    expect((await server.sent('turn/start', 1)).threadId).toBe('t1')
    expect((await server.call({ callId: 'late' })).success).toBe(false)
    expect(execute).toHaveBeenCalledOnce()
    server.complete('t1', 'u2')
    expect(await second).toMatchObject({ outcome: 'completed', threadId: 't1', turnId: 'u2' })
    expect(server.starts).toBe(1)
    executor.dispose()
  })

  it('settles cumulative Codex counters once per turn, including multiple model calls and duplicate frames', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const events: BrainTurnEvent[] = []
    const usage = (inputTokens: number, outputTokens: number, cachedInputTokens: number, reasoningOutputTokens: number,
      cacheWriteInputTokens: number) => ({ inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens,
      cacheWriteInputTokens, totalTokens: inputTokens + outputTokens })
    const report = (turnId: string, total: object, last?: object) => server.send({
      method: 'thread/tokenUsage/updated', params: { threadId: 't1', turnId, tokenUsage: { total, last } },
    })
    const first = executor.runTurn(request(), event => events.push(event))
    await server.sent('turn/start')
    const initial = usage(1114, 105, 100, 40, 12)
    report('u1', initial, initial)
    server.complete()
    const one = await first
    expect(one.usage).toMatchObject({ inputTokens: 1114, outputTokens: 105, totalTokens: 1219 })
    expect(one.discontinuity).toBeFalsy()
    const second = executor.runTurn(request(), event => events.push(event))
    expect((await server.sent('turn/start', 1)).threadId).toBe('t1')
    report('u2', initial, initial)
    const middle = usage(1600, 175, 400, 60, 15)
    report('u2', middle, usage(486, 70, 300, 20, 3))
    report('u2', middle, usage(486, 70, 300, 20, 3))
    report('u2', usage(2372, 236, 512, 90, 17), usage(772, 61, 112, 30, 2))
    server.complete('t1', 'u2')
    const two = await second
    expect(two.discontinuity).toBeFalsy()
    expect(two.usage).toMatchObject({ inputTokens: 1258, outputTokens: 131, totalTokens: 1389,
      cachedInputTokens: 412, reasoningTokens: 50, cacheWriteInputTokens: 5, raw: { inputTokens: 1258 } })
    expect(one.usage!.inputTokens! + two.usage!.inputTokens!).toBe(2372)
    expect(events.flatMap(e => e.type === 'usage' ? [e.usage.inputTokens] : [])).toEqual([1114, 486, 1258])
    executor.dispose()
  })

  it.each([
    ['last differs', { inputTokens: 25, cachedInputTokens: 7 }, { inputTokens: 4, cachedInputTokens: 2 }, 25],
    ['decreasing total', { inputTokens: 19, cachedInputTokens: 5 }, undefined, 20],
    ['cached delta exceeds input', { inputTokens: 21, cachedInputTokens: 7 }, undefined, 20],
    ['unsafe counter', { inputTokens: Number.MAX_SAFE_INTEGER + 1, cachedInputTokens: 5 }, undefined, 20],
    ['invalid type', { inputTokens: '25', cachedInputTokens: 5 }, undefined, 20],
    ['negative counter', { inputTokens: 25, cachedInputTokens: 5, reasoningOutputTokens: -1 }, undefined, 20],
  ] as const)('flags discontinuous usage without billing an invalid delta (%s)', async (_, total, last, expected) => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const events: BrainTurnEvent[] = []
    const turn = executor.runTurn(request(), event => events.push(event))
    await server.sent('turn/start')
    const report = (tokenUsage: object) => server.send({ method: 'thread/tokenUsage/updated',
      params: { threadId: 't1', turnId: 'u1', tokenUsage } })
    report({ total: { inputTokens: 20, cachedInputTokens: 5 } })
    report({ total, last })
    server.complete()
    expect(await turn).toMatchObject({ outcome: 'completed', discontinuity: true,
      usage: { inputTokens: expected, raw: { discontinuity: true } } })
    expect(events).toContainEqual({ type: 'status', status: 'usage-discontinuity' })
    expect(events.flatMap(e => e.type === 'usage' ? [e.usage.inputTokens] : [])).toEqual(expected === 20 ? [20] : [20, 25])
    executor.dispose()
  })

  it('does not carry an invalid closing total into a later turn', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const first = executor.runTurn(request())
    await server.sent('turn/start')
    server.send({ method: 'thread/tokenUsage/updated', params: { threadId: 't1', turnId: 'u1',
      tokenUsage: { total: { inputTokens: 1114 } } } },
    { method: 'thread/tokenUsage/updated', params: { threadId: 't1', turnId: 'u1',
      tokenUsage: { total: { inputTokens: 999 } } } })
    server.complete()
    expect(await first).toMatchObject({ discontinuity: true, usage: { inputTokens: 1114 } })
    const next = executor.runTurn(request())
    expect((await server.sent('turn/start', 1)).threadId).toBe('t2')
    server.send({ method: 'thread/tokenUsage/updated', params: { threadId: 't2', turnId: 'u2',
      tokenUsage: { total: { inputTokens: 23 } } } })
    server.complete('t2', 'u2')
    expect((await next).usage?.inputTokens).toBe(23)
    executor.dispose()
  })

  it('sends only new text, observations and images, rebuilding on edits, compaction and new steering', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const image = (url: string) => ({ type: 'image_url', image_url: { url } })
    const messages: ModelChatMessage[] = [{ role: 'system', content: '固定规则' },
      { role: 'developer', content: [{ type: 'text', text: '作者职责' }] },
      { role: 'user', content: [{ type: 'text', text: '初稿' }, image('old.png')] }]
    const run = async (steeringCount = 0) => {
      const index = server.turns
      const pending = executor.runTurn(request({ messages, steeringCount }))
      const start = await server.sent('turn/start', index)
      server.complete(start.threadId, 'u' + (index + 1))
      expect((await pending).outcome).toBe('completed')
      return start
    }
    expect(await run()).toEqual({ threadId: 't1', input: [
      { type: 'text', text: 'user\n初稿\n附图 1' }, { type: 'image', url: 'old.png' }] })
    expect(await server.sent('thread/start')).toMatchObject({ baseInstructions: '固定规则', developerInstructions: '作者职责' })
    messages.push({ role: 'tool', tool_call_id: 'read-2', content: '新回执' },
      { role: 'user', content: [{ type: 'text', text: '加上图例' }, image('new.png')] })
    expect(await run()).toEqual({ threadId: 't1', input: [
      { type: 'text', text: 'tool\nread-2\n新回执\n\nuser\n加上图例\n附图 1' }, { type: 'image', url: 'new.png' }] })
    messages[2].content = [{ type: 'text', text: '初稿' }, image('edited.png')]
    const edited = await run()
    expect(edited.threadId).toBe('t2')
    expect(edited.input.slice(1)).toEqual([{ type: 'image', url: 'edited.png' }, { type: 'image', url: 'new.png' }])
    messages.splice(2, 3, { role: 'user', content: '压缩后摘要' })
    expect(await run()).toEqual({ threadId: 't3', input: [{ type: 'text', text: 'user\n压缩后摘要' }] })
    messages.push({ role: 'user', content: '改方向' })
    expect(await run(1)).toEqual({ threadId: 't4', input: [{ type: 'text', text: 'user\n压缩后摘要\n\nuser\n改方向' }] })
    messages.push({ role: 'user', content: '继续' })
    expect(await run(1)).toEqual({ threadId: 't4', input: [{ type: 'text', text: 'user\n继续' }] })
    executor.dispose()
  })

  it('fails closed unless interception was explicitly requested and never reuses a fallback implicitly', async () => {
    const server = new AppServer()
    server.isolationError = { code: -32600, message: 'unknown field isolatedDynamicTools' }
    const executor = new CodexAppServerExecutor({ spawn: server.spawn, mcpServer })
    await expect(executor.runTurn(request())).rejects.toBeInstanceOf(ControlledModeUnsupportedError)
    expect(server.starts).toBe(0)
    const turn = executor.runTurn(request({ allowApprovalInterceptionFallback: true }))
    await server.sent('turn/start')
    expect(await server.sent('thread/start', 2)).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'on-request',
      config: { mcp_servers: { guoling: { enabled_tools: projection.mcpAllowList } } } })
    for (const item of ['fileChange', 'commandExecution']) {
      expect(await server.ask(`item/${item}/requestApproval`, { threadId: 't1', turnId: 'u1' })).toEqual({ decision: 'decline' })
    }
    server.complete()
    expect((await turn).outcome).toBe('completed')
    await expect(executor.runTurn(request())).rejects.toBeInstanceOf(ControlledModeUnsupportedError)
    executor.dispose()
  })

  it('does not reinterpret an invalid isolated configuration as missing capability', async () => {
    const server = new AppServer()
    server.isolationError = { code: -32600, message: 'isolated dynamic tools require explicit baseInstructions and developerInstructions' }
    const executor = new CodexAppServerExecutor({ spawn: server.spawn, mcpServer })
    expect(await executor.runTurn(request({ allowApprovalInterceptionFallback: true }))).toMatchObject({
      outcome: 'failed', error: server.isolationError.message,
    })
    expect(server.frames.filter(f => f.method === 'thread/start')).toHaveLength(1)
    executor.dispose()
  })

  it('keeps overlapping proposals separate and interrupts a superseded write before execution', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const prior = executor.runTurn(request())
    await server.sent('turn/start')
    const waiting = deferred()
    const execute = vi.fn(async () => ({ text: 'ok' }))
    const beforeToolEffect = vi.fn(async () => {
      waiting.resolve()
      await prior
      throw new SupersededProposalError()
    })
    const proposal = executor.runTurn(request({ forceFreshThread: true, toolExecutor: {
      execute, beforeToolEffect, isSideEffectTool: name => name === 'write',
    } }))
    expect((await server.sent('turn/start', 1)).threadId).toBe('t2')
    const scope = { threadId: 't2', turnId: 'u2' }
    const response = server.call(scope)
    await waiting.promise
    expect(execute).not.toHaveBeenCalled()
    server.complete()
    expect((await response).success).toBe(false)
    expect(await server.sent('turn/interrupt')).toEqual(scope)
    expect(await proposal).toMatchObject({ outcome: 'superseded', ...scope })
    expect(execute).not.toHaveBeenCalled()
    const next = executor.runTurn(request())
    expect((await server.sent('turn/start', 2)).threadId).toBe('t1')
    server.complete('t1', 'u3')
    await next
    executor.dispose()
  })

  it('lets catalog reads pass and cancels a pending write gate without granting late permission', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const stop = new AbortController()
    const entered = deferred(), prior = deferred()
    const execute = vi.fn(async () => ({ text: 'ok' }))
    const turn = executor.runTurn(request({ signal: stop.signal, toolExecutor: { execute,
      beforeToolEffect: async () => { entered.resolve(); await prior.promise },
    } }))
    await server.sent('turn/start')
    expect((await server.call({ tool: 'read', callId: 'before' })).success).toBe(true)
    expect(execute).toHaveBeenCalledOnce()
    execute.mockClear()
    const response = server.call()
    await entered.promise
    stop.abort()
    expect((await turn).outcome).toBe('aborted')
    expect((await response).success).toBe(false)
    prior.resolve()
    expect(execute).not.toHaveBeenCalled()
    executor.dispose()
  })

  it('interrupts immediately but waits for real in-flight tools and refuses late calls', async () => {
    const server = new AppServer()
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const stop = new AbortController()
    const entered = deferred(), release = deferred()
    const execute = vi.fn(async () => { entered.resolve(); await release.promise; return { text: 'done' } })
    const ended = vi.fn()
    const turn = executor.runTurn(request({ signal: stop.signal, toolExecutor: { execute } })).finally(ended)
    await server.sent('turn/start')
    const response = server.call()
    await entered.promise
    stop.abort()
    expect(await server.sent('turn/interrupt')).toEqual({ threadId: 't1', turnId: 'u1' })
    expect((await server.call({ callId: 'late' })).success).toBe(false)
    expect(ended).not.toHaveBeenCalled()
    release.resolve()
    expect((await turn).outcome).toBe('aborted')
    expect((await response).success).toBe(false)
    expect(execute).toHaveBeenCalledOnce()
    executor.dispose()
  })

  it('binds coalesced frames to the acknowledged turn, including cancellation during start', async () => {
    const server = new AppServer()
    server.delayStart = true
    const executor = new CodexAppServerExecutor({ spawn: server.spawn })
    const execute = vi.fn(async () => ({ text: 'done' }))
    const stop = new AbortController()
    const turn = executor.runTurn(request({ signal: stop.signal, toolExecutor: { execute } }))
    const { id } = await server.frame(f => f.method === 'turn/start')
    stop.abort()
    server.send({ id, result: { turn: { id: 'u1', status: 'inProgress' } } },
      { id: 0, method: 'item/tool/call', params: { threadId: 't1', turnId: 'u1', callId: 'x', tool: 'write', arguments: {} } })
    expect(await server.sent('turn/interrupt')).toEqual({ threadId: 't1', turnId: 'u1' })
    expect((await server.frame(frame => frame.id === 0)).result.success).toBe(false)
    expect((await turn).outcome).toBe('aborted')
    expect(execute).not.toHaveBeenCalled()
    executor.dispose()
  })

  it('separates workspace threads, requires confirmation on Stop and rebuilds after an unconfirmed disconnect', async () => {
    let server = new AppServer()
    const asked = deferred(), approve = deferred()
    const executor = new CodexAppServerExecutor({ spawn: () => server.spawn(), onOpenRequest: async () => {
      asked.resolve()
      await approve.promise
      return { decision: 'accept' }
    } })
    await expect(executor.runTurn(request({ mode: 'open' }))).rejects.toThrow('open-agent')
    const controlled = executor.runTurn(request({ toolProjection: open().toolProjection }))
    await server.sent('turn/start')
    server.complete()
    await controlled
    const stop = new AbortController()
    const done = vi.fn()
    const native = executor.runTurn({ ...open(), signal: stop.signal, approvalPolicy: 'untrusted' }).finally(done)
    expect((await server.sent('turn/start', 1)).threadId).toBe('t2')
    const workspace = await server.sent('thread/start', 1)
    expect(workspace).toMatchObject({ cwd: process.cwd(), approvalPolicy: 'untrusted' })
    expect(workspace).not.toHaveProperty('isolatedDynamicTools')
    expect(server.spawn).toHaveBeenCalledOnce()
    const permission = server.ask('item/fileChange/requestApproval', { threadId: 't2', turnId: 'u2' })
    await asked.promise
    stop.abort()
    await server.sent('turn/interrupt')
    approve.resolve()
    expect(await permission).toEqual({ decision: 'decline' })
    expect(done).not.toHaveBeenCalled()
    server.complete('t2', 'u2', 'interrupted')
    expect((await native).outcome).toBe('aborted')
    const lost = new AbortController()
    const unknown = executor.runTurn({ ...open(), signal: lost.signal })
    await server.sent('turn/start', 2)
    lost.abort()
    await server.sent('turn/interrupt', 1)
    server.exit()
    expect((await unknown).outcome).toBe('failed')
    server = new AppServer()
    const fresh = executor.runTurn(request({ toolProjection: open().toolProjection }))
    await server.sent('turn/start')
    expect(server.starts).toBe(1)
    server.complete()
    expect((await fresh).outcome).toBe('completed')
    executor.dispose()
  })
})

function fakeAcp() {
  const sent: Frame[] = []
  const bus = new EventEmitter()
  let promptId: Frame['id']
  const receive = (frame: Frame) => bus.emit('message', { ...frame, jsonrpc: '2.0' })
  const finish = (stopReason = 'end_turn') => receive({ id: promptId, result: { stopReason } })
  const transport: AcpTransport = {
    send(frame) {
      sent.push(frame)
      const { id, method } = frame
      if (method === 'initialize') receive({ id, result: { protocolVersion: 1 } })
      if (method === 'session/new') receive({ id, result: { sessionId: 'acp-1' } })
      if (method === 'session/prompt') promptId = id
      if (method === 'session/cancel') finish('cancelled')
      bus.emit('sent')
    },
    onMessage(listener) { bus.on('message', listener); return () => bus.off('message', listener) },
    onClose: () => () => {},
    close: vi.fn(async () => {}),
  }
  const wait = async (predicate: (frame: Frame) => boolean, index = 0) => {
    while (!sent.filter(predicate)[index]) await once(bus, 'sent')
    return sent.filter(predicate)[index]
  }
  async function permission(toolCall: Record<string, unknown>, reject = true) {
    const id = 'ask-' + sent.length
    const options = [{ kind: 'allow_once', optionId: 'yes' }]
    if (reject) options.push({ kind: 'reject_once', optionId: 'no' })
    receive({ id, method: 'session/request_permission', params: { sessionId: 'acp-1', options, toolCall } })
    return (await wait(frame => frame.id === id)).result.outcome
  }
  return { sent, receive, finish, transport, wait, permission }
}

describe('AcpCliExecutor', () => {
  it('offers only the trimmed MCP server, denies native tools, reuses the session and cancels the hot prompt', async () => {
    const mock = fakeAcp()
    const executor = new AcpCliExecutor({ createTransport: () => mock.transport, mcpServer })
    const turn = executor.runTurn(request())
    await mock.wait(f => f.method === 'session/prompt')
    const init = mock.sent[0].params!
    for (const caps of [init.clientCapabilities, init.capabilities]) {
      expect(caps).not.toHaveProperty('fs')
      expect(caps).not.toHaveProperty('terminal')
    }
    expect(mock.sent[1].params?.mcpServers).toEqual([{ ...mcpServer(['read', 'write']), env: [] }])
    expect((await mock.permission({ _meta: { toolName: 'mcp__guoling__write' } })).optionId).toBe('yes')
    expect((await mock.permission({ rawInput: { server: 'guoling', tool: 'read', arguments: {} } })).optionId).toBe('yes')
    expect((await mock.permission({ _meta: { serverName: 'guoling', toolName: 'shell' } })).optionId).toBe('no')
    expect((await mock.permission({ title: 'mcp__guoling__write', kind: 'execute' })).optionId).toBe('no')
    expect(await mock.permission({ _meta: { toolName: 'read', serverName: 'foreign' } }, false)).toEqual({ outcome: 'cancelled' })
    mock.receive({ method: 'session/update', params: { sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } })
    mock.finish()
    expect(await turn).toMatchObject({ outcome: 'completed', text: 'ok', threadId: 'acp-1' })
    const stop = new AbortController()
    const second = executor.runTurn(request({ signal: stop.signal }))
    await mock.wait(f => f.method === 'session/prompt', 1)
    stop.abort()
    expect((await second).outcome).toBe('aborted')
    expect(mock.sent.filter(f => f.method === 'session/new')).toHaveLength(1)
    expect(mock.sent.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 'acp-1' } })
    expect(mock.sent.every(frame => frame.jsonrpc === '2.0')).toBe(true)
    await executor.dispose()
  })

  it('passes open workspace permission choices to the host', async () => {
    const mock = fakeAcp()
    const permissionPolicy = vi.fn(() => 'yes')
    const executor = new AcpCliExecutor({ createTransport: () => mock.transport, permissionPolicy })
    const turn = executor.runTurn(open())
    await mock.wait(f => f.method === 'session/prompt')
    expect((await mock.permission({ kind: 'execute' })).optionId).toBe('yes')
    expect(permissionPolicy).toHaveBeenCalledOnce()
    mock.finish()
    expect((await turn).outcome).toBe('completed')
    await executor.dispose()
  })
})

describe('ClaudeCliExecutor (mock transport only)', () => {
  const config = { mcpConfigPath: 'mock.json' }
  const init = { type: 'system', subtype: 'init', session_id: 's' }
  const final = { type: 'result', subtype: 'success', session_id: 's', is_error: false, result: '回答', usage: { input_tokens: 5 } }
  const lines = (...frames: object[]) => frames.map(frame => JSON.stringify(frame))

  it('retains the empty argv entry, resumes the same session, parses events and rejects drift', async () => {
    const transport = vi.fn<ClaudeTransport>(() => lines(init, { type: 'assistant', session_id: 's',
      message: { id: 'a1', content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '回答' }] } }, final))
    const executor = new ClaudeCliExecutor({ ...config, transport })
    const events: BrainTurnEvent[] = []
    expect(await executor.runTurn(request(), e => events.push(e))).toMatchObject({
      outcome: 'completed', threadId: 's', turnId: 'a1', text: '回答', usage: { inputTokens: 5 },
    })
    const argv = ['-p', '--tools', '', '--strict-mcp-config', '--mcp-config', 'mock.json', '--allowedTools',
      'mcp__guoling__read,mcp__guoling__write', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk']
    expect(transport.mock.calls[0][0]).toMatchObject({ argv, stdin: '测试' })
    expect(events.map(event => event.type)).toEqual(['status', 'reasoning-delta', 'text-delta', 'usage', 'completed'])
    transport.mockReturnValueOnce(lines({ ...init, session_id: 'drift' }, { ...final, session_id: 'drift' }))
    expect(await executor.runTurn(request())).toMatchObject({ outcome: 'failed', error: expect.stringContaining('session_id') })
    expect(transport.mock.calls[1][0].argv).toEqual([...argv, '--resume', 's'])
    const native = claudeArgs({ ...config, allowedTools: ['Read'], permissionMode: 'plan' }, open())
    expect(native).not.toContain('--tools')
    expect(native).toContain('Read')
    expect(native).toContain('plan')
  })

  it('fails on absent transport, truncated output, terminal errors, corrupt JSON or a changed final session', async () => {
    await expect(new ClaudeCliExecutor(config).runTurn(request())).rejects.toThrow('transport')
    for (const frames of [lines(init), lines(init, { ...final, is_error: true }), lines(init, { ...final, subtype: 'error_max_turns' }),
      lines(init, { ...final, session_id: 'x' }), [...lines(init), '{'], lines(init, { type: 'error' }, final)]) {
      const executor = new ClaudeCliExecutor({ ...config, transport: () => frames })
      expect((await executor.runTurn(request())).outcome).toBe('failed')
    }
  })
})

describe('RawModelExecutor', () => {
  const id = { requestId: 'r', sequence: 1 }
  const completed: Extract<ModelEvent, { type: 'response.completed' }> = { ...id, type: 'response.completed',
    responseId: 'response', assistant: { role: 'assistant', content: '稿' }, nativeResponse: {}, finishReason: 'stop', toolCalls: [] }
  const call = { id: 'id', name: 'write', argumentsText: '{"text":"稿"}' }

  it('bridges provider deltas and only executes complete admitted calls after the effect gate', async () => {
    const events: BrainTurnEvent[] = []
    const gate = deferred(), entered = deferred()
    const execute = vi.fn(async () => ({ text: 'ok' }))
    const executor = new RawModelExecutor({ async *request(input) {
      expect(input.tools).toBe(tools)
      yield { ...id, type: 'reasoning.delta', text: '想' }
      yield { ...id, type: 'text.delta', text: '稿' }
      yield { ...id, type: 'tool.delta', index: 0, argumentsDelta: '{' }
      yield { ...id, type: 'usage.reported', usage: { totalTokens: 9, raw: {} } }
      yield { ...completed, toolCalls: [call] }
    } })
    const turn = executor.runTurn(request({ toolExecutor: {
      execute, beforeToolEffect: async () => { entered.resolve(); await gate.promise },
    } }), e => events.push(e))
    await entered.promise
    expect(execute).not.toHaveBeenCalled()
    gate.resolve()
    expect(await turn).toMatchObject({ outcome: 'completed', text: '稿', usage: { totalTokens: 9 } })
    expect(execute).toHaveBeenCalledWith({ callId: 'id', name: 'write', input: { text: '稿' }, turnId: 'response' }, expect.any(AbortSignal))
    expect(events.map(e => e.type)).toEqual(['reasoning-delta', 'text-delta', 'usage', 'tool-call', 'tool-result', 'completed'])
  })

  it('preserves cancellation and supersession without executing and does not accept an unadmitted call', async () => {
    const execute = vi.fn(async () => ({ text: 'wrong' }))
    const executor = new RawModelExecutor({ async *request() { yield { ...completed, toolCalls: [call] } } })
    const stop = new AbortController()
    const cancel = request({ signal: stop.signal, toolExecutor: { execute, beforeToolEffect: async () => { stop.abort() } } })
    expect((await executor.runTurn(cancel)).outcome).toBe('aborted')
    const stale = request({ toolExecutor: { execute, beforeToolEffect: async () => { throw new SupersededProposalError() } } })
    expect((await executor.runTurn(stale)).outcome).toBe('superseded')
    expect((await executor.runTurn(request({ toolProjection: projectNodeTools([], 'author'), toolExecutor: { execute } }))).outcome).toBe('failed')
    expect(execute).not.toHaveBeenCalled()
  })

  it('uses the supplied exact suffix only for interrupted text and rejects missing terminal frames', async () => {
    const executor = new RawModelExecutor({
      async *request() {
        yield { ...id, type: 'text.delta', text: '前' }
        yield { ...id, type: 'response.failed', failure: {
          outcome: 'unknown', kind: 'protocol', code: 'incomplete-stream', message: '断流',
        } }
      },
      async *continueText(_, partial) {
        expect(partial.text).toBe('前')
        yield completed
      },
    })
    expect(await executor.runTurn(request())).toMatchObject({ outcome: 'completed', text: '前稿' })
    const truncated = new RawModelExecutor({ async *request() { yield { ...id, type: 'text.delta', text: '前' } } })
    expect((await truncated.runTurn(request())).outcome).toBe('failed')
  })
})
