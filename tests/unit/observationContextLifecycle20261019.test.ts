// @vitest-environment node
import { expect, it } from 'vitest'
import { observationModelMessage, observationTextResult, retainCheckImages, retainedCheckImage,
  retireSupersededObservationMessages } from '../../src/main/workbench/execution/observationModelInput'
import type { ViewCheckReceipt } from '../../src/core/tools/ViewActionTools'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { contextReadSchema, readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
const capture = (revision: number, generation: number, text: string): ObservationResult => ({ source: 'isolated-published',
  identity: { documentId: 'document', epoch: 'epoch', revision, locationId: 'page', viewGeneration: `host-${revision}` },
  coverage: { width: 1, height: 1 }, generation, structure: [text], diagnostics: ['保留简化模型说明'],
  elements: [{ handle: `handle-${revision}-${generation}`, tag: 'button', role: '', label: '继续', text: '继续', editable: false,
    rect: { x: 0, y: 0, width: 1, height: 1 } }],
  image: { resourceId: `image-${revision}-${generation}`, mimeType: 'image/png', width: 1, height: 1, byteLength: bytes.byteLength } })
function round(callId: string, observation: ObservationResult): ModelChatMessage[] {
  const name = modelToolWireName('view.observe')
  return [{ role: 'assistant', content: null, tool_calls: [{ id: callId, type: 'function', function: { name, arguments: '{}' } }],
    nativeResponses: { output: [{ type: 'reasoning', encrypted_content: `signature-${callId}` }] } },
  { role: 'tool', tool_call_id: callId, content: JSON.stringify({ kind: 'read', data: observation }) },
  observationModelMessage({ toolCallId: callId, target: 'target', observation, bytes })]
}

it('keeps intermediate check images after release, without rereading the final frame or exposing pixels in text', async () => {
  const frame = (index: number): ToolResult => ({ kind: 'read', data: capture(1, index, '状态' + index) })
  const check: ViewCheckReceipt = { status: 'unverified', initial: frame(0), observationStep: 3,
    steps: [frame(1), frame(2), { kind: 'read' as const, data: { detail: 'state' } }, frame(3)]
      .map((result, index) => ({ index, tool: 'view.click', result })) }
  const result: ToolResult = { kind: 'read', data: { ...capture(1, 3, '状态3'), check } }
  const reads: string[] = []
  const retained = await retainCheckImages(result, async id => {
    reads.push(id)
    if (id === 'image-1-2') throw new Error('already released')
    return { bytes, mimeType: 'image/png' }
  })
  expect(reads).toEqual(['image-1-0', 'image-1-1', 'image-1-2'])
  const stored: ViewCheckReceipt = JSON.parse(JSON.stringify(retained)).data.check
  const original = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
  expect(retainedCheckImage(stored, 'image-1-0')).toBe(original)
  expect(retainedCheckImage(stored, 'image-1-1')).toBe(original)
  expect(retainedCheckImage(stored, 'image-1-2')).toBeUndefined()
  expect(retainedCheckImage(stored, 'image-1-3')).toBeUndefined()
  expect(observationTextResult(retained)).toEqual(result)
  expect(JSON.stringify(result)).not.toContain('base64')
})

it('retires consumed pixels and controls when the actual document advances before another capture', () => {
  const first = round('seen', capture(1, 2, '第一版'))
  const messages: ModelChatMessage[] = [...first, { role: 'assistant', content: '改好了' }]
  const current = { documentId: 'document', epoch: 'epoch', revision: 2 }
  const project = (doc: typeof current, start = first.length) =>
    retireSupersededObservationMessages('run', messages, start, [doc])
  expect(project({ ...current, documentId: 'other' })).toEqual(messages)
  expect(project({ ...current, revision: 1 })).toEqual(messages)
  expect(project(current, 0)).toEqual(messages) // New, unconsumed images still reach their first turn.
  const after = project(current)
  expect(JSON.parse(String(after[1].content)).data).toMatchObject({
    observationStatus: 'historical', archivedContext: 'run:run:1', diagnostics: ['保留简化模型说明'],
  })
  expect(JSON.stringify(after)).not.toMatch(/handle-1-2|data:image\/png/)
  expect(JSON.stringify(after[2])).toContain('sourceId=run:run:2, imageIndexes=[0]')
  expect(JSON.stringify(first)).toContain('data:image/png')
  expect(project({ ...current, epoch: 'newer', revision: 0 })).toEqual(after)
  const fresh = round('new-page', capture(2, 1, '第二版'))
  expect(retireSupersededObservationMessages('run', [...messages, ...fresh], messages.length, [current]).slice(-3)).toEqual(fresh)
})

it('retires revision and generation authority while current controls, unique feedback, original pixels and native records remain readable', () => {
  const old = capture(1, 1, '预测结果：第一次失败'), current = capture(1, 2, '当前结果：42')
  const messages = [...round('old', old), ...round('current', current)]
  const original = structuredClone(messages)
  const projected = retireSupersededObservationMessages('run', messages, 3)
  const history = JSON.parse(String(projected[1]!.content)).data
  expect(history).toMatchObject({ observationStatus: 'historical', archivedContext: 'run:run:1', historicalText: ['预测结果：第一次失败'] })
  expect(JSON.stringify(projected.slice(0, 3))).not.toContain('handle-1-1')
  expect(JSON.stringify(projected[2])).not.toContain('data:image/png;base64')
  expect(JSON.stringify(projected[2])).toContain('sourceId=run:run:2, imageIndexes=[0]')
  expect(projected.slice(3)).toEqual(messages.slice(3))
  expect(projected[0]).toBe(messages[0])
  expect(messages).toEqual(original)
  const image = readContextMessage(messages[2]!, contextReadSchema.parse({ sourceId: 'run:run:2', imageIndexes: [0] }))
  expect(image.modelMessage?.content).toEqual(expect.arrayContaining([{ type: 'image_url', image_url: {
    url: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`, detail: 'auto' } }]))
  expect(readContextMessage(messages[1]!, contextReadSchema.parse({ sourceId: 'run:run:1' })).data.text).toContain('handle-1-1')

  const replayed = retireSupersededObservationMessages('run', [...messages, ...round('replayed-old-operation', old)])
  expect(JSON.parse(String(replayed[7]!.content)).data).toMatchObject({ observationStatus: 'historical',
    supersededBy: { toolCallId: 'current', generation: 2 } })
  expect(replayed[4]).toBe(messages[4])
  expect(JSON.stringify(replayed.slice(6))).not.toContain('handle-1-1')

  const secondPage = { ...current, elements: [{ ...current.elements![0]!, handle: 'same-capture-page-2', label: '第2页控件' }] }
  const pages = [...round('page-1', current), ...round('page-2', secondPage)]
  expect(retireSupersededObservationMessages('run', pages)).toEqual(pages)

  const latest = [...messages, ...round('new-revision', capture(2, 1, '修订后：准备继续'))]
  const revisionView = retireSupersededObservationMessages('run', latest, 6)
  expect(revisionView.slice(0, 3)).toEqual(projected.slice(0, 3)) // A third observation does not rewrite the already retired prefix.
  const retired = JSON.parse(String(revisionView[4]!.content)).data
  expect(retired).not.toHaveProperty('structure')
  expect(retired).not.toHaveProperty('elements')
  expect(retired).not.toHaveProperty('historicalText')
  expect(retired.diagnostics).toEqual(current.diagnostics)
  expect(revisionView.slice(6)).toEqual(latest.slice(6))
})

it('keeps each HTML state transition and receipt but exposes only the last live controls in one response', () => {
  const calls = ['first', 'second'].map(id => ({ id, type: 'function', function: { name: modelToolWireName('html.click'), arguments: '{}' } }))
  const messages: ModelChatMessage[] = [{ role: 'assistant', content: null, tool_calls: calls }]
  for (const [index, call] of calls.entries()) {
    const state = capture(1, index + 1, index ? '全部完成' : '还差一件')
    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ kind: 'read', data: {
      ...state, source: 'live-html-preview', identity: { ...state.identity, loadId: 'current', url: 'preview://page' }, image: undefined,
      currentUrl: 'preview://page', observationScope: { frames: [{ status: 'observed' }] },
      fullObservationSource: { sourceId: 'full-' + call.id, notice: '用当前画面判断' },
      actionReceipt: { operationId: call.id, application: 'applied' },
    } }) })
  }
  const projected = retireSupersededObservationMessages('run', messages, 0)
  const previous = JSON.parse(String(projected[1]!.content)).data
  expect(previous).toMatchObject({ historicalText: ['还差一件'], actionReceipt: { operationId: 'first', application: 'applied' } })
  expect(previous).not.toHaveProperty('elements')
  expect(previous.supersededBy).toEqual({ toolCallId: 'second', generation: 2 })
  expect(previous.fullObservationSource).toEqual({ sourceId: 'full-first' })
  expect(previous).not.toHaveProperty('currentUrl')
  expect(previous).not.toHaveProperty('observationScope')
  expect(projected[2]).toBe(messages[2])
  expect(String(messages[1]!.content)).toContain('handle-1-1')
  // A later edit in this same round can invalidate controls, but the model
  // has not yet received the outcome of either action.
  const advanced = retireSupersededObservationMessages('run', messages, 0, [
    { documentId: 'document', epoch: 'epoch', revision: 2 },
  ])
  expect(JSON.parse(String(advanced[2].content)).data).toMatchObject({
    historicalText: ['全部完成'], observationStatus: 'historical', actionReceipt: { operationId: 'second', application: 'applied' },
  })
  expect(JSON.stringify(advanced)).not.toContain('handle-1-')
  const changed = JSON.parse(String(messages[2]!.content))
  changed.data.observationScope.frames = []
  const different = retireSupersededObservationMessages('run', [...messages.slice(0, 2),
    { ...messages[2]!, content: JSON.stringify(changed) }], 0)
  expect(JSON.parse(String(different[1]!.content)).data.observationScope.frames).toEqual([{ status: 'observed' }])
})

it('does not use failed, unknown or ordinary authored reads as a successor or rewrite explicitly reread historical images', () => {
  const first = round('first', capture(1, 1, '结果待确认'))
  const ordinary = round('ordinary', capture(2, 1, '普通文件内容'))
  ordinary[0] = { role: 'assistant', tool_calls: [{ id: 'ordinary', type: 'function', function: { name: 'file.read', arguments: '{}' } }] }
  const unknown = round('unknown', capture(2, 2, '未知动作'))
  unknown[1] = { role: 'tool', tool_call_id: 'unknown', content: JSON.stringify({ kind: 'read', data: { ...capture(2, 2, '未知动作'), status: 'unknown' } }) }
  const messages = [...first, ...ordinary.slice(0, 2), ...unknown.slice(0, 2)]
  expect(retireSupersededObservationMessages('run', messages)).toEqual(messages)
  const historical = readContextMessage(first[2]!, contextReadSchema.parse({ sourceId: 'run:run:2', imageIndexes: [0] })).modelMessage!
  const later = [...first, ...round('later', capture(2, 1, '当前结果')), historical]
  expect(retireSupersededObservationMessages('run', later).at(-1)).toBe(historical)
})
