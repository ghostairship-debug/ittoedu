// @vitest-environment node
import { expect, it } from 'vitest'
import { projectCurrentToolResult } from '../../src/main/workbench/execution/ExecutionContextProjection'
import type { HtmlActionObservation } from '../../src/main/workbench/observation/HtmlActionService'
import { htmlActionModelMessage } from '../../src/main/workbench/observation/HtmlActionModelInput'

const sourceId = 'run:r:tool:click'
const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const url = 'courseware-editor://app/_observation/abc/content/index.html'
const rect = { x: 1.25, y: 83.625, width: 45.3125, height: 22 }
const frame = { frameId: 1, url, status: 'observed' as const, matchedElements: 5, returnedElements: 5, truncatedElements: 0 }
const observation: HtmlActionObservation = {
  source: 'isolated-html-preview', generation: 7, currentUrl: url, title: '记录', readyState: 'complete', pageIndex: 1, pageCount: 3,
  identity: { runId: 'r', documentId: 'doc', epoch: 'epoch', revision: 3, bindingVersion: 2, leaseId: 'lease', loadId: 'load', url },
  image: { resourceId: 'frame', mimeType: 'image/png', width: 750, height: 1440, byteLength: bytes.length },
  viewport: { width: 375, height: 720 }, structure: ['下一页', '反馈', '下一页'], diagnostics: ['可能遮挡'],
  errors: [{ level: 'warning', message: '字体未加载', source: url, line: 4 }],
  observationScope: { kind: 'visible-preview-frames', coordinateSpace: 'preview-viewport-css-pixels',
    frames: [frame, { ...frame, frameId: 2, url: url + '#sub', status: 'unavailable', reason: '超时' }] },
  actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified', targetRect: rect },
  elementsPage: { generation: 7, offset: 2, limit: 2, total: 5, query: '', nextCursor: 'more' },
  elements: [
    { handle: 'one', tag: 'button', role: '', editable: false, label: '下一页', text: '下一页', rect },
    { handle: 'two', tag: 'input', role: 'textbox', editable: true, label: '输入姓名', text: '', value: '李明', rect },
  ],
}

function project(data: object, name = 'html.click') {
  const tool = { callId: 'click', call: { name, input: {} }, result: { kind: 'read' as const, data } }
  const result = projectCurrentToolResult(tool, [tool], sourceId)
  return JSON.parse(JSON.stringify(result)).data
}

it('encodes only exact defaults on the HTML page, keeping cursor, roles, values, geometry and action evidence', () => {
  const before = structuredClone(observation)
  const raw = { ...observation, fullObservation: observation }
  const projected = project(raw)
  const { currentUrl, elements, observationScope, ...facts } = before
  expect(projected).toMatchObject({ ...facts, fullObservationSource: { sourceId, notice: expect.stringContaining('回执包含动作后的观察') } })
  expect(projected.elements[0]).toEqual({ handle: 'one', tag: 'button', text: '下一页', rect })
  expect(projected.elements[1]).toEqual(elements[1])
  expect(projected.currentUrl ?? projected.identity.url).toBe(currentUrl)
  expect(projected.observationScope.frames[1]).toEqual(observationScope!.frames[1])
  expect(JSON.stringify(projected)).not.toContain('fullObservation"')
  expect(raw.fullObservation).toEqual(before)
})

it('keeps a changed URL and failed action facts in a state observation and leaves explicit full detail intact', () => {
  const { image: _image, ...state } = observation
  const actionReceipt = { ...state.actionReceipt, application: 'unknown', observation: 'failed', reason: '没有回执' }
  const currentUrl = url + '#changed'
  const projected = project({ ...state, currentUrl, detail: 'state', actionReceipt })
  expect(projected).toMatchObject({ currentUrl, actionReceipt, fullObservationSource: { sourceId, notice: expect.stringContaining('未截图') } })
  expect(projected.fullObservationSource.notice).not.toContain('动作已应用')
  const full = { ...observation, elementsPage: { ...observation.elementsPage, detail: 'full' } }
  expect(project(full, 'html.observe')).toMatchObject(full)
})

it('pairs the unchanged frame with its receipt and version without repeating the preview URL', () => {
  const message = htmlActionModelMessage({ toolCallId: 'provider-call', toolName: 'html.click', target: observation.title,
    observation, bytes, detail: 'high' })
  expect(message.content).toEqual([
    { type: 'text', text: expect.stringMatching(/^工具 html\.click 后的真实画面。toolCallId=provider-call; resourceId=frame; revision=3; generation=7;/) },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'), detail: 'high' } },
  ])
  expect(JSON.stringify(message.content)).not.toContain(url)
})
