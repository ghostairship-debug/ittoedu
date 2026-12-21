// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { compactObservationWindow, ExecutionModelImageProjection, latestObservationCapture } from '../../../src/main/workbench/execution/ExecutionModelImageProjection'
import { extendResponsesTurn, rememberResponsesTurn, type ResponsesTurn } from '../../../src/main/workbench/execution/ResponsesTurn'
import { serializeOpenAIResponsesRequest } from '../../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ExecutionRunRecord } from '../../../src/shared/workbench/execution'
import type { ModelChatMessage, ModelSelection } from '../../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'gpt-6-luna', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
} }

async function round(runId: string, colors: string[], prior?: ResponsesTurn) {
  const history = Array.from(prior?.history ?? [], ([message, id]) => ({ message, provenance: { kind: 'history' as const, id } }))
  const instruction = '查看页面 ' + runId
  const user: ModelChatMessage = { role: 'user', content: instruction }
  const originals: ModelChatMessage[] = [{ role: 'system', content: 'guidance' }, { role: 'system', content: 'document' },
    ...history.map(item => item.message), user]
  const projection = new ExecutionModelImageProjection()
  for (const background of colors) {
    const png = await sharp({ create: { width: 96, height: 72, channels: 3, background } }).png({ compressionLevel: 0 }).toBuffer()
    const message: ModelChatMessage = { role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64'), detail: 'auto' } },
    ] }
    projection.markOverview(message, { width: 96, height: 72 })
    originals.push(message)
  }
  const projected = await projection.project(originals, { runId, originals })
  const context = prior ? extendResponsesTurn(prior, projected, [])! : { messages: projected }
  const wire = serializeOpenAIResponsesRequest({ selection, messages: context.messages })
  const assistant: ModelChatMessage = { role: 'assistant', content: '已查看', nativeResponses: {
    protocol: 'openai-responses', responseId: runId,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已查看' }] }],
  } }
  const record: ExecutionRunRecord = {
    schemaVersion: 1, runId, version: 1, status: 'completed', createdAt: 0, updatedAt: 1,
    input: { conversationId: 'scope', taskId: runId, selection, instruction, documents: [],
      inputContext: { id: runId, capturedAt: 0, instruction, context: history, attachments: [] } },
    messages: [...originals, assistant],
    initialUserMessageIndex: originals.indexOf(user), initialMessageCount: originals.indexOf(user) + 1,
    initialPayload: { userMessageIndex: context.messages.indexOf(user),
      delivery: { status: 'sent', requestId: runId, acceptedAt: 1 } } as ExecutionRunRecord['initialPayload'],
    requests: [{ requestId: runId, state: 'completed', assistantMessageIndex: originals.length }], tools: [],
  }
  const turn = rememberResponsesTurn('scope', record, context, [], assistant, prior)!
  return { wire, turn }
}

function expectPrefix(sent: string, next: string) {
  // Compare the actual wire bytes through the last input item, before the closing bracket.
  const input = JSON.stringify(JSON.parse(sent).input)
  const start = sent.indexOf(input)
  expect(start).toBeGreaterThan(0)
  const prefix = Buffer.from(sent.slice(0, start + input.length - 1))
  expect(Buffer.from(next).subarray(0, prefix.length)).toEqual(prefix)
}

it('preserves both sent overviews byte for byte across turns', async () => {
  const first = await round('first', ['red', 'blue'])
  const second = await round('second', [], first.turn)
  expect(first.wire.match(/"type":"input_image"/g)).toHaveLength(2)
  expectPrefix(first.wire, second.wire)
  expect(second.wire).not.toContain('已消费的历史画面')
  first.turn.messages.forEach((message, index) => expect(second.turn.messages[index]).toBe(message))
})

it('references a duplicate only in the new suffix and preserves its own history address', async () => {
  const first = await round('first', ['red', 'blue'])
  const second = await round('second', ['blue'], first.turn)
  expectPrefix(first.wire, second.wire)
  expect(second.wire.match(/"type":"input_image"/g)).toHaveLength(2)
  expect(second.turn.messages.at(-2)!.content).toEqual([{ type: 'text', text:
    '原图同已送捕获 {"sourceId":"run:first:4","imageIndex":0}。原图按来源回读 {"source":"history","sourceId":"run:second:5","imageIndexes":[0]}' }])
  expect(second.turn.latest).toBe(first.turn.latest)
})

it('advances the fingerprint for a different overview without changing earlier requests', async () => {
  const first = await round('first', ['red', 'blue'])
  const second = await round('second', ['green'], first.turn)
  expectPrefix(first.wire, second.wire)
  expect(second.wire.match(/"type":"input_image"/g)).toHaveLength(3)
  expect(second.turn.latest?.position.sourceId).toBe('run:second:5')
  expect(second.turn.latest?.key).not.toBe(first.turn.latest?.key)
  const third = await round('third', ['green'], second.turn)
  expectPrefix(second.wire, third.wire)
  expect(third.wire.match(/"type":"input_image"/g)).toHaveLength(3)
})

it('compacts older overviews only on demand, keeping the latest image and the original read addresses', async () => {
  const { turn } = await round('first', ['red', 'blue', 'green'])
  const before = JSON.stringify(turn.messages)
  const compact = compactObservationWindow(turn.messages)
  expect(JSON.stringify(turn.messages)).toBe(before)
  expect(compact.latest).toBe(turn.latest)
  expect(latestObservationCapture(compact.messages)).toBe(turn.latest)
  expect(compact.messages[5]).toBe(turn.messages[5])
  expect(JSON.stringify(compact.messages).match(/"type":"image_url"/g)).toHaveLength(1)
  for (const i of [3, 4]) expect(compact.messages[i]!.content).toEqual([{ type: 'text', text:
    '已消费的历史画面。原图按来源回读 ' + JSON.stringify({ source: 'history', sourceId: 'run:first:' + i, imageIndexes: [0] }) }])
})

it('rebuilds a smaller stable prefix after budget-triggered compaction without losing reread addresses', async () => {
  const first = await round('budget-1', ['red', 'blue', 'green'])
  const uncompacted = extendResponsesTurn(first.turn, first.turn.messages.slice(0, 3), [])!
  const compacted = compactObservationWindow(first.turn.messages)
  expect(compacted.messages.some((message, index) => message !== first.turn.messages[index])).toBe(true)
  const compactedTurn = { ...first.turn, messages: compacted.messages, latest: compacted.latest }
  const rebuilt = extendResponsesTurn(compactedTurn, first.turn.messages.slice(0, 3), [])!
  const beforeBytes = Buffer.byteLength(serializeOpenAIResponsesRequest({ selection, messages: uncompacted.messages }))
  const afterBytes = Buffer.byteLength(serializeOpenAIResponsesRequest({ selection, messages: rebuilt.messages }))
  expect(afterBytes).toBeLessThan(beforeBytes)
  const afterWire = serializeOpenAIResponsesRequest({ selection, messages: rebuilt.messages })
  expect(afterWire.match(/"type":"input_image"/g)).toHaveLength(1)
  expect(afterWire).toContain('run:budget-1:3')
  expect(afterWire).toContain('run:budget-1:4')
  const followUp = await round('budget-2', [], compactedTurn)
  expectPrefix(afterWire, followUp.wire)
})
