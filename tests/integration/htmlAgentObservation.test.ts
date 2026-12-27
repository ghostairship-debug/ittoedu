// @vitest-environment node
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020.js'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { executeViewCheck, viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { projectCurrentToolResult } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { pageEntry } from '../../src/main/workbench/execution/htmlCreation'
import { retireSupersededObservationMessages } from '../../src/main/workbench/execution/observationModelInput'
import { managedHtmlOverview, managedObservationResult } from '../../src/main/workbench/external/managedToolDelivery'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

const doc = { documentId: 'page', epoch: 'edition', revision: 1 }
const lease = { ...doc, bindingVersion: 1, loadId: 'load', leaseId: 'lease', url: 'about:blank' }
const sourceId = 'run:r:tool:observe'
const builtin = (data: object, detail = 'state') => projectCurrentToolResult({
  callId: 'observe', call: { name: 'view.observe', input: { detail } }, result: { kind: 'read', data },
}, [], sourceId)

it('reports a real wrong center hit in a state-only observation even after many clipped buttons', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.setContent(`<style>button{width:120px;height:40px}
      aside{width:26px;overflow:hidden} #front{position:absolute;left:25px;top:365px}</style>
      <aside>${'<button>Clipped</button>'.repeat(9)}</aside>
      <button id="back">Back</button><button id="front">Next</button>
      <script>document.onclick = e => document.title = e.target.id</script>`)
    const context = { lease, tabId: 'tab', webContentsId: 1, bindingPath: 'index.html' }
    const service = new HtmlActionService({ images: new ObservationImageStore(),
      preview: { automationContext: async () => context, automationContextForDocument: async () => context },
      frames: { frameToken: async () => 'frame',
        observe: async () => await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState,
        capture: async () => { throw new Error('unexpected screenshot') },
        act: async () => { throw new Error('observation must not click') },
        navigate: async () => {}, onDiagnostic: () => () => {} } })
    try {
      const state = await service.executeDocumentAction('r', doc, { name: 'html.observe', input: { detail: 'state' } })
      if (!('elements' in state)) throw new Error('missing controls')
      const handle = state.elements[0]!.handle
      expect(service.viewActionElements('r', handle, { width: 390, height: 844 })).toBeDefined()
      expect(service.viewActionElements('r', handle, { width: 390, height: 845 })).toBeUndefined()
      const projected = JSON.parse(JSON.stringify(builtin(state))).data
      expect(projected.image).toBeUndefined()
      expect(projected.observationIssues).toContainEqual({ kind: 'control-center-hit-other', target: 'Back', hitTarget: 'Next',
        blocker: { tag: 'button', id: 'front', className: '', rect: await page.locator('#front').boundingBox() } })
      expect(await page.title()).toBe('')
      const back = await page.locator('#back').boundingBox()
      await page.mouse.click(back!.x + back!.width / 2, back!.y + back!.height / 2)
      expect(await page.title()).toBe('front')
    } finally { service.dispose() }
  } finally { await browser.close() }
})

it('continues after an exact new reading on the same page and stops before repeating an unchanged one', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(`<button onclick="total.textContent='3 / 3'">推进</button><output id="total">2 / 3</output>
      <button onclick="clock.textContent='12:30'">查看</button><span id="clock" role="timer">12:29</span>
      <script>document.onclick = e => { if (e.isTrusted) document.title += e.target.textContent }</script>`)
    const context = { lease, tabId: 'tab', webContentsId: 1, bindingPath: 'index.html' }
    let samples = 0
    const service = new HtmlActionService({ images: new ObservationImageStore(),
      preview: { automationContext: async () => context, automationContextForDocument: async () => context },
      frames: { frameToken: async () => 'frame',
        observe: async () => {
          samples++
          return await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
        },
        capture: async () => { throw new Error('unexpected screenshot') },
        act: async (_, __, input) => {
          const hit = await page.evaluate(htmlActionScript(input)) as HtmlPageActionResult
          if (!hit.applied || !hit.point) throw new Error('missing hit point')
          await page.mouse.click(hit.point.x, hit.point.y)
          return { ...hit, trustedInputDispatched: true }
        },
        navigate: async () => {}, onDiagnostic: () => () => {} } })
    try {
      const advance = { action: 'click' as const, target: { label: '推进' }, expect: { text: '3 / 3' } }
      const read = { action: 'click' as const, target: { label: '查看' }, expect: { text: '12:30' } }
      const check = (run: string) => executeViewCheck({ detail: 'state', steps: [advance, read] },
        async () => ({ kind: 'read', data: await service.executeDocumentAction('r', doc, { name: 'html.observe', input: { detail: 'state' } }) }),
        async (i, _, input) => ({ kind: 'read', data: await service.executeDocumentAction('r', doc,
          { name: 'html.click', input, operationId: run + i }) }), () => null)
      expect(await check('first')).toMatchObject({ data: { identity: doc,
        actionReceipt: { application: 'applied', trustedInputDispatched: true, goal: 'unverified' },
        check: { status: 'passed', appliedSteps: [0, 1], matchedSteps: [0, 1] } } })
      expect(samples).toBe(3)
      expect(await check('second')).toMatchObject({ data: { identity: doc,
        check: { status: 'unverified', appliedSteps: [0], matchedSteps: [],
          steps: [{ expectation: { reason: 'already-matched' } }] } } })
      expect(await page.title()).toBe('推进查看推进')
    } finally { service.dispose() }
  } finally { await browser.close() }
})

