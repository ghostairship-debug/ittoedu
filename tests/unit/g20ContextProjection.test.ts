// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import type { ModelChatMessage, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { contextMessageId, contextSourceIndex, projectExecutionContext, initialHistorySources, ContextProjectionMetadata, projectCurrentToolResult } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { contextReadSchema, readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { CHATGPT_RESPONSES_BASE_URL, serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'

const pixels = (id: number) => `data:image/png;base64,${Buffer.from(`purpose-created-image-${id}`).toString('base64')}`
const picture = (id: number): ModelChatMessage => ({ role: 'user', content: [{ type: 'text', text: `capture ${id}` }, { type: 'image_url', image_url: { url: pixels(id) } }] })

it('keeps earlier versioned program reads after a commit, with excerpts only under pressure', () => {
  const path = 'roots/page.program/guide.js'
  const source = { type: 'source', path, documentId: 'a', revision: 8, basis: 'current',
    programMember: { path: 'guide.js' }, complete: true, content: 'x'.repeat(10000) }
  const messages: ModelChatMessage[] = []
  const pair = (name: string, data: object) => {
    const id = String(messages.length)
    messages.push({ role: 'assistant', content: '', tool_calls: [{ type: 'function', id,
      function: { name: modelToolWireName(name), arguments: JSON.stringify({ path }) } }] },
    { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data }) })
  }
  pair('project.read', source)
  const first = projectExecutionContext('r', messages, 0).messages
  pair('project.apply', { receipt: { documentId: 'a', revision: 9 }, path, commit: 'committed' })
  pair('project.read', { ...source, revision: 9, content: 'updated' })
  const before = structuredClone(messages)
  const full = projectExecutionContext('r', messages, 0, 'full')
  expect(full.messages.slice(0, first.length)).toEqual(first)
  expect(full.messages).toEqual(before)
  const bounded = projectExecutionContext('r', messages, 0, 'bounded', 2000)
  expect(JSON.parse(String(bounded.messages[1]!.content))).toMatchObject({ archivedContext: 'run:r:1' })
  expect(bounded.messages.slice(-2)).toEqual(before.slice(-2))
  expect(messages).toEqual(before)
})

it.each(['read', 'file.read'])('keeps the explicitly requested %s page from its original receipt after another turn', name => {
  const input = { limit: 12000 }
  const result = { kind: 'read' as const, data: { text: '页'.repeat(input.limit), version: 'original', nextCursor: 'next' } }
  const journal = [{ callId: 'page', call: { name, input }, result }]
  const messages: ModelChatMessage[] = [
    { role: 'assistant', tool_calls: [{ id: 'page', type: 'function', function: { name: modelToolWireName(name), arguments: JSON.stringify(input) } }] },
    { role: 'tool', tool_call_id: 'page', content: JSON.stringify({ kind: 'read', data: { text: '页' },
      modelDelivery: { complete: false, source: { sourceId: 'run:r:tool:page' } } }) },
  ]
  const original = structuredClone(messages)
  const full = () => projectExecutionContext('r', messages, 0, 'full', undefined, undefined, undefined, undefined, journal).messages
  const delivered = full()
  expect(JSON.parse(String(delivered[1]!.content))).toEqual(result)
  messages.push({ role: 'assistant', content: 'Read the requested page' })
  expect(full().slice(0, 2)).toEqual(delivered)
  expect(messages.slice(0, 2)).toEqual(original)
})

