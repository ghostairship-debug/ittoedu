import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { vi } from 'vitest'

// Simulate the two independent ID spaces, including server request ID zero.
type Frame = { method?: string; id?: number | string; params?: Record<string, any>; result?: any; error?: any; jsonrpc?: string }
export class AppServer extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new Writable({ highWaterMark: 1, write: (chunk, _, done) => {
    const frame: Frame = JSON.parse(String(chunk))
    this.frames.push(frame)
    this.emit('sent')
    this.receive(frame)
    done()
  } })
  frames: Frame[] = []
  starts = 0
  turns = 0
  reverse = 0
  spawn = vi.fn(() => this as unknown as ChildProcessWithoutNullStreams)
  kill = vi.fn(() => true)
  send(...frames: Frame[]) {
    this.stdout.write(frames.map(frame => JSON.stringify(frame) + '\r\n').join(''))
  }
  receive({ id, method, params }: Frame) {
    if (method === 'initialize') this.send({ id, result: { capabilities: { mock: true } } })
    if (method === 'thread/start') {
      this.send({ id, result: { thread: { id: 't' + ++this.starts } } })
    }
    if (method === 'turn/start') {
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
  async turn(index = 0) {
    const start = await this.sent('turn/start', index)
    const threadId = start.threadId, turnId = 'u' + (index + 1)
    const call = (tool: string, args: object) => this.ask('item/tool/call', {
      threadId, turnId, callId: 'c' + this.reverse, tool, arguments: args,
    })
    const finish = (text: string) => {
      this.send({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: text } })
      this.send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
    }
    const usage = (inputTokens: number, outputTokens: number) => this.send({ method: 'thread/tokenUsage/updated',
      params: { threadId, turnId, tokenUsage: { total: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } } } })
    return { call, finish, usage, threadId, turnId, input: start.input }
  }
}
