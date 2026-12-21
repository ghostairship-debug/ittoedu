// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { estimateSerializedTokens, modelContextBudget } from '../../src/core/execution/modelContextBudget'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { OpenAIChatProvider, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const directories: string[] = []
const closeServers: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closeServers.splice(0)) await close()
  for (const directory of directories.splice(0)) {
    if (!path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

const selection: ModelSelection = { model: 'local-fixture', connection: {
  id: 'local', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'local', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' },
} }
const refs = (request: ModelRequest) => JSON.parse(String(request.messages[1].content).split('：')[1]) as {
  documentId: string; target: string; writable: { target: string }[]
}[]
function complete(request: ModelRequest, calls: { id: string; name: string; input: unknown }[] = [], content = calls.length ? '' : '完成。'): Extract<ModelEvent, { type: 'response.completed' }> {
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${request.requestId}`,
    actualModel: 'local-fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
    toolCalls: calls.map(call => ({ id: call.id, name: call.name, argumentsText: JSON.stringify(call.input) })),
    assistant: { role: 'assistant', content, ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
      function: { name: call.name, arguments: JSON.stringify(call.input) } })) } : {}) },
  }
}
async function markdownFixture(name: string, provider: ModelProvider) {
  const directory = await mkdtemp(path.join(tmpdir(), `g20-s05-${name}-`))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const document = await host.internalAPI.create({ kind: 'markdown', source: 'AAA BBB', resources: { assets: {}, components: {} } }, 'draft.md')
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, runs, events })
  const input: ExecutionStart = { conversationId: name, taskId: 'first', instruction: '把 AAA 改成 FIRST', selection,
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 3 }] }] }
  return { host, document, runs, events, engine, input }
}
async function writeEvidence(name: string, value: unknown) {
  const directory = path.join(process.env.AI_SCRATCH ?? process.cwd(), 'output', 'g20', 's05', 't09')
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, name), `${JSON.stringify(value, null, 2)}\n`)
}

it('keeps committed and unresolved facts through compaction, lost tool ACK, network faults, restart, and multiple continuations', async () => {
  let serviceErrorRequests = 0, disconnectedRequests = 0
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* Consume the actual HTTP model request. */ }
    if (serviceErrorRequests === 0) {
      serviceErrorRequests += 1
      response.writeHead(503); response.end('service unavailable') // Explicit upstream failure, never a local generation deadline.
    } else {
      disconnectedRequests += 1
      response.destroy() // Accepted request, then lost the response connection.
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  closeServers.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
  const port = (server.address() as { port: number }).port
  const localSelection: ModelSelection = { ...selection, connection: { ...selection.connection, baseURL: `http://127.0.0.1:${port}/v1` } }
  const serviceErrorProvider = new OpenAIChatProvider({ credentialResolver: async () => 'fixture-key' })
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request, options) {
    requests.push(structuredClone(request))
    const reference = refs(request)[0]!
    switch (requests.length) {
      case 1:
        yield complete(request, [{ id: 'first', name: 'file.patch', input: { target: reference.writable[0]!.target, oldText: 'AAA', newText: 'FIRST' } }], '冗长过程。'.repeat(20_000))
        return
      case 2:
        yield complete(request, [{ id: 'lost-read', name: 'file.read', input: { target: reference.target } }])
        return
      case 3:
        yield complete(request, [], '首段已提交，读取结果尚未确认。')
        return
      case 4:
      case 5:
        yield* serviceErrorProvider.stream(request, options)
        return
      case 6:
        yield complete(request, [{ id: 'fresh-read', name: 'file.read', input: { target: reference.target } }])
        return
      case 7:
        yield complete(request, [{ id: 'remaining', name: 'file.patch', input: { target: reference.writable[0]!.target, oldText: 'BBB', newText: 'SECOND' } }])
        return
      default:
        yield complete(request, [], '剩余工作已完成')
    }
  } }
  const directory = await mkdtemp(path.join(tmpdir(), 'g20-s05-t09-'))
  directories.push(directory)
  const documentDirectory = path.join(directory, 'documents')
  const runDirectory = path.join(directory, 'runs')
  const eventDirectory = path.join(directory, 'events')
  const host = new DocumentHostService(documentDirectory)
  const document = await host.internalAPI.create({ kind: 'markdown', source: 'AAA BBB', resources: { assets: {}, components: {} } }, 'draft.md')
  const runs = new ExecutionRunStore(runDirectory)
  const events = new ExecutionEventStore({ directory: eventDirectory })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, runs, events })
  const input: ExecutionStart = { conversationId: 't09-conversation', taskId: 't09-original',
    instruction: '把 AAA 改为 FIRST，再把 BBB 改为 SECOND', selection: { ...localSelection, contextWindow: 50_000 },
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 3 }] }] }
  const execute = host.tools.execute.bind(host.tools)
  const oldCalls: string[] = []
  vi.spyOn(host.tools, 'execute').mockImplementation(async (runId, callId, call) => {
    oldCalls.push(`${runId}:${callId}:${call.name}`)
    const result = await execute(runId, callId, call)
    if (call.name === 'file.read') {
      expect(result.kind).toBe('read')
      throw new Error('fixture: read ran, but its acknowledgement was lost')
    }
    return result
  })

  const first = await engine.start(input)
  const partial = await engine.wait(first.runId)
  expect(partial.status).toBe('partial')
  expect(partial.compacted?.atRequest).toBe(1)
  expect(partial.compacted?.facts).toContain('"status":"applied"')
  expect(partial.tools.map(tool => tool.result?.kind), JSON.stringify({ failure: partial.failure, requests: partial.requests, toolStates: partial.tools.map(t => [t.call.name, t.state]) })).toEqual(['document-operation', 'error'])
  expect(partial.tools[1]?.result).toMatchObject({ kind: 'error', code: 'tool-outcome-unknown' })
  expect(requests).toHaveLength(3)
  expect((await host.internalAPI.read(document.documentId))).toMatchObject({ revision: 1, undoDepth: 1, model: { source: 'FIRST BBB' } })

  const restoredHost = new DocumentHostService(documentDirectory)
  await restoredHost.internalAPI.restore(document.documentId)
  const resumedCalls: string[] = []
  const restoredExecute = restoredHost.tools.execute.bind(restoredHost.tools)
  vi.spyOn(restoredHost.tools, 'execute').mockImplementation((runId, callId, call) => {
    resumedCalls.push(`${runId}:${callId}:${call.name}`)
    return restoredExecute(runId, callId, call)
  })
  const restoredEvents = new ExecutionEventStore({ directory: eventDirectory })
  const restored = new ExecutionEngine({ registry: restoredHost.registry, gateway: restoredHost.tools, provider,
    runs: new ExecutionRunStore(runDirectory), events: restoredEvents })
  expect(await restored.recover()).toEqual([])
  expect(requests).toHaveLength(3)
  expect(oldCalls).toHaveLength(2)
  expect(resumedCalls).toEqual([])
  const remainingInput: ExecutionStart = { ...input, taskId: 't09-continue',
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 6, to: 9 }] }] }
  const second = await restored.resume(first.runId, remainingInput)
  const serviceFailed = await restored.wait(second.runId)
  expect(serviceFailed).toMatchObject({ status: 'failed', requests: [{ state: 'failed', failure: { outcome: 'unknown', kind: 'server', code: 'http-503' } }] })
  expect(requests).toHaveLength(4) // Neither recover nor upstream failure starts an automatic model retry.
  expect(serviceErrorRequests).toBe(1)
  expect(disconnectedRequests).toBe(0)
  const firstContinuation = requests[3]!.messages.map(message => String(message.content)).join('\n')
  expect(firstContinuation).toContain('"status":"applied"')
  expect(firstContinuation).toContain('"pending"')

  const third = await restored.resume(second.runId, { ...remainingInput, taskId: 't09-after-service-error' })
  const disconnected = await restored.wait(third.runId)
  expect(disconnected).toMatchObject({ status: 'failed', requests: [{ state: 'failed', failure: { outcome: 'unknown', kind: 'transport', code: 'transport' } }] })
  expect(requests).toHaveLength(5)
  expect(disconnectedRequests).toBe(1)
  const secondContinuation = requests[4]!.messages.map(message => String(message.content)).join('\n')
  const fourth = await restored.resume(third.runId, { ...remainingInput, taskId: 't09-after-disconnect' })
  const final = await restored.wait(fourth.runId)
  const finalContinuation = requests[5]!.messages.map(message => String(message.content)).join('\n')
  const snapshot = await restoredHost.internalAPI.read(document.documentId)
  const evidence = {
    scenario: 'S05-T09 local provider fault injection; no paid request',
    firstRun: { status: partial.status, compactedAtRequest: partial.compacted?.atRequest,
      committed: partial.tools[0]?.result, unresolved: partial.tools[1]?.result },
    serviceErrorRun: { status: serviceFailed.status, failure: serviceFailed.requests[0]?.failure },
    disconnectedRun: { status: disconnected.status, failure: disconnected.requests[0]?.failure },
    finalRun: { status: final.status, continuedFrom: final.continuedFrom, toolNames: final.tools.map(tool => tool.call.name) },
    requests: requests.length, serviceErrorHttpRequests: serviceErrorRequests, disconnectedHttpRequests: disconnectedRequests,
    oldToolExecutions: oldCalls, resumedToolExecutions: resumedCalls,
    revision: snapshot.revision, undoDepth: snapshot.undoDepth,
    source: snapshot.model.kind === 'markdown' ? snapshot.model.source : null,
    secondContinuationRetainsOriginalGoal: secondContinuation.includes(input.instruction),
    secondContinuationRetainsCommit: secondContinuation.includes('"status":"applied"'),
    secondContinuationRetainsPendingTool: secondContinuation.includes('"pending"'),
    secondContinuationRetainsUnknownRequest: secondContinuation.includes('"code":"http-503"'),
    finalContinuationRetainsCommit: finalContinuation.includes('"status":"applied"'),
    finalContinuationRetainsPendingTool: finalContinuation.includes('"pending"'),
    finalContinuationRetainsNetworkFailures: finalContinuation.includes('"code":"http-503"') && finalContinuation.includes('"code":"transport"'),
    maxSerializedRequestBytes: Math.max(...requests.map(request => Buffer.byteLength(serializeModelRequest(request), 'utf8'))),
    maxEstimatedRequestTokens: Math.max(...requests.map(request => estimateSerializedTokens(serializeModelRequest(request)))),
    modelInputTokens: modelContextBudget(input.selection).inputTokens,
  }
  const evidenceDirectory = path.join(process.env.AI_SCRATCH ?? process.cwd(), 'output', 'g20', 's05', 't09')
  await mkdir(evidenceDirectory, { recursive: true })
  await writeFile(path.join(evidenceDirectory, 'compaction-recovery-budget.json'), `${JSON.stringify(evidence, null, 2)}\n`)

  expect(final.status).toBe('completed')
  expect(final.tools.map(tool => tool.call.name)).toEqual(['file.read', 'file.patch'])
  expect(snapshot).toMatchObject({ revision: 2, undoDepth: 2, model: { source: 'FIRST SECOND' } })
  expect(evidence.secondContinuationRetainsOriginalGoal).toBe(true)
  expect(evidence.secondContinuationRetainsCommit).toBe(true)
  expect(evidence.secondContinuationRetainsPendingTool).toBe(true)
  expect(evidence.secondContinuationRetainsUnknownRequest).toBe(true)
  expect(evidence.finalContinuationRetainsCommit).toBe(true)
  expect(evidence.finalContinuationRetainsPendingTool).toBe(true)
  expect(evidence.finalContinuationRetainsNetworkFailures).toBe(true)
  expect(evidence.maxEstimatedRequestTokens).toBeLessThanOrEqual(evidence.modelInputTokens)
  expect(oldCalls).toHaveLength(2)
  expect(resumedCalls).toHaveLength(2)
  expect(resumedCalls.every(call => !call.startsWith(`${first.runId}:`))).toBe(true)
  await events.readTiming('t09-conversation', 't09-original')
  await restoredEvents.readTiming('t09-conversation', 't09-continue')
  await restoredEvents.readTiming('t09-conversation', 't09-after-service-error')
  await restoredEvents.readTiming('t09-conversation', 't09-after-disconnect')
})

