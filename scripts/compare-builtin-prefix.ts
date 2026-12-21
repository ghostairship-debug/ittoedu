// node --import tsx scripts/compare-builtin-prefix.ts <astra-three-1220/internal>
// Offline only. Keep recorded action arguments opaque. Never dispatch calls or decode images.
import { strict as assert } from 'node:assert'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelChatMessage, ModelJsonObject, ModelSelection } from '../src/shared/workbench/modelProvider'
import { projectExecutionContext, ToolDisclosureHistory } from '../src/main/workbench/execution/ExecutionContextProjection'
import { CHATGPT_RESPONSES_BASE_URL, serializeChatGPTResponsesRequest } from '../src/main/workbench/providers/ChatGPTResponsesProvider'

type Part = { type: string; bytes: number }
type Item = Part & { role?: string; name?: string; parts?: Part[] }
type Action = { id: string; name: string; argumentsText: string }
const root = process.argv[2]
assert(root, 'Pass the directory containing request-*.json and actions-*.json')
const read = (name: string, n?: number) => JSON.parse(readFileSync(join(root,
  name + (n ? '-' + String(n).padStart(3, '0') : '') + '.json'), 'utf8'))
const summary = existsSync(join(root, 'summary.json')) ? read('summary') : undefined
const sent = summary?.sent ?? readdirSync(root).filter(name => /^request-\d+\.json$/.test(name)).length
assert(sent > 0)
let inputAppendedOnly = 0, packetAppendedOnly = 0
const first = read('request', 1)
const selection: ModelSelection = { model: first.model, parameters: { reasoning_effort: first.effort },
  connection: { id: 'offline', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
    baseURL: CHATGPT_RESPONSES_BASE_URL, accountId: 'offline', auth: { kind: 'oauth', credentialRef: 'offline' },
    billing: { kind: 'subscription' }, capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'supported' } } }

// Size placeholders by serialized UTF-8 bytes including the wire wrapper.
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const fill = (part: Part, empty: object) => 'A'.repeat(part.bytes - bytes(empty))
let images = 0, imageBytes = 0
function user(item: Item): ModelChatMessage {
  const content: ModelJsonObject[] = item.parts!.map((p): ModelJsonObject => {
    if (p.type === 'input_text') return { type: 'text', text: fill(p, { type: p.type, text: '' }) }
    assert.equal(p.type, 'input_image')
    imageBytes += p.bytes
    const url = 'data:image/png;base64,' + Buffer.from(String(++images)).toString('base64')
    return { type: 'image_url', image_url: { url: url + fill(p, { type: p.type, image_url: url }) } }
  })
  return { role: 'user', content }
}
const messages: ModelChatMessage[] = [{ role: 'system', content: 'A'.repeat(first.instructionBytes) }, user(first.input[0])]
const initialCount = messages.length

// The preceding turn first appears at the tail of this packet, before later archiving.
function append(items: Item[], actions: Action[]) {
  const calls = items.flatMap((x, i) => x.type === 'function_call' ? [i] : []).slice(-actions.length)
  const start = calls[0]!
  let from = start
  while (from && ['reasoning', 'message'].includes(items[from - 1]!.type)) from--
  const native: ModelJsonObject[] = items.slice(from, start).map((item, i): ModelJsonObject => {
    const key = item.type === 'reasoning' ? 'encrypted_content' : 'text'
    const base = { type: item.type, id: 'item-' + messages.length + '-' + i, [key]: '' }
    return { ...base, [key]: fill(item, base) }
  })
  const tool_calls = actions.map(({ id, name, argumentsText }, i) => {
    const item = items[start + i]!
    assert.equal(item.name?.replace(/_[0-9a-f]+$/, ''), name.replaceAll('.', '_'))
    const call = { type: 'function_call', call_id: id, name: item.name!, arguments: argumentsText, id: '' }
    native.push({ ...call, id: fill(item, call) })
    return { id, type: 'function', function: { name: item.name!, arguments: argumentsText } }
  })
  messages.push({ role: 'assistant', content: null, tool_calls,
    nativeResponses: { protocol: 'chatgpt-responses', responseId: 'trace-' + start, output: native } })
  actions.forEach(({ id }, i) => {
    const item = items[start + actions.length + i]!
    assert.equal(item.type, 'function_call_output')
    messages.push({ role: 'tool', tool_call_id: id, content: fill(item, { type: item.type, call_id: id, output: '' }) })
  })
  for (const item of items.slice(start + 2 * actions.length)) {
    assert.equal(item.role, 'user')
    messages.push(user(item))
  }
}