it('projects catalog discovery as a source-backed delta while retaining current outcomes and full original receipts', async () => {
  const { familyOfTool } = await import('../../src/core/tools/ToolCatalog')
  const available = [
    { family: 'layout', description: '布局合同与真实工具。'.repeat(80), count: 12 },
    { family: 'jobs', description: '独立协作及实际作业状态。'.repeat(80), count: 8 },
  ]
  const first = { callId: 'first', call: { name: 'tools.load', input: { names: ['project.edit', 'not.a.tool'] } },
    result: { kind: 'read' as const, data: { loaded: [], tools: [{ name: 'project.edit' }],
      unavailable: [{ name: 'not.a.tool', code: 'unknown-tool' }], available } } }
  const repeat = { ...structuredClone(first), callId: 'repeat' }
  const changed = { callId: 'changed', call: { name: 'tools.load', input: { families: ['layout'], names: ['delegate.agent'] } },
    result: { kind: 'read' as const, data: { loaded: ['layout'], tools: [],
      unavailable: [{ name: 'delegate.agent', code: 'service-unavailable' }],
      available: [{ ...available[0]!, description: '更新后的实际布局合同', count: 13 }] } } }
  const records = [first, repeat, changed], originals = structuredClone(records)
  const project = (tool: typeof records[number]) => projectCurrentToolResult(tool, records,
    `run:r:tool:${tool.callId}`, false, familyOfTool)!
  expect(project(first)).toMatchObject({ kind: 'read', data: { ...first.result.data, available: [available[0]],
    catalogSource: { sourceId: 'run:r:tool:first', read: { tool: 'context.read', input: { sourceId: 'run:r:tool:first' } } } } })
  expect(project(repeat)).toMatchObject({ kind: 'read', data: { ...repeat.result.data, available: [],
    availableFamilies: [{ family: 'layout', count: 12 }, { family: 'jobs', count: 8 }] } })
  expect(project(changed)).toMatchObject({ kind: 'read', data: { ...changed.result.data, unavailableFamilies: ['jobs'] } })
  expect(JSON.stringify(project(repeat)).length).toBeLessThan(JSON.stringify(repeat.result).length / 3)
  expect(records).toEqual(originals)
  const failure = { ...first, result: { kind: 'error' as const, code: 'unknown', message: '原始错误' } }
  expect(projectCurrentToolResult(failure, [failure], 'run:r:tool:failed')).toEqual(failure.result)
})

it.each([
  { application: 'applied', observation: 'complete', goal: 'unverified', reuse: true },
  { application: 'applied', observation: 'failed', goal: 'unverified', reuse: false },
  { application: 'unknown', observation: 'complete', goal: 'unverified', reuse: false },
  { application: 'applied', observation: 'complete', goal: 'mismatch', reuse: false },
])('keeps the exact after-action outcome and its retrieval address ($application, $observation, $goal)', ({ reuse, ...facts }) => {
  const actionReceipt = { dispatch: 'dispatched', ...facts }
  const tool = { callId: 'click', call: { name: 'view.click', input: { handle: 'button' } },
    result: { kind: 'read' as const, data: { actionReceipt, structure: ['灯塔已点亮'] } } }
  const sourceId = 'run:r:tool:click'
  const before = structuredClone(tool.result)
  const projected = projectCurrentToolResult(tool, [tool], sourceId)
  expect(projected).toMatchObject({ kind: 'read', data: { actionReceipt, structure: ['灯塔已点亮'],
    fullObservationSource: { sourceId } } })
  expect(projected).toMatchObject({ data: { fullObservationSource: { read: { tool: 'context.read', input: { sourceId } } } } })
  const sent = JSON.parse(JSON.stringify(projected)).data.actionReceipt
  expect(sent.application === 'applied' && sent.observation === 'complete' && sent.goal === 'unverified').toBe(reuse)
  expect(tool.result).toEqual(before)
})

