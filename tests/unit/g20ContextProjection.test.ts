// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'
import { contextMessageId, contextSourceIndex, projectExecutionContext, initialHistorySources, ContextProjectionMetadata, projectCurrentToolResult } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { contextReadSchema, readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { CHATGPT_RESPONSES_BASE_URL, serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
const pixels = (id: number) => `data:image/png;base64,${Buffer.from(`purpose-created-image-${id}`).toString('base64')}`
const picture = (id: number): ModelChatMessage => ({ role: 'user', content: [{ type: 'text', text: `capture ${id}` }, { type: 'image_url', image_url: { url: pixels(id) } }] })
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

it('keeps working pixels available, then references only the archived HTML overview and its original', () => {
  function round(id: string, name: string, detail = 'overview'): ModelChatMessage[] {
    return [{ role: 'assistant', content: '历史'.repeat(4500), tool_calls: [{ id, type: 'function',
      function: { name: modelToolWireName(name), arguments: JSON.stringify({ detail }) } }] },
    { role: 'tool', tool_call_id: id, content: '{"kind":"read","data":{}}' }]
  }
  const frame: ModelChatMessage = { role: 'user', content: [
    { type: 'text', text: '工具 html.observe 后的真实画面。toolCallId=one; resourceId=png;' },
    { type: 'image_url', image_url: { url: pixels(1) } }] }
  const messages: ModelChatMessage[] = [picture(0), ...round('one', 'html.observe'), frame]
  const current = (tools = [{ name: 'context.read' }]) => projectExecutionContext('run', messages, 1,
    2, undefined, undefined, undefined, undefined, [], { tools })
  expect(current().archivedOverviews.size).toBe(0)
  messages.push(...round('two', 'file.save'))
  expect(current().archivedOverviews.size).toBe(0)
  expect(JSON.stringify(current().messages[3])).toContain(pixels(1))
  messages.push(...round('three', 'file.read'))
  expect(current([]).archivedOverviews.size).toBe(0)
  const delivery = current()
  expect(delivery.messages[0]).toEqual(messages[0])
  expect([...delivery.archivedOverviews]).toEqual(['run:run:3'])
  const original = readContextMessage(messages[3]!, contextReadSchema.parse({ sourceId: 'run:run:3', imageIndexes: [0] }))
  expect(JSON.stringify(original.modelMessage)).toContain(pixels(1))
  messages.splice(1, 2, ...round('one', 'html.observe', 'full'))
  expect(current().archivedOverviews.size).toBe(0)
  messages.splice(1, 2, ...round('other', 'html.observe'))
  expect(current().archivedOverviews.size).toBe(0)
})

it('keeps a complete source available across unrelated operations until its own commit or context pressure', () => {
  const messages: ModelChatMessage[] = []
  const pair = (name: string, data: object) => {
    const id = String(messages.length)
    messages.push({ role: 'assistant', content: '', tool_calls: [{ type: 'function', id,
      function: { name: modelToolWireName(name), arguments: '{}' } }] },
    { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data }) })
  }
  const path = 'roots/page.program/guide.js', receipt = { documentId: 'a' }
  pair('project.read', { type: 'source', path, documentId: 'a', revision: 8, basis: 'current',
    programMember: { path: 'guide.js' }, complete: true, content: 'x'.repeat(10000) })
  pair('project.apply', { receipt, path: 'workbooks/source.xlsx', commit: 'committed' })
  pair('project.apply', { receipt: { documentId: 'b' }, path, commit: 'committed' })
  pair('project.apply', { receipt, path, commit: 'rejected' })
  const full = projectExecutionContext('r', messages, 0)
  expect(full.messages[1]).toBe(messages[1])
  expect(full.sourceExcerpts.get(1)?.content).toContain('archivedContext')
  expect(projectExecutionContext('r', messages, 0, 0, 2000).messages[1]?.content).not.toBe(messages[1]?.content)
  pair('project.apply', { receipt, path, commit: 'committed' })
  expect(projectExecutionContext('r', messages, 0).messages[1]?.content).toContain('archivedContext')
  messages.splice(-2)
  pair('project.apply', { receipt, targets: [{ path, commit: 'committed' }] })
  expect(projectExecutionContext('r', messages, 0).messages[1]?.content).toContain('archivedContext')
  messages.splice(-2)
  const callId = 'apply:ptc:2'
  pair('programmatic.execute', { read: { callId: 'apply' }, children: [{ callId, name: 'project.apply' }],
    value: { receipt, path, commit: 'committed' } })
  expect(projectExecutionContext('r', messages, 0).messages[1]).toBe(messages[1])
  const submitted = projectExecutionContext('r', messages, 0, 2, undefined, undefined, undefined, undefined,
    [{ callId, call: { name: 'project.apply', input: {} }, result: { kind: 'read', data: {
      receipt, commit: 'committed', insertedIds: [], operations: [{ kind: 'read', data: { path, commit: 'committed' } }],
    } } }])
  expect(submitted.messages[1]?.content).toContain('archivedContext')
})