function state(generation = 1) {
  const rect = { x: 1.25, y: 12.8125, width: 52.98, height: 18 }
  const elements = Array.from({ length: 120 }, (_, i) => ({
    handle: `e-${generation}-${i}`, tag: 'button', role: '', editable: false, label: '同名选项第一个场次详细信息', text: '同名选项第一个场次详细信息',
    rect: { ...rect, y: rect.y + i * 20 },
    ...(i === 119 && { tag: 'input', label: '作者', role: 'textbox', editable: true, text: '', value: '编辑' + generation }),
  }))
  return { elements, generation, identity: { ...lease, runId: 'r' }, currentUrl: lease.url, source: 'isolated-html-preview',
    structure: ['同名选项', '独立反馈', '同名选项'], diagnostics: ['未截屏'], detail: 'state',
    elementsPage: { query: '', offset: 0, limit: 120, total: 130, nextCursor: 'continue', generation } }
}

it('bounds both current views and keeps raw addresses, reading order and feedback on retirement', () => {
  const first = state(), raw = { kind: 'read' as const, data: { ...first, fullObservation: first } }
  const name = 'view.observe'
  const ordinary = modelToolResult(name, raw)
  expect(ordinary).toHaveProperty('modelDelivery')
  const acp = managedObservationResult(name, raw, 'ticket', 'state')
  const projected = builtin(raw.data)
  for (const receipt of [acp, projected]) {
    expect(receipt).not.toHaveProperty('modelDelivery')
    const data = JSON.parse(JSON.stringify(receipt)).data
    expect(data).not.toHaveProperty('fullObservation')
    expect(data).toMatchObject({ structure: first.structure, elementsPage: first.elementsPage })
    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThanOrEqual(6144)
    expect(data.window).toMatchObject({ partial: true, total: 130 })
    expect(data.elements.length).toBeLessThan(first.elements.length)
    expect(data.elements.at(-1)).toMatchObject({ handle: 'e-1-119', label: '作者', value: '编辑1' })
    for (const item of data.elements) expect(first.elements.find(element => element.handle === item.handle)).toMatchObject(item)
  }
  expect(acp).toMatchObject({ data: { fullObservationSource: {
    read: { tool: 'file.read', input: { source: 'operation', ticket: 'ticket', keys: ['data'] } },
  } } })
  expect(projected).toMatchObject({ data: { fullObservationSource: { sourceId } } })
  expect(managedHtmlOverview('operation.read', raw)).toBeUndefined()
  const huge = { ...first, structure: ['x'.repeat(30000)] }
  expect(builtin(huge)).toMatchObject({ data: { fullObservationSource: { sourceId }, window: { partial: true } } })
  expect(builtin(huge)).not.toHaveProperty('data.elementColumns')
  expect(builtin(first, 'high')).toHaveProperty('modelDelivery')
  const { identity, ...rest } = first
  expect(builtin({ ...rest, identity }, 'high')).toHaveProperty('data.identity', identity)
  expect(builtin(first, 'full')).toHaveProperty('modelDelivery')
  const messages = [first, state(2)].flatMap((item, index): ModelChatMessage[] => [
    { role: 'assistant', content: null, tool_calls: [{ id: String(index), type: 'function', function: { name, arguments: '{}' } }] },
    { role: 'tool', tool_call_id: String(index), content: JSON.stringify(builtin(item)) },
  ])
  const retired = retireSupersededObservationMessages('r', messages)
  expect(JSON.parse(String(retired[1]!.content)).data).toMatchObject({ historicalElements: [{ label: '作者', value: '编辑1' }] })
  expect(retired[1]!.content).not.toContain(first.elements[0]!.handle)
  expect(retired[3]).toEqual(messages[3])
  const partial = JSON.parse(String(messages[1]!.content))
  delete partial.data.structure
  partial.data.partial = true
  messages[1] = { ...messages[1]!, content: JSON.stringify(partial) }
  const sparse = retireSupersededObservationMessages('r', messages)
  expect(JSON.parse(String(sparse[1]!.content)).data.observationStatus).toBe('historical')
})