it('reuses immutable receipt and image metadata without retaining old projection policy', () => {
  const urls = [0, 1, 2].map(index => `data:image/png;base64,${String(index).repeat(30_000)}`)
  const receipt = JSON.stringify({ kind: 'read', data: { text: 'old result'.repeat(5000) } })
  const messages: ModelChatMessage[] = [{ role: 'user', content: urls.map(url => ({ type: 'image_url', image_url: { url } })) },
    { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'project.read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'read', content: receipt }, { role: 'assistant', content: 'next round' }]
  const expected = projectExecutionContext('run', messages, 1, 'bounded')
  const metadata = new ContextProjectionMetadata(), parse = vi.spyOn(JSON, 'parse'), byteLength = vi.spyOn(Buffer, 'byteLength')
  try {
    expect(projectExecutionContext('run', messages, 1, 'bounded', undefined, new Set(), new Set(), metadata)).toEqual(expected)
    expect(projectExecutionContext('run', messages, 1, 'bounded', undefined, new Set(), new Set(), metadata)).toEqual(expected)
    expect(parse.mock.calls.filter(([value]) => value === receipt)).toHaveLength(1)
    for (const url of urls) expect(byteLength.mock.calls.filter(([value]) => value === url)).toHaveLength(1)
    // A changed policy still projects the original receipt at the new limit.
    const smaller = projectExecutionContext('run', messages, 1, 'bounded', 2000, new Set(), new Set(), metadata)
    expect(smaller).toEqual(projectExecutionContext('run', messages, 1, 'bounded', 2000))
    expect(smaller.messages[2]).not.toEqual(expected.messages[2])
    const changedReceipt = JSON.stringify({ kind: 'read', data: { text: 'new result'.repeat(5000) } })
    const changed = [...messages]; changed[2] = { ...messages[2]!, content: changedReceipt }
    expect(projectExecutionContext('run', changed, 1, 'bounded', undefined, new Set(), new Set(), metadata))
      .toEqual(projectExecutionContext('run', changed, 1, 'bounded'))
    expect(parse.mock.calls.filter(([value]) => value === changedReceipt)).toHaveLength(2) // cached path + reference path
  } finally { parse.mockRestore(); byteLength.mockRestore() }
})

it('maps duplicate history provenance to original unused positions with one initial-prefix pass', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'runtime' }, { role: 'user', content: '相同历史' },
    { role: 'assistant', content: '中间答复' }, { role: 'user', content: '相同历史' }, { role: 'user', content: '原始目标' }]
  const context = [
    { message: structuredClone(messages[1]!), provenance: { kind: 'history' as const, id: 'history-first' } },
    { message: structuredClone(messages[3]!), provenance: { kind: 'history' as const, id: 'history-second' } },
    { message: { role: 'user', content: '不存在' } as ModelChatMessage, provenance: { kind: 'history' as const, id: 'missing' } },
    { message: structuredClone(messages[0]!), provenance: { kind: 'runtime' as const, id: 'runtime' } },
  ]
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    const result = initialHistorySources({ runId: 'run', messages, initialMessageCount: 5,
      input: { inputContext: { id: 'context', instruction: '目标', capturedAt: 1, context, attachments: [] } } })
    const initialCounts = messages.map(message => stringify.mock.calls.filter(([value]) => value === message).length)
    expect([...result]).toEqual([[1, 'history-first'], [3, 'history-second']])
    expect(initialCounts).toEqual([1, 1, 1, 1, 1])
    const legacy = initialHistorySources({ runId: 'legacy', messages, initialMessageCount: 4,
      input: { context: [structuredClone(messages[1]!), structuredClone(messages[3]!)] } })
    expect([...legacy]).toEqual([[1, 'run:legacy:1'], [3, 'run:legacy:3']])
  } finally { stringify.mockRestore() }
})

it('does not serialize the initial payload when it contains no supplied history', () => {
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    initialHistorySources({ runId: 'run', messages: [{ role: 'user', content: 'large attachment context' }], initialMessageCount: 1, input: {} })
    expect(stringify).not.toHaveBeenCalled()
  } finally { stringify.mockRestore() }
})