it('projects catalog discovery as a source-backed delta while retaining current outcomes and full original receipts', () => {
  const available = [
    { family: 'layout', description: '布局合同与真实工具。'.repeat(80), count: 12 },
    { family: 'jobs', description: '独立协作及实际作业状态。'.repeat(80), count: 8 },
  ]
  const first = { callId: 'first', call: { name: 'tools.load', input: { names: ['object.layout', 'not.a.tool'] } },
    result: { kind: 'read' as const, data: { loaded: [], tools: [{ name: 'object.layout' }],
      unavailable: [{ name: 'not.a.tool', code: 'unknown-tool' }], available } } }
  const repeat = { ...structuredClone(first), callId: 'repeat' }
  const changed = { callId: 'changed', call: { name: 'tools.load', input: { families: ['layout'], names: ['delegate.agent'] } },
    result: { kind: 'read' as const, data: { loaded: ['layout'], tools: [],
      unavailable: [{ name: 'delegate.agent', code: 'service-unavailable' }],
      available: [{ ...available[0]!, description: '更新后的实际布局合同', count: 13 }] } } }
  const records = [first, repeat, changed], originals = structuredClone(records)
  const project = (tool: typeof records[number]) => projectCurrentToolResult(tool, records, `run:r:tool:${tool.callId}`)!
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
])('guides reuse only for the completed after-action observation ($application, $observation, $goal)', ({ reuse, ...facts }) => {
  const actionReceipt = { dispatch: 'dispatched', ...facts }
  const tool = { callId: 'click', call: { name: 'view.click', input: { handle: 'button' } },
    result: { kind: 'read' as const, data: { actionReceipt, structure: ['灯塔已点亮'] } } }
  const sourceId = 'run:r:tool:click'
  const before = structuredClone(tool.result)
  const projected = projectCurrentToolResult(tool, [tool], sourceId)
  expect(projected).toMatchObject({ kind: 'read', data: { actionReceipt, structure: ['灯塔已点亮'],
    fullObservationSource: { sourceId } } })
  expect(JSON.stringify(projected).includes('回执包含动作后的观察')).toBe(reuse)
  expect(tool.result).toEqual(before)
})

