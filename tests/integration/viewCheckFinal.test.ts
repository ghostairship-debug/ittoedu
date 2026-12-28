// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { ordinaryCheckInput } from '../../src/core/tools/ordinaryInput'
import { checkExpected, executeViewCheck, viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { projectObservationResult } from '../../src/core/tools/modelToolResult'
import { projectPagePreviews } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { htmlActionScript, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { viewObserveInputSchema } from '../../src/shared/workbench/viewObservation'
import type { ToolResult } from '../../src/shared/workbench/tools'

const target = { label: '画板' }
const steps = [
  { action: 'drag', pointer: 'touch', path: [{ x: 10, y: 20 }, { x: 20, y: 40 }], durationMs: 120, target },
  { action: 'click', target, expect: { label: '记录 2' } },
  { action: 'click', target, expect: { label: '记录 3' } },
]

async function run(options: object, interrupt = false) {
  const captures: number[] = [], calls: unknown[] = []
  function observe(n: number, state: boolean): ToolResult {
    if (!state) captures.push(n)
    return { kind: 'read', data: {
      identity: { documentId: 'draft', epoch: 'one', revision: 2 },
      elements: [{ tag: 'canvas', handle: 'board-' + n, label: target.label, role: '', editable: false },
        { tag: 'span', handle: 'readout-' + n, label: '记录 ' + n, role: '', editable: false }],
      ...(n && { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' } }),
    }, ...(!state && { images: [{ kind: 'image', source: 'observation', resourceId: 'image-' + n, mimeType: 'image/png' }] }) }
  }
  const result = await executeViewCheck(viewCheckInputSchema.parse({ path: 'test.html', steps, ...options }),
    async input => observe(0, viewObserveInputSchema.parse(input).detail === 'state'),
    async (index, _, input) => {
      calls.push(input)
      if (interrupt && index === 1) return { kind: 'error', code: 'unknown', message: '动作结果未知',
        data: { actionReceipt: { dispatch: 'dispatched', application: 'unknown', observation: 'failed' } } }
      return observe(index + 1, input.detail === 'state')
    }, () => null)
  return { result, captures, calls }
}

it('uses only the last picture while checking every intermediate reading, including a touch action', async () => {
  const { result, captures, calls } = await run({ detail: 'final' })
  expect(captures).toEqual([3])
  expect(calls[0]).toMatchObject({ detail: 'state', gesture: { action: 'drag', pointer: 'touch' } })
  expect(result).toMatchObject({ kind: 'read', images: [{ resourceId: 'image-3' }],
    data: { check: { status: 'passed', appliedSteps: [0, 1, 2], matchedSteps: [1, 2], observationStep: 2 } } })
})

it('uses the final image for ordinary clicks and inputs while keeping requested frames and motion', async () => {
  const clicks = { steps: [{ action: 'click' }, { action: 'input' }] }
  expect(ordinaryCheckInput(clicks)).toEqual({ ...clicks, detail: 'final' })
  expect(ordinaryCheckInput({ ...clicks, detail: 'all' })).toEqual(clicks)
  expect(ordinaryCheckInput({ ...clicks, detail: 'state' })).toMatchObject({ detail: 'state' })
  const mixed = await run(ordinaryCheckInput({ steps }) as object)
  expect(mixed.captures).toEqual([1, 3])
  expect(mixed.calls[0]).toMatchObject({ gesture: { action: 'drag', pointer: 'touch' } })
  expect(mixed.result).toMatchObject({ data: { check: { status: 'passed', appliedSteps: [0, 1, 2], matchedSteps: [1, 2] } } })
})

it('preserves full visual checks, state-only checks and explicitly timed end frames', async () => {
  expect((await run({})).captures).toEqual([0, 1, 2, 3])
  expect((await run({ detail: 'state' })).captures).toEqual([])
  const frames = { durationMs: 320, clip: { x: 0, y: 0, width: 100, height: 60 } }
  const end = await run({ detail: 'final', frames })
  expect(end.captures).toEqual([3])
  expect(end.calls.at(-1)).toEqual({ handle: 'board-2', expect: { label: '记录 3' }, frames })
})

it('samples a timed last action without generating ordinary intermediate screenshots', async () => {
  const frames = { durationMs: 300 }
  const clicks = steps.map(({ target, expect }) => ({ target, expect, action: 'click' }))
  const timed = (input: object) => run(ordinaryCheckInput({ steps: clicks, frames, ...input }) as object)
  for (const input of [{}, { detail: 'state' }]) {
    const { captures, calls, result } = await timed(input)
    expect(captures).toEqual([3])
    expect(calls.at(-1)).toMatchObject({ frames })
    expect(result).toMatchObject({ data: { check: { status: 'passed', appliedSteps: [0, 1, 2], matchedSteps: [1, 2] } } })
  }
  expect((await timed({ steps })).captures).toEqual([1, 3])
  expect((await timed({ detail: 'all' })).captures).toEqual([0, 1, 2, 3])
})

it('keeps the interrupted step without replaying input or substituting another picture', async () => {
  const { result, captures, calls } = await run({ detail: 'final' }, true)
  expect(captures).toEqual([])
  expect(calls).toHaveLength(2)
  expect(result).not.toHaveProperty('images')
  expect(result).toMatchObject({ data: { check: { status: 'unverified', appliedSteps: [0],
    steps: [{ index: 0 }, { index: 1, result: { code: 'unknown' } }] } } })
})

it('focuses the named keyboard recipient only at dispatch and blocks a redirected hold without a click', () => {
  const { window } = new JSDOM('<button>前一项</button><div tabindex="0">方向</div>', { runScripts: 'outside-only' })
  try {
    const { document } = window
    const old = document.querySelector('button')!, control = document.querySelector('div')!
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 80, 60)
    document.elementFromPoint = () => control
    let clicks = 0
    control.onclick = () => { clicks++ }
    old.focus()
    const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const { path, fingerprint } = state.elements.find(e => e.tag === 'div')!
    const input = { type: 'click', path, fingerprint, gesture: { action: 'holdKey', code: 'ArrowRight', durationMs: 250 } } as const
    expect(window.eval(htmlActionScript(input))).toMatchObject({ applied: true })
    expect(document.activeElement).toBe(old)
    const key = htmlActionScript({ ...input, focusForKey: true })
    expect(window.eval(key)).toMatchObject({ applied: true })
    expect(document.activeElement).toBe(control)
    old.focus()
    control.onfocus = () => old.focus()
    expect(window.eval(key)).toMatchObject({ applied: false, reason: 'input-focus-changed' })
    expect(clicks).toBe(0)
  } finally { window.close() }
})

it('returns the remaining actionable names if the last step was not sent and never repeats previous steps', async () => {
  const elements = ['上页', '下页', '设置', '✧ 归档'].map((label, i) => ({
    label, handle: 'h' + i, text: label, role: 'button', tag: 'button', editable: false,
  }))
  const page = { elements, diagnostics: ['x'.repeat(5000)] }
  const sent: string[] = []
  const result = await executeViewCheck({ detail: 'state', steps: [
    { action: 'click', target: { label: '下页' } }, { action: 'click', target: { label: '归' } },
  ] }, async () => ({ kind: 'read', data: page }), async (_, __, { handle }) => {
    sent.push(handle)
    return { kind: 'read', data: { ...page, actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } } }
  }, () => null)
  const projected = projectObservationResult('view.check', result, { detail: 'state',
    read: { tool: 'file.read', input: { source: 'history', sourceId: 'run:a:tool:next' } } })
  expect(sent).toEqual(['h1'])
  expect(projected).toMatchObject({ data: { check: { fault: 'not_dispatched', appliedSteps: [0], observationStep: 0,
    steps: [{ code: 'view-check-target-missing', index: 1 }] } } })
  expect(projected).toHaveProperty('data.availableTargets.3.label', '✧ 归档')
})

it('reports an exact name and field value separately from a visible sentence, without repeating the input', async () => {
  const receipt = { dispatch: 'dispatched', trustedInputDispatched: true, application: 'applied', goal: 'unverified',
    observation: 'complete', hitPoint: { x: 30, y: 40 } }
  const rect = { x: 0, y: 0, width: 100, height: 80 }
  const board = { tag: 'canvas', role: '', handle: 'a', ...target, text: '', editable: false, rect }
  const reading = { tag: 'input', role: 'textbox', handle: 'b', label: '已完成', value: '已完成', text: '', editable: true, rect }
  const presses: unknown[] = []
  const press = { action: 'holdKey', code: 'ArrowRight', durationMs: 250, target, expect: { text: '已完成' } }
  const result = await executeViewCheck(viewCheckInputSchema.parse({ detail: 'state', steps: [press, steps[1]] }),
    async () => ({ kind: 'read', data: { elements: [board] } }), async (_, __, input) => {
      presses.push(input)
      return { kind: 'read', data: { actionReceipt: receipt, elements: [board, reading], diagnostics: ['x'.repeat(5000)] } }
    }, () => null)
  const projected = projectObservationResult('view.check', result, { detail: 'state',
    read: { tool: 'file.read', input: { source: 'history', sourceId: 'run:a:tool:hold' } } })
  expect(presses).toMatchObject([{ detail: 'state', gesture: { action: 'holdKey' } }])
  expect(projected).not.toHaveProperty('images')
  expect(projected).toMatchObject({ data: { actionReceipt: receipt, check: { status: 'unverified', appliedSteps: [0],
    stepCount: 2, expectedSteps: [0, 1], matchedSteps: [], steps: [{ index: 0, expectation: {
      status: 'unverified', reason: 'text-not-observed', observedAs: ['label', 'value'],
    } }] } } })
  expect(checkExpected({ label: reading.label }, { elements: [reading] })).toEqual({ status: 'matched' })
  expect(checkExpected({ label: reading.label, value: '未完成' }, { elements: [reading] })).toEqual({ status: 'mismatch', actual: '已完成' })
  expect(checkExpected(press.expect, { elements: [{ ...reading, text: '已完成' }] })).toEqual({ status: 'matched' })
})

it('shares exact descriptions across the requested viewports while preserving both hit areas, versions and original reads', () => {
  function view(generation: number, width: number, revision = 3) {
    const viewport = { width, height: 680 }
    const element = (label: string, text: string, x: number) => ({ handle: generation + '-' + x,
      rect: { x, y: 40, width: 75, height: 30 }, tag: 'button', role: 'button', label, text, editable: false })
    const button = element('继续', '继续', width - 80)
    const icon = element('返回', generation === 1 ? '' : '返回', 5)
    return { callId: 'frame-' + generation, call: { name: 'view.observe', input: { detail: 'low', viewport } },
      result: { kind: 'read' as const, data: { source: 'isolated-html-preview', generation,
        identity: { documentId: 'article', epoch: 'v', revision, loadId: 'load' },
        viewport, image: { resourceId: 'image-' + generation }, structure: ['本章小结'],
        elements: generation === 1 ? [button, icon] : [icon, button] } } }
  }
  const tools = [view(1, 1280), view(2, 390)]
  const output = projectPagePreviews({ runId: 'r', tools }, tools, true)
  expect(output).toMatchObject([{ kind: 'read', data: {
    generation: 2, viewport: { width: 390 }, image: { resourceId: 'image-2' },
    fullObservationSource: { sourceId: 'run:r:tool:frame-2' }, structure: ['本章小结'],
    elements: [{ label: '返回' }, { label: '继续', handle: '2-310', rect: [310, 40, 75, 30] }],
    previousViewport: { generation: 1, viewport: { width: 1280 }, image: { resourceId: 'image-1' },
      fullObservationSource: { sourceId: 'run:r:tool:frame-1' }, sameStructure: true,
      elements: [{ handle: '1-1200', rect: [1200, 40, 75, 30], sameFieldsAs: '2-310' }, { label: '返回', text: '' }] },
  } }])
  expect(JSON.stringify(output).match(/继续/g)).toHaveLength(1)
  expect(tools[0]!.result.data.elements[0]!.text).toBe('继续')
  const different = [tools[0]!, view(2, 390, 4)]
  expect(projectPagePreviews({ runId: 'r', tools: different }, different, true)).toHaveLength(2)
})