it('appends small viewport calls with large native reasoning to the OAuth wire until pressure retires complete rounds', () => {
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'local', revision: 1, provider: 'openai',
    protocol: 'chatgpt-responses', baseURL: CHATGPT_RESPONSES_BASE_URL, accountId: 'local',
    auth: { kind: 'oauth', credentialRef: 'local' }, billing: { kind: 'subscription' },
    capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'supported' } } }
  const messages: ModelChatMessage[] = [{ role: 'system', content: '固定目标与授权' }, { role: 'user', content: '原目标' }]
  const wire = (items: ModelChatMessage[]) => JSON.parse(serializeChatGPTResponsesRequest({ selection, messages: items })).input as Record<string, unknown>[]
  const ids = (items: Record<string, unknown>[], type: string) => items.filter(item => item.type === type).map(item => item.call_id)
  let previous = wire(messages)
  for (const [generation, width] of [1280, 390, 768].entries()) {
    const id = 'view-' + width, name = modelToolWireName('html.observe'), viewport = { width, height: 800 }
    const args = JSON.stringify({ detail: 'overview', viewport })
    const identity = { documentId: 'doc', epoch: 'epoch', revision: 2, loadId: id }
    const data = { identity, generation, source: 'isolated-html-preview', viewport, diagnostics: [], structure: ['下一页'],
      elements: [{ handle: 'element-' + width, text: '下一页' }], image: { resourceId: id, mimeType: 'image/png', ...viewport } }
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: args } }],
      nativeResponses: { protocol: 'chatgpt-responses', responseId: id, output: [
        { type: 'reasoning', id: id + '-reason', encrypted_content: id + 's'.repeat(12000) },
        { type: 'function_call', call_id: id, name, arguments: args },
      ] } }, { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data }) },
    { role: 'user', content: [
      { type: 'text', text: '工具 html.observe 后的真实画面。toolCallId=' + id + '; resourceId=' + id + ';' },
      { type: 'image_url', image_url: { url: pixels(width) } }] })
    const expected = wire(messages)
    const current = wire(projectExecutionContext('r', messages, 2).messages)
    expect(current.slice(0, previous.length)).toEqual(previous)
    expect(current).toEqual(expected)
    previous = current
  }
  const calls = ['view-1280', 'view-390', 'view-768']
  expect(ids(previous, 'function_call')).toEqual(calls)
  expect(ids(previous, 'function_call_output')).toEqual(calls)
  messages.push({ role: 'user', content: '人工调整：保留我新改的标题' })
  const before = structuredClone(messages), view = projectExecutionContext('r', messages, 2, 'bounded')
  const compact = wire(view.messages)
  expect(ids(compact, 'function_call')).toEqual(['view-768'])
  expect(ids(compact, 'function_call_output')).toEqual(['view-768'])
  expect(compact.filter(item => item.type === 'reasoning')).toEqual(previous.filter(item => item.id === 'view-768-reason'))
  expect(view.messages.slice(0, 2)).toEqual(before.slice(0, 2))
  expect(view.messages.slice(-4)).toEqual(before.slice(-4))
  expect(JSON.stringify(compact)).not.toContain(pixels(1280))
  const sourceId = contextMessageId('r', 4)
  expect(JSON.stringify(view.messages[4])).toContain(sourceId)
  const frame = readContextMessage(messages[4]!, contextReadSchema.parse({ sourceId, imageIndexes: [0] }))
  expect(JSON.stringify(frame.modelMessage)).toContain(pixels(1280))
  expect(readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: 'run:r:2' })).data.text).toContain('1280')
  expect(messages).toEqual(before)
  const incomplete = messages.filter(message => message.tool_call_id !== 'view-1280')
  expect(projectExecutionContext('r', incomplete, 2, 'bounded').messages[2]).toEqual(incomplete[2])
})

it('bounds single tool deliveries in full history and keeps original offsets after pressure archives large calls', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'permission is unchanged' }]
  for (let i = 0; i < 3; i++) messages.push({ role: 'assistant', tool_calls: [{ id: `call-${i}`, type: 'function', function: { name: 'file.read', arguments: JSON.stringify({ data: `${i}`.repeat(9000) }) } }] },
    { role: 'tool', tool_call_id: `call-${i}`, content: JSON.stringify({ kind: 'read', text: '中文'.repeat(9000) }) })
  const original = structuredClone(messages), full = projectExecutionContext('r', messages, 1)
  for (const index of [2, 4, 6]) {
    expect(full.messages[index - 1]).toEqual(original[index - 1])
    const output = full.messages[index]!
    expect(output.tool_call_id).toBe(original[index]!.tool_call_id)
    expect(modelJsonBytes(output.content)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    expect(JSON.parse(String(output.content)).modelDelivery).toMatchObject({ complete: false, sourceId: `run:r:${index}` })
  }
  const view = projectExecutionContext('r', messages, 1, 'bounded')
  expect(view.messages.map(message => message.role)).toEqual(['system', 'assistant', 'assistant', 'assistant', 'assistant', 'assistant', 'tool'])
  expect(view.messages.slice(-2)).toEqual(full.messages.slice(-2))
  for (const index of [1, 3]) {
    expect(view.messages[index]!.tool_calls).toBeUndefined()
    expect(view.messages[index]!.content).toContain(`run:r:${index}`)
    expect(view.messages[index + 1]!.content).toContain(`run:r:${index + 1}`)
  }
  expect(messages).toEqual(original)
  expect(view.toolBytesRemoved).toBeGreaterThan(20000)
  const first = readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: 'run:r:2', maxChars: 6000 }))
  const next = readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: 'run:r:2', offset: first.data.nextOffset, maxChars: 12000 }))
  expect(first.data.text + next.data.text).toBe((messages[2]!.content as string).slice(0, next.data.nextOffset))
  expect(contextSourceIndex('run:r:2')).toEqual({ runId: 'r', index: 2 })
  expect(() => readContextMessage(messages[0]!, contextReadSchema.parse({ sourceId: 'run:r:0' }))).toThrow('公开运行结果')
  expect(() => readContextMessage(picture(1), contextReadSchema.parse({ sourceId: 'run:r:1', imageIndexes: [1] }))).toThrow('图片索引')
  const remote: ModelChatMessage = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/image.png' } }] }
  expect(() => readContextMessage(remote, contextReadSchema.parse({ sourceId: 'run:r:1', imageIndexes: [0] }))).toThrow('未尝试访问外部地址')
})