it('reuses immutable receipt and image metadata without retaining old projection policy', () => {
  const urls = [0, 1, 2].map(index => `data:image/png;base64,${String(index).repeat(30_000)}`)
  const receipt = JSON.stringify({ kind: 'read', data: { text: 'old result'.repeat(5000) } })
  const messages: ModelChatMessage[] = [{ role: 'user', content: urls.map(url => ({ type: 'image_url', image_url: { url } })) },
    { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'project.read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'read', content: receipt }, { role: 'assistant', content: 'next round' }]
  const expected = projectExecutionContext('run', messages, 1, 0)
  const metadata = new ContextProjectionMetadata(), parse = vi.spyOn(JSON, 'parse'), byteLength = vi.spyOn(Buffer, 'byteLength')
  try {
    expect(projectExecutionContext('run', messages, 1, 0, undefined, new Set(), new Set(), metadata)).toEqual(expected)
    expect(projectExecutionContext('run', messages, 1, 0, undefined, new Set(), new Set(), metadata)).toEqual(expected)
    expect(parse.mock.calls.filter(([value]) => value === receipt)).toHaveLength(1)
    for (const url of urls) expect(byteLength.mock.calls.filter(([value]) => value === url)).toHaveLength(1)
    // A changed policy still projects the original receipt at the new limit.
    const smaller = projectExecutionContext('run', messages, 1, 0, 2000, new Set(), new Set(), metadata)
    expect(smaller).toEqual(projectExecutionContext('run', messages, 1, 0, 2000))
    expect(smaller.messages[2]).not.toEqual(expected.messages[2])
    const changedReceipt = JSON.stringify({ kind: 'read', data: { text: 'new result'.repeat(5000) } })
    const changed = [...messages]; changed[2] = { ...messages[2]!, content: changedReceipt }
    expect(projectExecutionContext('run', changed, 1, 0, undefined, new Set(), new Set(), metadata))
      .toEqual(projectExecutionContext('run', changed, 1, 0))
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

it('retires old native source and its call/output together in the actual wire, keeping recent native items and steering intact', () => {
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'local', revision: 1, provider: 'openai',
    protocol: 'chatgpt-responses', baseURL: CHATGPT_RESPONSES_BASE_URL, accountId: 'local',
    auth: { kind: 'oauth', credentialRef: 'local' }, billing: { kind: 'subscription' },
    capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'supported' } } }
  const messages: ModelChatMessage[] = [{ role: 'system', content: '固定目标与授权' }, { role: 'user', content: '原目标' }]
  for (const id of ['old', 'recent-one', 'recent-two']) {
    const name = modelToolWireName('project.apply'), args = JSON.stringify({ target: 'current', content: `${id}-source-` + '源码'.repeat(6000) })
    messages.push({ role: 'assistant', content: '沿原设计推进', tool_calls: [{ id, type: 'function', function: { name, arguments: args } }],
      nativeResponses: { protocol: 'chatgpt-responses', responseId: id, output: [
        { type: 'reasoning', id: `${id}-reason`, encrypted_content: `${id}-signature` },
        { type: 'function_call', call_id: id, name, arguments: args },
      ] } }, { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data: { status: 'applied', revision: 1 } }) })
  }
  messages.push({ role: 'user', content: '人工调整：保留我新改的标题' })
  const before = structuredClone(messages), view = projectExecutionContext('r', messages, 2)
  const wire = serializeChatGPTResponsesRequest({ selection, messages: view.messages }), input = JSON.parse(wire).input as Record<string, unknown>[]
  expect(wire).not.toContain('old-source-')
  expect(wire).not.toContain('old-signature')
  expect(input.filter(item => item.type === 'function_call').map(item => item.call_id)).toEqual(['recent-one', 'recent-two'])
  expect(input.filter(item => item.type === 'function_call_output').map(item => item.call_id)).toEqual(['recent-one', 'recent-two'])
  expect(view.messages.slice(4)).toEqual(messages.slice(4))
  expect(view.messages.slice(0, 2)).toEqual(messages.slice(0, 2))
  expect(wire).toContain('人工调整：保留我新改的标题')
  expect(readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: 'run:r:2', maxChars: 20000 })).data.text).toContain('old-source-')
  expect(messages).toEqual(before)
  // An incomplete old round cannot be retired: no invented successful output.
  const incomplete = messages.filter(message => message.tool_call_id !== 'old')
  expect(projectExecutionContext('r', incomplete, 2).messages[2]).toEqual(incomplete[2])
})