it('prioritizes the inspected stack, source locations and gaps in both model views and retires its handles', () => {
  const point = { x: 20, y: 32.5 }, first = state(), name = 'view.observe'
  const span = { label: 'onclick', line: 7, from: 310, to: 630, text: '点'.repeat(320) }
  const layer = { tag: 'button', handle: 'front', rect: first.elements[0]!.rect, computed: { zIndex: '20' },
    source: { revision: 1, dirty: true, element: span, linked: [span, span, span], candidates: [span] } }
  const inspection = { point, hits: [layer, { ...layer, handle: 'back' }],
    selectedOutsideHits: { ...layer, handle: 'selected', selected: true }, limitations: ['无法定位画布内部对象'] }
  const snapshot = { ...first, inspection }
  const raw = { kind: 'read' as const, data: { ...snapshot, fullObservation: snapshot } }
  const builtinReceipt = builtin(raw.data)
  for (const receipt of [builtinReceipt, managedObservationResult(name, raw, 'ticket', 'state')]) {
    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThanOrEqual(6144)
    expect(receipt).toMatchObject({ data: { identity: first.identity, generation: 1, inspection: { point, partial: true,
      hits: [{ handle: 'front', computed: layer.computed, source: { revision: 1, dirty: true,
        element: { from: 310, to: 630 }, linked: expect.arrayContaining([expect.objectContaining({ line: 7 })]),
        candidates: [{ label: 'onclick' }] } }, { handle: 'back' }],
      selectedOutsideHits: { handle: 'selected' }, limitations: inspection.limitations } } })
  }
  expect(builtinReceipt).toMatchObject({ data: { fullObservationSource: { sourceId, notice: expect.stringContaining('#/data/inspection') } } })
  expect(builtin(raw.data, 'high')).toMatchObject({ data: { inspection: { point } } })
  const hits = Array.from({ length: 10 }, (_, i) => ({ ...layer, handle: 'stack-' + i, selected: i === 9 }))
  const layered = builtin({ ...first, errors: ['x'.repeat(7000)], inspection: { point, hits } })
  expect(Buffer.byteLength(JSON.stringify(layered))).toBeLessThanOrEqual(6144)
  expect(layered).toMatchObject({ data: { errorsTotal: 1, inspection: { hits: expect.arrayContaining([
    expect.objectContaining({ handle: 'stack-9', computed: layer.computed, selected: true }),
  ]) } } })
  const small = { point, hits: [layer] }
  expect(builtin({ ...first, inspection: small })).toMatchObject({ data: { inspection: small } })
  const messages = [builtinReceipt, builtin(state(2))].flatMap((item, index): ModelChatMessage[] => [
    { role: 'assistant', content: null, tool_calls: [{ id: String(index), type: 'function', function: { name, arguments: '{}' } }] },
    { role: 'tool', tool_call_id: String(index), content: JSON.stringify(item) },
  ])
  const current = JSON.parse(String(retireSupersededObservationMessages('r', messages, 0)[1]!.content)).data.inspection
  expect(current.hits[0].source.element).toMatchObject({ line: 7 })
  expect(current.hits[0]).not.toHaveProperty('handle')
  expect(current.selectedOutsideHits).not.toHaveProperty('handle')
  const old = JSON.parse(String(retireSupersededObservationMessages('r', messages)[1]!.content)).data
  expect(old.inspection).toEqual({ point, partial: true })
  expect(inspection.hits[0]!.source.element.text).toHaveLength(320)
})