it('M27 pages archived text without splitting a UTF-16 surrogate pair', () => {
  const message: ModelChatMessage = { role: 'user', content: 'A😀B' }
  const first = readContextMessage(message, contextReadSchema.parse({ sourceId: 'run:r:1', maxChars: 2 }))
  expect(first.data).toMatchObject({ text: 'A', nextOffset: 1, truncated: true })
  const second = readContextMessage(message, contextReadSchema.parse({ sourceId: 'run:r:1', offset: first.data.nextOffset, maxChars: 2 }))
  expect(second.data).toMatchObject({ text: '😀', nextOffset: 3, truncated: true })
  expect(() => readContextMessage(message, contextReadSchema.parse({ sourceId: 'run:r:1', offset: 2 }))).toThrow('切断了一个字符')
  const third = readContextMessage(message, contextReadSchema.parse({ sourceId: 'run:r:1', offset: second.data.nextOffset }))
  expect(first.data.text + second.data.text + third.data.text).toBe('A😀B')
})

it('retains unknown apply, save and export facts from both current and stored opaque native names', () => {
  const apply = { commit: 'unknown', usability: 'unverified', delivery: 'not_requested', insertedIds: [],
    diagnostics: [{ level: 'error', message: 'Outcome unknown; do not replay' }] }
  const saved = { status: 'saved', documentId: 'doc', epoch: 'epoch', path: 'lesson.glx', savedRevision: 4, currentRevision: 5, dirty: true }
  const exported = { status: 'written', documentId: 'doc', epoch: 'epoch', format: 'html-offline', exportedRevision: 4, currentRevision: 5 }
  for (const [name, data, fact] of [
    ['project.apply', apply, { commit: 'unknown', usability: 'unverified', diagnostics: apply.diagnostics }],
    ['file.save', saved, { save: saved }], ['project.save', saved, { save: saved }],
    ['document.export', exported, { export: exported }], ['task.delivery', saved, { save: saved }],
  ] as const) {
    for (const wire of [modelToolWireName(name), `tool_${createHash('sha256').update(name).digest('hex').slice(0, 48)}`]) {
      const messages: ModelChatMessage[] = [
        { role: 'assistant', tool_calls: [{ id: 'call', type: 'function', function: { name: wire, arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call', content: JSON.stringify({ kind: 'read', data, padding: 'x'.repeat(9000) }) },
        { role: 'assistant', content: 'The receipt has been consumed' },
      ]
      const view = projectExecutionContext('r', messages, 0, 'bounded')
      expect(view.messages[0]).toEqual(messages[0])
      expect(JSON.parse(view.messages[1]!.content as string).receipt).toMatchObject(fact)
    }
  }
  const ordinaryRead: ModelChatMessage[] = [
    { role: 'assistant', tool_calls: [{ id: 'read', type: 'function', function: { name: 'file.read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'read', content: JSON.stringify({ kind: 'read', data: apply, padding: 'x'.repeat(9000) }) },
    { role: 'assistant', content: 'The receipt has been consumed' },
  ]
  expect(JSON.parse(projectExecutionContext('r', ordinaryRead, 0, 'bounded').messages[1]!.content as string).receipt).not.toHaveProperty('commit')
})

it.each(['initial', 'observation'])('delivers a fresh six-image %s batch intact and retires consumed pixels only under pressure', origin => {
  const images = Array.from({ length: 6 }, (_, i) => ({ type: 'image_url', image_url: { url: pixels(i) } }))
  const batch: ModelChatMessage = { role: 'user', content: images }
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'scope' }]
  if (origin === 'observation') messages.push(
    { role: 'assistant', content: null, tool_calls: [{ id: 'observe', type: 'function', function: { name: 'view.observe', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'observe', content: '{}' })
  const index = messages.push(batch) - 1
  const initial = origin === 'initial' ? messages.length : 1
  const before = structuredClone(messages)
  expect(projectExecutionContext('r', messages, initial, 'bounded').messages).toEqual(before)
  messages.push({ role: 'assistant', content: 'observed' })
  expect(projectExecutionContext('r', messages, initial).messages.slice(0, index + 1)).toEqual(before)
  const projected = projectExecutionContext('r', messages, initial, 'bounded')
  const parts = projected.messages[index]!.content as { type: string }[]
  expect(parts.filter(part => part.type === 'image_url')).toEqual(images.slice(-2))
  expect(projected.imagesArchived).toBe(4)
  expect(projected.encodedImageBytesRemoved).toBe([0, 1, 2, 3].reduce((sum, i) => sum + Buffer.byteLength(pixels(i)), 0))
  const sourceId = contextMessageId('r', index)
  expect(JSON.stringify(parts[0])).toContain(sourceId)
  expect(JSON.stringify(parts[0])).toContain('imageIndexes=[0]')
  const reread = readContextMessage(batch, contextReadSchema.parse({ sourceId, imageIndexes: [0, 1, 2, 3, 4, 5] }))
  expect(reread.data.imagesPrepared).toBe(6)
  expect(messages.slice(0, index + 1)).toEqual(before)
})

it('preserves HTML diagnostics, failures and unknown actions during bounded delivery', () => {
  const identity = { runId: 'r', documentId: 'html-doc', epoch: 'epoch', revision: 2,
    bindingVersion: 1, leaseId: 'lease', loadId: 'load', url: 'courseware-preview://lesson/module.html' }
  const observation = (generation: number) => ({ kind: 'read', data: { identity, generation, source: 'isolated-html-preview',
    currentUrl: identity.url, title: '调度台', readyState: 'complete', pageIndex: 0, pageCount: 1,
    structure: ['页面说明'.repeat(1400)], elements: [{ handle: `element-${generation}`, text: '采用方案' }],
    diagnostics: ['本模型是简化模拟'], errors: [{ level: 'warning', message: '保留原警告' }],
    image: { resourceId: `image-${generation}`, mimeType: 'image/png', width: 800, height: 600 }, action: { applied: true } } })
  const round = (id: string, name: string, result: unknown): ModelChatMessage[] => {
    const wire = modelToolWireName(name), argumentsText = JSON.stringify({ handle: 'actual-input' })
    return [{ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: wire, arguments: argumentsText } }],
      nativeResponses: { protocol: 'chatgpt-responses', responseId: `response-${id}`, output: [
        { type: 'reasoning', id: `reason-${id}`, encrypted_content: `opaque-${id}` },
        { type: 'function_call', call_id: id, name: wire, arguments: argumentsText },
      ] } }, { role: 'tool', tool_call_id: id, content: JSON.stringify(result) }]
  }
  const failed = { kind: 'error', code: 'html-action-outcome-unknown', message: '已发出动作，不能重放' + 'x'.repeat(9000) }
  const unknown = { ...observation(50), data: { ...observation(50).data, status: 'unknown' } }
  const messages: ModelChatMessage[] = [{ role: 'user', content: '保持授权与当前目标' },
    ...round('old', 'html.click', observation(1)), picture(1),
    ...round('failed', 'html.click', failed),
    ...round('unknown', 'html.observe', unknown),
    ...round('other-binding', 'html.observe', { ...observation(1), data: { ...observation(1).data, identity: { ...identity, loadId: 'other-load' } } }),
    ...round('latest', 'html.observe', observation(2)), picture(2),
    ...round('current-1', 'file.read', { kind: 'read', data: { text: '当前链必须保持完整'.repeat(1800) } }),
    ...round('current-2', 'file.read', { kind: 'read', data: { text: 'x'.repeat(9000) } }),
    ...round('current-3', 'file.read', { kind: 'read', data: { text: 'y'.repeat(9000) } })]
  const before = structuredClone(messages)
  const view = projectExecutionContext('r', messages, 1, 'bounded', 2000)
  const old = JSON.parse(view.messages[2]!.content as string)
  expect(old).toMatchObject({ kind: 'read', data: { archivedContext: 'run:r:2', observationStatus: 'historical',
    identity, generation: 1, diagnostics: observation(1).data.diagnostics, errors: observation(1).data.errors,
    image: observation(1).data.image, action: { applied: true } } })
  expect(old.data).not.toHaveProperty('structure')
  expect(old.data).not.toHaveProperty('elements')
  expect((view.messages[2]!.content as string).length).toBeLessThan(2500)
  expect(view.messages[4]).toEqual(messages[4])
  expect(view.messages[6]).toEqual(messages[6])
  expect(JSON.parse(String(view.messages[5].content))).toMatchObject({ kind: 'error', code: failed.code,
    modelDelivery: { complete: false, sourceId: 'run:r:5' } })
  expect(JSON.parse(String(view.messages[5].content)).message).toContain('已发出动作，不能重放')
  expect(JSON.parse(String(view.messages[7].content))).toMatchObject({ kind: 'read', data: { status: 'unknown' },
    modelDelivery: { complete: false, sourceId: 'run:r:7' } })
  expect(JSON.parse(view.messages[9]!.content as string).data).toMatchObject({ observationStatus: 'historical', archivedContext: 'run:r:9' })
  expect(view.messages.at(-2)).toEqual(messages.at(-2))
  expect(JSON.parse(String(view.messages.at(-1)!.content)).modelDelivery).toMatchObject({ complete: false, sourceId: `run:r:${messages.length - 1}` })
  expect(view.toolBytesRemoved).toBeGreaterThan(12000)
  expect(view.messages.map(message => [message.role, message.tool_call_id, message.tool_calls, message.nativeResponses]))
    .toEqual(messages.map(message => [message.role, message.tool_call_id, message.tool_calls, message.nativeResponses]))
  expect(messages).toEqual(before)
  const reread = readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: old.data.archivedContext, maxChars: 12000 }))
  expect(reread.data.text).toBe(messages[2]!.content)
})

it('archives consumed long tool rounds after an old steering message without changing source indexes or the newest round', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'fixed' }, { role: 'user', content: 'goal' }, { role: 'user', content: 'keep the blue title' }]
  for (let index = 0; index < 6; index++) messages.push(
    { role: 'assistant', content: null, tool_calls: [{ id: `step-${index}`, type: 'function', function: { name: 'file.read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: `step-${index}`, content: `original-${index}:` + 'source data '.repeat(3000) })
  messages.push({ role: 'user', content: 'A new adjustment awaiting its first model response' })
  const original = structuredClone(messages), view = projectExecutionContext('long', messages, 2, 'bounded', 800)
  expect(view.toolBytesRemoved).toBeGreaterThan(120000)
  expect(view.messages[2]).toEqual(messages[2])
  expect(view.messages.at(-3)).toEqual(messages.at(-3))
  expect(view.messages.at(-1)).toEqual(messages.at(-1))
  expect(view.messages.at(-2)!.tool_call_id).toBe(messages.at(-2)!.tool_call_id)
  expect(JSON.parse(String(view.messages.at(-2)!.content)).modelDelivery).toMatchObject({ complete: false, sourceId: 'run:long:14' })
  expect(view.messages.map(m => [m.role, m.tool_call_id, m.tool_calls])).toEqual(messages.map(m => [m.role, m.tool_call_id, m.tool_calls]))
  const read = readContextMessage(messages[4]!, contextReadSchema.parse({ sourceId: 'run:long:4', maxChars: 40000 }))
  expect(read.data.text).toBe(String(messages[4]!.content).slice(0, read.data.nextOffset))
  expect(read.data.truncated).toBe(true)
  expect(messages).toEqual(original)
})

it('projects consumed initial history by complete native rounds while retaining the original user constraints and latest suffix', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'fixed host policy' }]
  const historical = new Set<number>()
  for (const id of ['old-history', 'recent-history-one', 'recent-history-two']) {
    historical.add(messages.length); historical.add(messages.length + 1)
    const args = JSON.stringify({ source: `${id}:` + 'author source '.repeat(1800) })
    messages.push({ role: 'assistant', tool_calls: [{ id, type: 'function', function: { name: 'file.write', arguments: args } }],
      nativeResponses: { protocol: 'chatgpt-responses', responseId: id, output: [{ type: 'function_call', call_id: id, name: 'file.write', arguments: args }] } },
      { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data: { status: 'written', path: `${id}.html` } }) })
  }
  messages.push({ role: 'user', content: 'Current request: preserve my blue title and never overwrite lesson B' })
  const original = structuredClone(messages)
  expect(projectExecutionContext('history', messages, messages.length, 'full', undefined, historical).messages).toEqual(original)
  const view = projectExecutionContext('history', messages, messages.length, 'bounded', undefined, historical)
  expect(view.messages[1].tool_calls).toBeUndefined()
  expect(view.messages[1].nativeResponses).toBeUndefined()
  expect(view.messages[1].content).toContain('run:history:1')
  expect(view.messages[3].content).toContain('run:history:3')
  expect(view.messages.slice(5)).toEqual(messages.slice(5))
  expect(messages).toEqual(original)
})