it('M26 old images leave only the working view while originals, first input and latest two captures remain exact', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'frozen scope' }, picture(0), picture(1), picture(2), picture(3), picture(4)]
  const original = hash(messages), result = projectExecutionContext('run-one', messages, 2)
  expect(hash(messages)).toBe(original)
  expect(result.messages.slice(0, 2)).toEqual(messages.slice(0, 2))
  expect(result.messages.slice(-2)).toEqual(messages.slice(-2))
  expect(JSON.stringify(result.messages[2])).not.toContain(pixels(1))
  expect(JSON.stringify(result.messages[2])).toContain(contextMessageId('run-one', 2))
  expect(result.imagesArchived).toBe(2)
  expect(result.encodedImageBytesRemoved).toBe(Buffer.byteLength(pixels(1)) + Buffer.byteLength(pixels(2)))
  const fetched = readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: contextMessageId('run-one', 2), imageIndexes: [0] }))
  expect(fetched.data).toMatchObject({ imagesPrepared: 1, images: [{ index: 0, available: true }] })
  expect(fetched.modelMessage?.content).toEqual(expect.arrayContaining([{ type: 'image_url', image_url: { url: pixels(1) } }]))
})


it('M26 archives complete large old rounds while recent pairs and original message indexes remain readable', () => {
  const messages: ModelChatMessage[] = [{ role: 'system', content: 'permission is unchanged' }]
  for (let i = 0; i < 3; i++) messages.push({ role: 'assistant', tool_calls: [{ id: `call-${i}`, type: 'function', function: { name: 'file.read', arguments: JSON.stringify({ data: `${i}`.repeat(9000) }) } }] },
    { role: 'tool', tool_call_id: `call-${i}`, content: JSON.stringify({ kind: 'read', text: '中文'.repeat(9000) }) })
  const original = hash(messages), view = projectExecutionContext('r', messages, 1)
  expect(hash(messages)).toBe(original)
  expect(view.messages.map(message => message.role)).toEqual(['system', 'assistant', 'assistant', 'assistant', 'tool', 'assistant', 'tool'])
  expect(view.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)).toEqual(['call-1', 'call-2'])
  expect(view.messages[1]!.tool_calls).toBeUndefined()
  expect(view.messages[1]!.content).toContain('run:r:1')
  expect(JSON.stringify(view.messages[1])).not.toContain('archivedArguments')
  expect(view.messages[3]).toEqual(messages[3])
  expect(view.messages[5]).toEqual(messages[5])
  for (const index of [4, 6]) {
    expect(view.messages[index].tool_call_id).toBe(messages[index].tool_call_id)
    expect(JSON.parse(String(view.messages[index].content)).modelDelivery).toMatchObject({ complete: false, sourceId: `run:r:${index}` })
  }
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
      const view = projectExecutionContext('r', messages, 0, 0)
      expect(view.messages[0]).toEqual(messages[0])
      expect(JSON.parse(view.messages[1]!.content as string).receipt).toMatchObject(fact)
    }
  }
  const ordinaryRead: ModelChatMessage[] = [
    { role: 'assistant', tool_calls: [{ id: 'read', type: 'function', function: { name: 'file.read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'read', content: JSON.stringify({ kind: 'read', data: apply, padding: 'x'.repeat(9000) }) },
    { role: 'assistant', content: 'The receipt has been consumed' },
  ]
  expect(JSON.parse(projectExecutionContext('r', ordinaryRead, 0, 0).messages[1]!.content as string).receipt).not.toHaveProperty('commit')
})

it('sends a newly requested six-image batch once, then retains individual recent pictures rather than two whole batches', () => {
  const first: ModelChatMessage = { role: 'system', content: 'scope' }
  const batch: ModelChatMessage = { role: 'user', content: Array.from({ length: 6 }, (_, i) => ({ type: 'image_url', image_url: { url: pixels(i) } })) }
  const request: ModelChatMessage = { role: 'assistant', content: null, tool_calls: [{ id: 'observe', type: 'function', function: { name: 'view.observe', arguments: '{}' } }] }
  const result: ModelChatMessage = { role: 'tool', tool_call_id: 'observe', content: '{}' }
  const pending = [first, request, result, batch], original = hash(pending)
  expect(projectExecutionContext('r', pending, 1).messages.at(-1)).toEqual(batch)
  const later = [...pending, { role: 'assistant', content: 'observed' } as ModelChatMessage]
  const projected = projectExecutionContext('r', later, 1)
  const parts = projected.messages[3]!.content as { type: string }[]
  expect(parts.filter(part => part.type === 'image_url')).toHaveLength(2)
  expect(projected.imagesArchived).toBe(4)
  expect(JSON.stringify(parts[0])).toContain('imageIndexes=[0]')
  expect(hash(pending)).toBe(original)
  const reread = readContextMessage(batch, contextReadSchema.parse({ sourceId: 'run:r:3', imageIndexes: [0, 1, 2, 3, 4, 5] }))
  expect(reread.data.imagesPrepared).toBe(6)
})


it('sends every explicit initial image on the first model turn and archives older initial pixels only after acknowledgement', () => {
  const initial: ModelChatMessage[] = [{ role: 'system', content: 'fixed scope' }, { role: 'user', content:
    Array.from({ length: 6 }, (_, i) => ({ type: 'image_url', image_url: { url: pixels(i) } })) }]
  expect(projectExecutionContext('initial', initial, 2).messages).toEqual(initial)
  const messages = [...initial, { role: 'assistant', content: '已观察六张图' } as ModelChatMessage]
  const before = hash(messages), next = projectExecutionContext('initial', messages, 2)
  expect(next.imagesArchived).toBe(4)
  expect(JSON.stringify(next.messages)).not.toContain(pixels(0))
  expect(hash(messages)).toBe(before)
  const reread = readContextMessage(initial[1]!, contextReadSchema.parse({ sourceId: 'run:initial:1', imageIndexes: [0, 1] }))
  expect(reread.data.imagesPrepared).toBe(2)
})

it('archives only superseded HTML snapshots while current native rounds, latest handles, failures and original sources stay complete', () => {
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
  // A consumed observation cannot pin all later rounds; only the newest producing round is protected.
  const view = projectExecutionContext('r', messages, 1, 0, 300)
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
  const original = structuredClone(messages), view = projectExecutionContext('long', messages, 2, 0, 800)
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
  const original = structuredClone(messages), view = projectExecutionContext('history', messages, messages.length, 2, undefined, historical)
  expect(view.messages[1].tool_calls).toBeUndefined()
  expect(view.messages[1].nativeResponses).toBeUndefined()
  expect(view.messages[1].content).toContain('run:history:1')
  expect(view.messages.slice(3)).toEqual(messages.slice(3))
  expect(messages).toEqual(original)
})

it('retires consumed note snapshots into source references without rewriting the current signed tool round', () => {
  const messages: ModelChatMessage[] = [{ role: 'user', content: 'Keep the original constraints' }]
  for (const [id, remaining] of [['old-note', 'old required item'], ['latest-note', 'current item']] as const) {
    const argumentsText = JSON.stringify({ remaining: [remaining] })
    messages.push({ role: 'assistant', tool_calls: [{ id, type: 'function', function: { name: 'task.note', arguments: argumentsText } }],
      nativeResponses: { protocol: 'chatgpt-responses', responseId: id, output: [{ type: 'function_call', call_id: id, name: 'task.note', arguments: argumentsText }] } },
      { role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'read', data: { workingNote: { remaining: [remaining] } } }) })
  }
  messages.push({ role: 'assistant', content: 'The host currentWork is the current advisory record' })
  const original = structuredClone(messages), view = projectExecutionContext('notes', messages, 1)
  expect(JSON.stringify(view.messages)).not.toContain('old required item')
  expect(JSON.stringify(view.messages)).toContain('current item') // Latest receipt is the one current note source.
  expect(view.messages[1].tool_calls).toBeUndefined()
  expect(view.messages[3]).toEqual(messages[3])
  expect(view.messages[2].content).toContain('run:notes:2')
  expect(view.messages[0]).toEqual(messages[0])
  expect(messages).toEqual(original)
})


it('retires a consumed mixed note round legally and keeps its formal operation receipt readable', () => {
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
  const before = structuredClone(messages), view = projectExecutionContext('mixed', messages, 1)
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
  const view = projectExecutionContext('current', messages, messages.length, 2, undefined, new Set([0, 1]))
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