it('does not release an unresolved side effect after a no-op continuation and another resume', async () => {
  let phase: 'initial' | 'noop' | 'replay' = 'initial', replayTurn = 0
  const provider: ModelProvider = { async *stream(request) {
    const turn = phase === 'replay' ? ++replayTurn : 0
    const reference = refs(request)[0]!
    if (phase === 'initial') {
      yield { requestId: request.requestId, sequence: 1, type: 'response.failed',
        failure: { outcome: 'unknown', kind: 'transport', code: 'fixture-response-lost', message: '结果未知' } }
    } else if (phase === 'replay' && turn === 1) {
      yield complete(request, [{ id: 'observe', name: 'file.read', input: { target: reference.target } }])
    } else if (phase === 'replay' && turn === 2) {
      yield complete(request, [{ id: 'duplicate-attempt', name: 'file.patch',
        input: { target: reference.writable[0]!.target, oldText: 'AAA', newText: 'DUPLICATE' } }])
    } else yield complete(request)
  } }
  const directory = await mkdtemp(path.join(tmpdir(), 'g20-s05-t09-side-effect-'))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const document = await host.internalAPI.create({ kind: 'markdown', source: 'AAA BBB', resources: { assets: {}, components: {} } }, 'draft.md')
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, runs,
    events })
  const input: ExecutionStart = { conversationId: 't09-side-effect', taskId: 'first', instruction: '把 AAA 改成 FIRST', selection,
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 3 }] }] }
  const first = await engine.start(input)
  expect((await engine.wait(first.runId)).status).toBe('failed')
  // A crash after the invocation checkpoint can leave a side-effecting call without an ACK.
  const crashed = (await runs.read(first.runId))!
  crashed.tools.push({ callId: 'unconfirmed-call', providerCallId: 'provider-unconfirmed', requestId: crashed.requests[0]!.requestId,
    call: { name: 'file.patch', input: { target: 'old-run-handle', oldText: 'AAA', newText: 'DUPLICATE' } }, state: 'executing',
    effectTargets: [{ documentId: document.documentId, target: { kind: 'markdown-range', from: 0, to: 3 } }] })
  await runs.save(crashed)
  const execute = vi.spyOn(host.tools, 'execute')
  phase = 'noop'
  const second = await engine.resume(first.runId, { ...input, taskId: 'no-op-continuation' })
  expect((await engine.wait(second.runId)).status).toBe('partial')
  phase = 'replay'
  const third = await engine.resume(second.runId, { ...input, taskId: 'second-continuation' })
  const final = await engine.wait(third.runId)
  expect(final.status).toBe('partial')
  expect(final.tools.map(tool => tool.call.name)).toEqual(['file.read', 'file.patch'])
  expect(final.tools[1]?.result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
  expect(execute).toHaveBeenCalledTimes(1) // The fresh read only; neither old nor new write executes.
  const snapshot = await host.internalAPI.read(document.documentId)
  expect(snapshot).toMatchObject({ revision: 0, undoDepth: 0, model: { source: 'AAA BBB' } })
  const evidenceDirectory = path.join(process.env.AI_SCRATCH ?? process.cwd(), 'output', 'g20', 's05', 't09')
  await mkdir(evidenceDirectory, { recursive: true })
  await writeFile(path.join(evidenceDirectory, 'unresolved-side-effect.json'), `${JSON.stringify({
    scenario: 'S05-T09 crash-window side effect preserved across two continuations; no paid request',
    firstRunId: first.runId, secondRunId: second.runId, finalStatus: final.status,
    finalToolNames: final.tools.map(tool => tool.call.name), rejectedWrite: final.tools[1]?.result,
    gatewayExecutions: execute.mock.calls.length, revision: snapshot.revision, undoDepth: snapshot.undoDepth,
  }, null, 2)}\n`)
  await events.readTiming('t09-side-effect', 'first')
  await events.readTiming('t09-side-effect', 'no-op-continuation')
  await events.readTiming('t09-side-effect', 'second-continuation')
})