it('offers only executable action and assertion shapes on the page and check menus', () => {
  const ajv = new Ajv2020({ strict: false })
  const tool = ordinaryTools.find(t => t.name === 'view.check')!
  const check = ajv.compile(tool.inputSchema)
  const create = ajv.compile(pageEntry(tool, false)[0]!.inputSchema)
  const click = { action: 'click', target: { label: '点灯', role: 'button' } }
  const input = { action: 'input', target: { label: '名字' } }
  for (const [step, valid] of [
    [{ ...click, expect: { text: '灯亮了' } }, true],
    [{ ...input, value: '小羽', expect: { label: '名字', role: 'textbox', value: '小羽' } }, true],
    [{ ...click, expect: { text: '灯亮了', role: 'button' } }, false],
    [{ ...click, target: { handle: 'old', label: '点灯' } }, false],
    [{ ...click, value: '小羽' }, false],
    [input, false],
  ] as const) {
    const args = { steps: [step] }
    expect(check(args)).toBe(valid)
    expect(create({ ...args, content: '<button>点灯</button>' })).toBe(valid)
    expect(viewCheckInputSchema.safeParse(args).success).toBe(valid)
  }
  const previous = { steps: [{ action: 'click', target: { handle: 'old' } }] }
  expect(check(previous)).toBe(true)
  expect(create({ ...previous, content: '<button>点灯</button>' })).toBe(false)
})

it('keeps a confirmed hit separate from unobserved full text and stops before another action', async () => {
  const click = { action: 'click' as const, target: { label: '作者' }, expect: { text: '编辑' } }
  const input = { detail: 'state' as const, steps: [click, click] }
  const calls: string[] = []
  const raw = await executeViewCheck(input, async () => ({ kind: 'read', data: state(0) }), async (_, _tool, { handle }) => {
    calls.push(handle)
    return { kind: 'read', data: { ...state(), errors: ['x'.repeat(5000)],
      actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' } } }
  }, () => null)
  expect(calls).toEqual(['e-0-119'])
  const projected = projectCurrentToolResult({ callId: 'check', call: { name: 'view.check', input }, result: raw }, [], sourceId)
  for (const result of [raw, projected]) expect(result).toMatchObject({ data: {
    actionReceipt: { application: 'applied' },
    check: { status: 'unverified', steps: [{ expectation: { status: 'unverified', reason: 'text-not-observed' } }] },
  } })
})

it('delivers only the current HTML controls after a check, retaining intermediate issues and the failed expectation', async () => {
  const name = 'view.check', target = { label: '作者' }
  const input = { detail: 'state' as const, steps: ['编辑1', '预期值'].map(value => ({
    action: 'input' as const, target, value, expect: { ...target, value },
  })) }
  const issue = { kind: 'control-center-hit-other', target: '上一条', hitTarget: '下一条' }
  const raw = await executeViewCheck(input, async () => ({ kind: 'read', data: state(0) }), async (index, _tool, { handle }) => {
    expect(handle).toBe(`e-${index}-119`)
    return { kind: 'read', data: { ...state(index + 1),
      actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'achieved' },
      ...(index === 0 && { observationIssues: [issue] }) } }
  }, () => null)
  const built = projectCurrentToolResult({ callId: 'check', call: { name, input }, result: raw }, [], sourceId)
  const acp = managedObservationResult(name, raw, 'ticket', 'state')
  for (const result of [built, acp]) {
    const data = JSON.parse(JSON.stringify(result)).data
    expect(data.check).toMatchObject({ status: 'failed', observationStep: 1, steps: [
      { expectation: { status: 'matched' }, observationIssues: [issue] },
      { expectation: { status: 'mismatch', actual: '编辑2' }, actionReceipt: { application: 'applied' } },
    ] })
    expect(data.availableTargets).toEqual([{ label: '作者', role: 'textbox' }])
    expect(JSON.stringify(data.check)).not.toContain('elements')
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(3072)
    expect(data.elements.at(-1)).toMatchObject({ handle: 'e-2-119', value: '编辑2' })
  }
  expect(raw).toHaveProperty('data.check.steps.0.result.data.elements')
})