it('keeps signed notes stable across updates and retires a mixed round with its formal receipt only under pressure', () => {
  const calls = [
    { id: 'edit', type: 'function' as const, function: { name: 'text.replace', arguments: '{"content":"written"}' } },
    { id: 'note', type: 'function' as const, function: { name: 'task.note', arguments: '{"remaining":["superseded required work"]}' } },
  ]
  const messages: ModelChatMessage[] = [{ role: 'user', content: 'original constraint' },
    { role: 'assistant', tool_calls: calls, nativeResponses: { protocol: 'chatgpt-responses', responseId: 'mixed', output: calls.map(call => ({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments })) } },
    { role: 'tool', tool_call_id: 'edit', content: JSON.stringify({ kind: 'document-operation', result: { status: 'applied', operationId: 'actual-edit', revision: 1 } }) },
    { role: 'tool', tool_call_id: 'note', content: '{"kind":"read","data":{"workingNote":{"remaining":["superseded required work"]}}}' },
    { role: 'assistant', tool_calls: [{ id: 'new-note', type: 'function', function: { name: 'task.note', arguments: '{"remaining":[]}' } }] },
    { role: 'tool', tool_call_id: 'new-note', content: '{"kind":"read","data":{"workingNote":{"remaining":[]}}}' },
    { role: 'assistant', content: 'the old round has been consumed' }]
  const before = structuredClone(messages)
  expect(projectExecutionContext('mixed', messages, 1).messages).toEqual(before)
  const view = projectExecutionContext('mixed', messages, 1, 'bounded')
  expect(view.messages.slice(4)).toEqual(before.slice(4))
  expect(view.messages[3].content).toContain('run:mixed:3')
  expect(JSON.stringify(view.messages)).not.toContain('superseded required work')
  expect(view.messages[1].tool_calls).toBeUndefined()
  expect(view.messages[1].nativeResponses).toBeUndefined()
  expect(view.messages[2].content).toContain('actual-edit')
  expect(view.messages[2].content).toContain('run:mixed:2')
  expect(messages).toEqual(before)
})