const stats = () => ({ cumulativeItemBytes: 0, cumulativeImagePartBytes: 0, lastItemBytes: 0, lastItems: 0 })
const observed = stats(), simulated = stats()
let previous: string[] = [], appended = 0, withRecordedTools = 0
const rewrites: number[] = [], additions: number[] = []
const history = new ToolDisclosureHistory()
let lastHeader = '', appendedWithProjectedTools = 0, placementOverheadBytes = 0
for (let i = 1; i <= sent; i++) {
  const packet = i === 1 ? first : read('request', i)
  const items: Item[] = packet.input
  observed.lastItems = items.length
  observed.lastItemBytes = items.reduce((n, x) => n + x.bytes, 0)
  observed.cumulativeItemBytes += observed.lastItemBytes
  for (const x of items) for (const p of x.parts ?? []) if (p.type === 'input_image') observed.cumulativeImagePartBytes += p.bytes
  if (i > 1) append(items, read('actions', i - 1))
  const view = projectExecutionContext('trace', messages, initialCount)
  // Only names and lengths survived capture. This cannot detect a schema
  // replacement of identical length, so it is a structural reconstruction.
  const tools = packet.tools?.map(({ name, bytes: length }: { name: string; bytes: number }) => {
    const empty = { type: 'function', name, description: '', parameters: {}, strict: false }
    return { name, description: 'D'.repeat(length - bytes(empty)), inputSchema: {} }
  })
  if (tools) history.update(tools, messages.length)
  const wire = JSON.parse(serializeChatGPTResponsesRequest({ selection, messages: view.messages,
    tools, toolAdditions: history.project(initialCount, 0) }))
  const { input: _items, ...header } = wire
  // Compare the same synthetic items under the former top-level placement.
  // Counting input items alone would charge moves from the header as new data.
  if (tools && !wire.instructions) {
    const originalTools = [...wire.tools ?? []], originalInput = []
    for (const item of wire.input.slice(1)) {
      if (item.type === 'additional_tools') originalTools.push(...item.tools)
      else originalInput.push(item)
    }
    assert.deepEqual(originalTools.map(tool => tool.name), packet.tools.map((tool: { name: string }) => tool.name))
    placementOverheadBytes += bytes(wire) - bytes({ ...header, instructions: wire.input[0].content[0].text,
      tools: originalTools, input: originalInput })
  }
  const currentHeader = JSON.stringify(header)
  if (wire.input.at(-1)?.type === 'additional_tools') additions.push(i)
  const current: string[] = wire.input.map((x: object) => JSON.stringify(x))
  simulated.lastItems = current.length
  simulated.lastItemBytes = current.reduce((n, s) => n + Buffer.byteLength(s), 0)
  simulated.cumulativeItemBytes += simulated.lastItemBytes
  for (const x of wire.input) if (x.role === 'user') for (const p of x.content) if (p.type === 'input_image') simulated.cumulativeImagePartBytes += bytes(p)
  if (i > 1) {
    if (packet.prefix.inputAppendedOnly) inputAppendedOnly++
    if (packet.prefix.packetAppendedOnly) packetAppendedOnly++
    if (previous.every((s, j) => s === current[j])) {
      appended++
      if (currentHeader === lastHeader && packet.prefix.sameInstructions) appendedWithProjectedTools++
      if (packet.prefix.sameTools && packet.prefix.sameInstructions) withRecordedTools++
    } else rewrites.push(i)
  }
  previous = current
  lastHeader = currentHeader
}
console.log(JSON.stringify({
  requests: sent, pairs: sent - 1,
  recorded: { inputAppendedOnly, packetAppendedOnly, ...observed, tokens: summary ? { input: summary.input, cached: summary.cached, uncached: summary.uncached, output: summary.output } : null },
  offline: { images, imageBytes, inputAppendedOnly: appended, appendedWithRecordedToolsAndInstructions: withRecordedTools,
    appendedWithProjectedTools: first.tools ? appendedWithProjectedTools : null, additions, placementOverheadBytes, rewrites, ...simulated, extraItemBytes: simulated.cumulativeItemBytes - observed.cumulativeItemBytes, tokens: null },
  scope: 'Normal projection and Responses serialization only. Recorded call arguments, synthetic content and tool definitions by recorded name and size. Equal-size replacements cannot be detected. Item sums exclude array delimiters. No image processing, budget fallback or server cache measurement.',
}, null, 2))