it('lets a pending, never-invoked write proceed after the earlier read ACK was lost', async () => {
  let requestCount = 0
  const observed: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    observed.push(structuredClone(request))
    const reference = refs(request)[0]!
    if (++requestCount === 1) yield complete(request, [
      { id: 'lost-read', name: 'file.read', input: { target: reference.target } },
    ])
    else if (requestCount === 2) yield complete(request, [], '执行回执不完整，已停止本轮操作。')
    else if (requestCount === 3) yield complete(request, [{ id: 'fresh-read', name: 'file.read', input: { target: reference.target } }])
    else if (requestCount === 4) yield complete(request, [{ id: 'remaining-write', name: 'file.patch',
      input: { target: reference.writable[0]!.target, oldText: 'AAA', newText: 'FIRST' } }])
    else yield complete(request, [], '完成')
  } }
  const h = await markdownFixture('pending-not-invoked', provider)
  const calls: { runId: string; name: string }[] = []
  const execute = h.host.tools.execute.bind(h.host.tools)
  let loseReadAck = true
  vi.spyOn(h.host.tools, 'execute').mockImplementation(async (runId, callId, call) => {
    calls.push({ runId, name: call.name })
    const result = await execute(runId, callId, call)
    if (call.name === 'file.read' && loseReadAck) { loseReadAck = false; throw new Error('fixture: read ACK lost') }
    return result
  })
  const first = await h.engine.start(h.input)
  const failed = await h.engine.wait(first.runId)
  expect(failed.tools).toMatchObject([{ result: { kind: 'error', code: 'tool-outcome-unknown' } }])
  // Persist the crash boundary before dispatch of the known second call.
  const pending = { name: 'file.patch', input: { target: refs(observed[0]!)[0]!.writable[0]!.target, oldText: 'AAA', newText: 'FIRST' } }
  failed.tools.push({ callId: 'pending-write', providerCallId: 'pending-write', requestId: failed.requests[0]!.requestId,
    call: pending, state: 'pending' })
  failed.status = 'interrupted'
  await h.runs.save(failed)
  expect(failed.tools.map(tool => [tool.call.name, tool.state]), JSON.stringify({ failure: failed.failure, requests: failed.requests })).toEqual([['file.read', 'returned'], ['file.patch', 'pending']])
  expect(calls.map(call => call.name)).toEqual(['file.read'])
  const second = await h.engine.resume(first.runId, { ...h.input, taskId: 'resume' })
  const final = await h.engine.wait(second.runId)
  const snapshot = await h.host.internalAPI.read(h.document.documentId)
  expect(final.status).toBe('completed')
  expect(final.tools[1]?.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(calls.map(call => call.name)).toEqual(['file.read', 'file.read', 'file.patch'])
  expect(calls.filter(call => call.runId === first.runId)).toHaveLength(1)
  expect(observed[2]!.messages.map(message => String(message.content)).join('\n')).toContain('"kind":"not-invoked"')
  expect(snapshot).toMatchObject({ revision: 1, undoDepth: 1, model: { source: 'FIRST BBB' } })
  await writeEvidence('pending-not-invoked.json', { firstStatus: failed.status, firstToolStates: failed.tools.map(tool => tool.state),
    finalStatus: final.status, finalWrite: final.tools[1]?.result, invocations: calls, revision: snapshot.revision, undoDepth: snapshot.undoDepth })
  await h.events.readTiming(h.input.conversationId, 'first')
  await h.events.readTiming(h.input.conversationId, 'resume')
})