it('turns historical continuity overlap into an exact readback source without losing original constraints', () => {
  const continuity = { workingNote: { decisions: [{ text: 'retain this old design' }], remaining: ['old remaining'] },
    contentSummary: 'old summary', completedOperations: [{ sourceId: 'run:prior:5', name: 'text.replace', status: 'applied' }] }
  const original: ModelChatMessage = { role: 'assistant', content: JSON.stringify({ sourceId: 'run:prior:6', text: 'Prior final result',
    continuity, notice: '历史索引，不是重新发送的附件或原文。' }) }
  const messages: ModelChatMessage[] = [{ role: 'user', content: 'Original constraint: retain blue' }, original,
    { role: 'user', content: 'Current task: edit title only' }]
  const view = projectExecutionContext('current', messages, messages.length, 'full', undefined, new Set([0, 1]))
  const projected = JSON.parse(String(view.messages[1].content))
  expect(projected).toMatchObject({ sourceId: 'run:prior:6', archivedContext: 'run:current:1', text: 'Prior final result',
    continuity: { sourceRunId: 'prior', workingNoteSource: { continuationRunId: 'prior' }, operationSources: [{ sourceId: 'run:prior:5' }] } })
  expect(projected.continuity).not.toHaveProperty('workingNote')
  expect(projected.continuity).not.toHaveProperty('contentSummary')
  expect(view.messages[0]).toEqual(messages[0])
  expect(view.messages[2]).toEqual(messages[2])
  const read = readContextMessage(messages[1], contextReadSchema.parse({ sourceId: projected.archivedContext }))
  expect(JSON.parse(read.data.text).continuity).toEqual(continuity)
})