function updateRange(name: 'file.write' | 'file.patch', target: string, content: string, variant = 'direct') {
  if (name === 'file.write') return { name, input: { target, mode: 'replace', content } }
  const patch = { oldText: 'AAA', newText: content }
  return { name, input: variant === 'edits' ? { target, edits: [patch] } : { target, ...patch } }
}
it.each([
  ['file.patch', 'file.write', 'direct'],
  ['file.write', 'file.patch', 'direct'],
  ['file.patch', 'file.write', 'edits'],
  ['file.write', 'file.patch', 'edits'],
] as const)(
  'blocks an unknown %s side effect replayed through %s after a fresh read (%s)', async (oldName, newName, variant) => {
    let requestCount = 0
    const provider: ModelProvider = { async *stream(request) {
      const reference = refs(request)[0]!
      if (++requestCount === 1) yield { requestId: request.requestId, sequence: 1, type: 'response.failed',
        failure: { outcome: 'unknown', kind: 'transport', code: 'fixture-response-lost', message: '结果未知' } }
      else if (requestCount === 2) yield complete(request, [{ id: 'fresh-read', name: 'file.read', input: { target: reference.target } }])
      else if (requestCount === 3) {
        yield complete(request, [{ id: 'replay-attempt', ...updateRange(newName, reference.writable[0]!.target, 'DUPLICATE', variant) }])
      } else yield complete(request, [], '已保留未确认的写入。')
    } }
    const h = await markdownFixture(`${oldName}-to-${newName}`, provider)
    const first = await h.engine.start(h.input)
    expect((await h.engine.wait(first.runId)).status).toBe('failed')
    const crashed = (await h.runs.read(first.runId))!
    crashed.tools.push({ callId: 'unconfirmed-call', providerCallId: 'provider-unconfirmed', requestId: crashed.requests[0]!.requestId,
      call: updateRange(oldName, 'old-run-handle', 'DUPLICATE', variant), state: 'executing',
      effectTargets: [{ documentId: h.document.documentId, target: { kind: 'markdown-range', from: 0, to: 3 } }] })
    await h.runs.save(crashed)
    const execute = vi.spyOn(h.host.tools, 'execute')
    const second = await h.engine.resume(first.runId, { ...h.input, taskId: 'resume' })
    const final = await h.engine.wait(second.runId)
    const snapshot = await h.host.internalAPI.read(h.document.documentId)
    expect(final.status).toBe('partial')
    expect(final.tools.map(tool => tool.call.name)).toEqual(['file.read', newName])
    expect(final.tools[1]?.result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(snapshot).toMatchObject({ revision: 0, undoDepth: 0, model: { source: 'AAA BBB' } })
    if (variant === 'direct') await writeEvidence(`${oldName}-to-${newName}.json`, { oldName, newName, status: final.status,
      rejectedWrite: final.tools[1]?.result, gatewayExecutions: execute.mock.calls.length,
      revision: snapshot.revision, undoDepth: snapshot.undoDepth })
    await h.events.readTiming(h.input.conversationId, 'first')
    await h.events.readTiming(h.input.conversationId, 'resume')
  },
)

it.each([['file.patch', 'file.write'], ['file.write', 'file.patch']] as const)(
  'blocks %s to %s when execution returned a real tool-outcome-unknown record', async (oldName, newName) => {
    let requestCount = 0
    const provider: ModelProvider = { async *stream(request) {
      const reference = refs(request)[0]!
      const target = reference.writable[0]!.target
      if (++requestCount === 1) yield complete(request, [{ id: 'lost-write', ...updateRange(oldName, target, 'FIRST') }])
      else if (requestCount === 2) yield complete(request, [], '执行回执不完整，已停止本轮操作。')
      else if (requestCount === 3) yield complete(request, [{ id: 'fresh-read', name: 'file.read', input: { target: reference.target } }])
      else if (requestCount === 4) yield complete(request, [{ id: 'replay-attempt', ...updateRange(newName, target, 'FIRST') }])
      else yield complete(request)
    } }
    const h = await markdownFixture(`returned-${oldName}-to-${newName}`, provider)
    const calls: string[] = []
    const execute = h.host.tools.execute.bind(h.host.tools)
    let loseWriteAck = true
    vi.spyOn(h.host.tools, 'execute').mockImplementation((runId, callId, call) => {
      calls.push(call.name)
      if (call.name === oldName && loseWriteAck) {
        loseWriteAck = false
        throw new Error('fixture: invocation began but no response was received')
      }
      return execute(runId, callId, call)
    })
    const first = await h.engine.start(h.input)
    const failed = await h.engine.wait(first.runId)
    expect(failed).toMatchObject({ status: 'partial', tools: [{ state: 'returned', result: { kind: 'error', code: 'tool-outcome-unknown' } }] })
    const second = await h.engine.resume(first.runId, { ...h.input, taskId: 'resume' })
    const final = await h.engine.wait(second.runId)
    const snapshot = await h.host.internalAPI.read(h.document.documentId)
    expect(final.status).toBe('partial')
    expect(final.tools[1]?.result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
    expect(calls).toEqual([oldName, 'file.read'])
    expect(snapshot).toMatchObject({ revision: 0, undoDepth: 0, model: { source: 'AAA BBB' } })
    await writeEvidence(`returned-${oldName}-to-${newName}.json`, { oldName, newName,
      firstResult: failed.tools[0]?.result, finalResult: final.tools[1]?.result,
      gatewayExecutions: calls, revision: snapshot.revision, undoDepth: snapshot.undoDepth })
    await h.events.readTiming(h.input.conversationId, 'first')
    await h.events.readTiming(h.input.conversationId, 'resume')
  },
)


it('does not inherit unresolved delivery merely because a new independent run shares conversation memory', async () => {
  const provider: ModelProvider = { async *stream(request) { yield complete(request, [], '独立回答') } }
  const f = await markdownFixture('independent-completion', provider)
  const first = await f.engine.start(f.input)
  await f.engine.wait(first.runId)
  const old = (await f.runs.read(first.runId))!
  old.status = 'partial'
  old.tools.push({ callId: 'uncertain', providerCallId: 'uncertain', requestId: old.requests[0]!.requestId,
    call: { name: 'file.save', input: { target: 'old-handle' } }, state: 'executing' })
  await f.runs.save(old)
  const independent = await f.engine.start({ ...f.input, taskId: 'new-question', instruction: '一个独立问题', documents: [] },
    { runId: first.runId, facts: 'Only conversation context' })
  const ended = await f.engine.wait(independent.runId)
  expect(ended.status).toBe('completed')
  expect(ended.taskContinuedFrom).toBeUndefined()
  expect(ended.tools).toHaveLength(0)
  const resumed = await f.engine.resume(first.runId, { ...f.input, taskId: 'resume-original' })
  expect((await f.engine.wait(resumed.runId)).status).toBe('partial')
})
