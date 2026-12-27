// @vitest-environment node
import { JSDOM } from 'jsdom'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { injectEarlyPreviewAgent, previewSourceLine } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { scripts } from '../../src/shared/html/programRouteSyntax'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { executeViewCheck, type ViewCheckInput } from '../../src/core/tools/ViewActionTools'
import { pageCheckFacts, pageDraftPreview, reviewMessages } from '../../src/main/workbench/execution/htmlCreation'
import { mayRepeatPageCheck, pageVerdict } from '../../src/main/workbench/execution/pageDelivery'
import { slicePageFault } from '../../src/main/workbench/execution/pageFaultSlicer'
import type { ToolResult } from '../../src/shared/workbench/tools'

const identity = { documentId: 'doc', epoch: 'edition', revision: 4 }
const page = { path: 'index.html', identity }
const rect = { x: 10, y: 12, width: 100, height: 40 }
const item = (handle: string, tag = 'button', label = '红布', role = '') =>
  ({ handle, tag, label, role, text: label, editable: false, rect })
const frame = (data: object = {}) => ({ kind: 'read' as const, data: { identity, readyState: 'complete', errors: [], ...data } })
const inspect = (checked?: ToolResult, observation = frame()) => ({ page, source: '', observations: [observation], checked })
const receipt = { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' }
const action = (elements: ReturnType<typeof item>[], after: ReturnType<typeof item>[], expect?: ViewCheckInput['steps'][number]['expect']) => {
  const act = vi.fn(async () => frame({ elements: after, actionReceipt: receipt }))
  const result = executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' }, expect }] },
    async () => frame({ elements }), act, () => null)
  return { act, result }
}
function observe(content: string, hit: string) {
  const { window } = new JSDOM(content, { runScripts: 'outside-only' })
  window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
  window.document.elementFromPoint = () => window.document.querySelector(hit)
  const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
  const { path, fingerprint } = state.elements.find(e => e.tag === 'button')!
  const click = window.eval(htmlActionScript({ type: 'click', path, fingerprint }))
  window.close()
  return { state, click }
}

it('separates native role, accessible name and painted decoration', () => {
  const { state } = observe('<button><span aria-hidden="true"><b>兔</b></span>小兔</button><button aria-label="送行">送</button>', 'b')
  expect(state.elements).toMatchObject([{ role: 'button', label: '小兔', text: '兔小兔' }, { label: '送行', text: '送' }])
  expect(state.observationIssues).not.toContainEqual(expect.objectContaining({ target: '小兔' }))
})

const cover = { kind: 'control-center-covered', target: '交给客人', blockedBy: 'svg#art' }
it('captures non-control paint and the covering geometry on preparation', () => {
  const { state, click } = observe('<button>交给客人</button><svg id="art" class="scene"></svg>', 'svg')
  const blocker = { tag: 'svg', id: 'art', className: 'scene', rect }
  expect(state.observationIssues).toMatchObject([{ ...cover, blocker }])
  expect(click).toMatchObject({ applied: false, reason: 'covered-element', blockedBy: 'svg#art', blocker, rect })
})

it.each([cover, { kind: 'control-center-hit-other', target: '交给客人', hitTarget: '下一位' },
  { kind: 'image-load-failed', target: '插画' }, { kind: 'clipped-control', target: '交给客人', visibleFraction: 0.04 }])(
  'keeps $kind in state and image facts even after a successful keyboard submission', issue => {
    for (const evidence of [{ observationIssues: [issue] }, { quickFacts: { render: 'captured', issues: [issue] } }]) {
      const checked = frame({ check: { status: 'passed', steps: [] }, ...evidence })
      expect(pageCheckFacts(checked)).toMatchObject(evidence)
      expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'failed', fault: 'confirmed_defect' })
      expect(pageVerdict(inspect(frame({ check: { status: 'passed', steps: [] } }), frame(evidence))).detail).toContain(issue.target)
    }
  })

it('allows scroll clipping and advisory facts on a working page', () => {
  const observation = frame({ observationIssues: [{ kind: 'clipped-control', target: '下一页', visibleFraction: .72 },
    { kind: 'clipped-control', target: '更多', visibleFraction: .08, scrollable: true }, { kind: 'font-fallback', target: 'hand' }] })
  expect(pageVerdict(inspect(undefined, observation)).status).toBe('passed')
})

it('chooses an actionable exact match over prose and keeps a fresh explicit handle', async () => {
  const elements = [item('aside', 'p'), item('red')]
  const { act, result } = action(elements, [item('ok', 'output', '通过')], { text: '通过' })
  expect(await result).toMatchObject({ data: { check: { status: 'passed' } } })
  expect(act).toHaveBeenCalledWith(0, 'view.click', { handle: 'red', expect: { text: '通过' } })
  const observe = vi.fn(async () => frame())
  await executeViewCheck({ steps: [{ action: 'click', target: { handle: 'second' } }] }, observe, act, () => null,
    () => [item('first'), item('second')])
  expect(observe).not.toHaveBeenCalled()
  expect(act).toHaveBeenLastCalledWith(0, 'view.click', { handle: 'second' })
})

it('does not guess between equivalent buttons, retaining candidates in the model receipt', async () => {
  const { act, result } = action([item('a'), item('b'), item('prose', 'span')], [])
  const checked = await result
  expect(act).not.toHaveBeenCalled()
  expect(pageCheckFacts(checked)).toMatchObject({ interaction: { status: 'unverified', fault: 'not_dispatched',
    steps: [{ code: 'view-check-target-ambiguous', candidates: [{ handle: 'a', rect }, { handle: 'b', rect }] }] } })
  expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', fault: 'not_dispatched' })
})

it('keeps successful loading separate from a missed target and an unverified transition', async () => {
  expect(pageVerdict(inspect())).toMatchObject({ status: 'passed', interaction: 'not_requested' })
  expect(pageVerdict({ ...inspect(), delivery: { status: 'unverified', visibleImages: 0, issues: [] } }))
    .toMatchObject({ status: 'passed', interaction: 'not_requested', detail: expect.stringContaining('独立文件的渲染结果尚未核实') })
  const absent = action([], [])
  expect(pageVerdict(inspect(await absent.result))).toMatchObject({ status: 'partial', interaction: 'not_dispatched' })
  expect(absent.act).not.toHaveBeenCalled()
  const result = action([item('a')], [item('t', 'output', '未通过')], { text: '通过' })
  const inspection = inspect(await result.result)
  expect(pageVerdict(inspection)).toMatchObject({
    status: 'partial', interaction: 'expectation_mismatch', fault: 'dispatched_unverified' })
  expect(mayRepeatPageCheck(inspection)).toBe(false)
  // A separate rendering fault cannot authorize another click.
  const broken = { ...inspection, observations: [frame({ errors: [{ level: 'error', message: '脚本错误' }] })] }
  expect(pageVerdict(broken)).toMatchObject({ status: 'failed', interaction: 'expectation_mismatch', fault: 'confirmed_defect' })
  expect(mayRepeatPageCheck(broken)).toBe(false)
  expect(result.act).toHaveBeenCalledOnce()
})

it.each([{ expectedSteps: [2, 5, 8], passed: true }, { expectedSteps: [1, 4, 7], passed: false }, { expectedSteps: [], passed: false }])(
  'counts all applied actions but only the declared checkpoints $expectedSteps', async ({ expectedSteps, passed }) => {
    const appliedSteps = Array.from({ length: 9 }, (_, i) => i)
    const steps = appliedSteps.map(i => ({ action: 'click' as const, target: { label: '红布' },
      ...(expectedSteps.includes(i) && { expect: { text: '完成' + i } }) }))
    const checked = await executeViewCheck({ steps }, async () => frame({ elements: [item('a')] }),
      async i => frame({ elements: [item('a'), item('out', 'output', '完成' + i)], actionReceipt: receipt }), () => null)
    const summary = { status: passed ? 'passed' : 'unverified', stepCount: 9,
      appliedSteps, expectedSteps, matchedSteps: expectedSteps }
    expect(checked).toMatchObject({ data: { check: summary } })
    expect(pageCheckFacts(checked)).toMatchObject({ interaction: summary })
    if (passed) expect(checked).not.toHaveProperty('data.check.fault')
    else expect(checked).toHaveProperty('data.check.fault', 'dispatched_unverified')
    expect(pageVerdict(inspect(checked))).toMatchObject(passed
      ? { status: 'passed', interaction: 'passed' } : { status: 'partial', interaction: 'dispatched_unverified' })
    expect(mayRepeatPageCheck(inspect(checked))).toBe(false)
  })

it.each(['input', 'click'] as const)('does not credit an unchecked submit for a verified %s before it', async first => {
  const field = { ...item('field', 'input', '数量'), editable: true, value: '' }
  const submit = item('submit', 'button', '提交')
  const steps: ViewCheckInput['steps'] = [
    first === 'input' ? { action: 'input', target: { label: '数量' }, value: '10' }
      : { action: 'click', target: { label: '红布' }, expect: { text: '已选红布' } },
    { action: 'click', target: { label: '提交' } },
  ]
  const elements = [first === 'input' ? { ...field, value: '10' } : item('out', 'output', '已选红布'), submit]
  const checked = await executeViewCheck({ steps }, async () => frame({ elements: [field, item('a'), submit] }),
    async i => frame({ elements, actionReceipt: i === 0 && first === 'input' ? { ...receipt, goal: 'achieved' } : receipt }), () => null)
  const summary = { status: 'unverified', fault: 'dispatched_unverified', stepCount: 2,
    appliedSteps: [0, 1], expectedSteps: [0], matchedSteps: [0] }
  expect(checked).toMatchObject({ data: { check: summary } })
  expect(pageCheckFacts(checked)).toMatchObject({ interaction: summary })
  expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', interaction: 'dispatched_unverified', fault: 'dispatched_unverified' })
  expect(mayRepeatPageCheck(inspect(checked))).toBe(false)
})

it.each([
  { role: 'spinbutton', value: '10', final: '0', same: true, passed: false },
  { role: 'textbox', value: '010', final: '10', same: true, passed: false },
  { role: 'slider', value: '10.0', final: '10', same: true, passed: true },
  { role: 'textbox', value: '10', final: '0', same: false, passed: true },
])('checks the final $role value after a successful input ACK (same node $same)', async ({ role, value, final, same, passed }) => {
  const field = { ...item('before', 'input', '数量', role), editable: true, value: '0' }
  const ack = { ...receipt, goal: 'achieved' }
  const act = vi.fn(async (i: number) => i === 0 ? frame({ elements: [field], actionReceipt: receipt })
    : frame({ elements: [{ ...field, handle: 'after', value: final }], actionReceipt: ack }))
  const checked = await executeViewCheck({ steps: [
    { action: 'click', target: { label: '展开' } },
    { action: 'input', target: { label: '数量' }, value },
  ] }, async () => frame({ elements: [item('open', 'button', '展开')] }), act, () => null, undefined,
  (a, b) => same && a === 'before' && b === 'after')
  expect(act).toHaveBeenCalledTimes(2)
  expect(checked).toMatchObject({ data: { actionReceipt: ack, check: { appliedSteps: [0, 1],
    status: passed ? 'passed' : 'unverified', matchedSteps: passed ? [1] : [] } } })
  if (!passed) {
    expect(checked).toHaveProperty('data.check.steps.1.expectation', { status: 'unverified', actual: final })
    expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', fault: 'dispatched_unverified' })
    expect(mayRepeatPageCheck(inspect(checked))).toBe(false)
  }
})

it('does not submit a value contradicted by the input frame', async () => {
  const field = { ...item('n', 'input', '数量', 'spinbutton'), editable: true, value: '0' }
  const act = vi.fn(async () => frame({ elements: [field, item('s', 'button', '提交')],
    actionReceipt: { ...receipt, goal: 'achieved' } }))
  const result = await executeViewCheck({ steps: [
    { action: 'input', target: { label: '数量' }, value: '10' },
    { action: 'click', target: { label: '提交' }, expect: { text: '已提交' } },
  ] }, async () => frame({ elements: [field] }), act, () => null)
  expect(act).toHaveBeenCalledTimes(1)
  expect(result).toMatchObject({ data: { check: { status: 'unverified', expectedSteps: [0, 1], matchedSteps: [], appliedSteps: [0] } } })
})

it('keeps a later incomplete observation unverified even when all expectations matched', async () => {
  const click = { action: 'click' as const, target: { label: '红布' } }
  const checked = await executeViewCheck({ steps: [{ ...click, expect: { text: '通过' } }, click] },
    async () => frame({ elements: [item('a')] }),
    async i => frame({ elements: [item('a'), item('out', 'output', '通过')],
      actionReceipt: i ? { ...receipt, observation: 'failed' } : receipt }), () => null)
  expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
    stepCount: 2, appliedSteps: [0, 1], expectedSteps: [0], matchedSteps: [0] } } })
})

it('reports a menu choice becoming a readout on a first-handle click without crediting its pre-existing text', async () => {
  const before = [{ ...item('a'), within: '选材' }, item('b', 'button', '黄布')]
  const checked = await executeViewCheck({ steps: [{ action: 'click', target: { handle: 'a' }, expect: { text: '红布' } }] },
    async () => frame(), async () => frame({ elements: [item('out', 'output'), item('c', 'button', '重新选材')],
      structure: ['页眉始终可见'], actionReceipt: receipt }), () => null, () => before)
  const summary = { status: 'unverified', fault: 'dispatched_unverified', stepCount: 1, appliedSteps: [0],
    expectedSteps: [0], matchedSteps: [], steps: [{ expectation: { status: 'unverified', reason: 'already-matched' },
      changes: { appeared: ['output 红布', '重新选材'], disappeared: ['button 红布 (选材)', '黄布'] } }] }
  expect(checked).toMatchObject({ data: { check: summary } })
  expect(pageCheckFacts(checked)).toMatchObject({ interaction: summary })
  expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', interaction: 'dispatched_unverified' })
})

it('keeps a measured toggle transition alongside an inconclusive pre-existing label', async () => {
  const button = (handle: string, pressed: boolean) => ({ ...item(handle), controlState: { pressed } })
  const check = (same: boolean) => executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' }, expect: { text: '红布' } }] },
    async () => frame({ elements: [button('old', false)] }),
    async () => frame({ elements: [button('new', true)], actionReceipt: receipt }),
    () => null, undefined, () => same)
  expect(pageCheckFacts(await check(true))).toMatchObject({ interaction: { status: 'unverified', steps: [{
    expectation: { reason: 'already-matched' }, controlChange: { before: { pressed: false }, after: { pressed: true } } }] } })
  expect(pageCheckFacts(await check(false))).not.toHaveProperty('interaction.steps.0.controlChange')
})

it('returns newly visible related text without treating a partial or negated reading as success', async () => {
  const caption = item('a', 'span', '尝试通过此关')
  const { act, result } = action([caption, item('b')], [caption, item('c', 'output', '未通过，请回看测量记录')], { text: '通过' })
  const checked = await result
  expect(pageCheckFacts(checked)).toMatchObject({ interaction: { status: 'unverified',
    steps: [{ expectation: { reason: 'text-not-observed', relatedVisibleText: ['未通过，请回看测量记录'] } }] } })
  expect(pageVerdict(inspect(checked)).status).toBe('partial')
  expect(act).toHaveBeenCalledOnce()
})

it('does not repeat an earlier unverified click when a later target is absent', async () => {
  const act = vi.fn(async () => frame({ actionReceipt: receipt, elements: [] }))
  const checked = await executeViewCheck({ steps: [
    { action: 'click', target: { label: '红布' } }, { action: 'click', target: { label: '下一步' } },
  ] }, async () => frame({ elements: [item('a')] }), act, () => null)
  expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', interaction: 'not_dispatched' })
  expect(mayRepeatPageCheck(inspect(checked))).toBe(false)
  expect(act).toHaveBeenCalledOnce()
})

it('distinguishes a confirmed obstruction from missing and unknown actions', async () => {
  for (const [why, fault] of [['covered-element', 'confirmed_defect'], ['stale-element', 'not_dispatched'], ['timeout', 'dispatched_unverified']]) {
    const checked = await executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' } }] },
      async () => frame({ elements: [item('a')] }), async () => ({ kind: 'error', code: 'rejected', message: '未完成',
        data: { actionReceipt: { ...receipt, application: why === 'timeout' ? 'unknown' : 'not_applied',
          observation: 'not_requested', reason: why, trustedInputDispatched: why === 'timeout' } } }), () => null)
    expect(checked).toMatchObject({ data: { check: { fault } } })
    expect(pageVerdict(inspect(checked))).toMatchObject({ status: why === 'covered-element' ? 'failed' : 'partial', fault, interaction: fault })
    expect(mayRepeatPageCheck(inspect(checked))).toBe(why !== 'timeout')
  }
})

it.each([['未通过', '通过', 'status'], ['00:02', '播放结束', 'timer'], ['3/3', '载客航行', 'status']])(
  'does not certify the requested transition from %s alone', async (text, expected, role) => {
    const checked = await action([item('a'), item('t', 'span', '00:01', 'timer')], [item('t', 'span', text, role)], { text: expected }).result
    expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified' } } })
    expect(pageVerdict(inspect(checked)).status).toBe('partial')
  })

it('requires the passenger observation even when the same final score is visible', async () => {
  const score = item('score', 'output', '3/3')
  const { result } = action([item('a')], [score, item('passenger', 'span', '载客航行')], { text: '载客航行' })
  expect(pageVerdict(inspect(await result))).toMatchObject({ status: 'passed', interaction: 'passed' })
})

it('does not turn stale evidence or an absent checker target into a repair', async () => {
  const stale = frame({ identity: { ...identity, revision: 3 }, observationIssues: [cover] })
  expect(pageVerdict(inspect(undefined, stale)).status).toBe('partial')
  const checked = await action([item('a')], [item('x', 'p', '请看小兔的线索')], { label: '青蛙的提示' }).result
  expect(pageVerdict(inspect(checked)).status).toBe('partial')
  expect(await action([], []).result).toMatchObject({ data: { check: { status: 'unverified', fault: 'not_dispatched' } } })
})

it('stops on a changed revision even when the returned text matches', async () => {
  const click = { action: 'click' as const, target: { label: '红布' }, expect: { text: '通过' } }
  const act = vi.fn(async () => frame({ identity: { ...identity, revision: 5 }, actionReceipt: receipt,
    elements: [item('again'), item('result', 'output', '通过')] }))
  const checked = await executeViewCheck({ steps: [click, click] }, async () => frame({ elements: [item('a')] }), act, () => null)
  expect(act).toHaveBeenCalledOnce()
  expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified' } } })
  expect(pageVerdict(inspect(checked)).status).toBe('partial')
})

it('keeps the initial desktop hit when later observations have no errors', async () => {
  const checked = await executeViewCheck({ steps: [{ action: 'click', target: { label: '交给客人' }, expect: { text: '完成' } }] },
    async () => frame({ viewport: { width: 1280, height: 800 }, elements: [item('deliver', 'button', '交给客人')],
      quickFacts: { render: 'captured', issues: [cover] } }),
    async () => frame({ actionReceipt: receipt, elements: [item('done', 'output', '完成')] }), () => null)
  expect(pageCheckFacts(checked)).toMatchObject({ interaction: { initial: { quickFacts: { issues: [cover] } } } })
  expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'failed', issue: cover, detail: expect.stringContaining('1280×800') })
})

const span = (source: string, text: string, file = page.path) => {
  const startOffset = source.indexOf(text), endOffset = startOffset + text.length
  const coordinate = (offset: number) => source.slice(0, offset).split(/\r\n?|\n/)
  const start = coordinate(startOffset), end = coordinate(endOffset)
  return expect.objectContaining({ file, role: 'candidate', text, startOffset, endOffset,
    startLine: start.length, startColumn: start.at(-1)!.length + 1, endLine: end.length, endColumn: end.at(-1)!.length + 1 })
}
const failed = (source: string) => ({ ...inspect(undefined, frame({ observationIssues: [cover] })), source })
it('maps inline CSS and conditional external rules back to their respective files', () => {
  const source = '<!doctype html>\r\n<style>  #art {\n display:none; }</style>\n<svg id="art"></svg>'
  const css = '@media(min-width:900px){\n  #art{position:absolute}}'
  const slice = slicePageFault(failed(source), { external: [{ file: 'scene.css', kind: 'style', source: css }] })
  expect(slice.styles).toContainEqual(span(source, '#art {\n display:none; }'))
  expect(slice.styles).toContainEqual(span(css, '#art{position:absolute}', 'scene.css'))
  expect(slice.styles.find(s => s.file === 'scene.css')).toMatchObject({ selector: '#art', conditions: [expect.stringContaining('media')] })
})

it('maps AST nodes and original attribute valueSpan without treating decoded text as source', () => {
  const attr = 'send(&quot;art&quot;); return false'
  const source = '<button onclick="' + attr + '">交给客人</button>\n<script>  art.hidden = true;\n</script>'
  const js = '\nexport function show(){ art.hidden = false; }'
  const slice = slicePageFault(failed(source), { terms: ['art'], external: [{ file: 'show.js', kind: 'module', source: js }] })
  expect(slice.scripts).toContainEqual(span(source, attr))
  expect(slice.scripts).toContainEqual(span(source, 'art.hidden = true;'))
  expect(slice.scripts).toContainEqual(span(js, 'art.hidden = false;', 'show.js'))
})

it('keeps generated and opaque code unmapped without guessing writable offsets', () => {
  const source = '<script>eval("art()");new Function("art()")()</script><script>art(</script>'
  const slice = slicePageFault(failed(source), { terms: ['art'] })
  expect(slice.scripts).toEqual([])
  expect(slice.unmapped.map(item => item.reason)).toEqual(expect.arrayContaining(['dynamic', 'opaque']))
  for (const item of slice.unmapped) expect(item).not.toHaveProperty('startOffset')
})

it('maps an instrumented error to the right repeated line and shows distinct arguments of the same function', () => {
  const source = ['<!doctype html><html><head></head><body><script>', 'function idle(port){', 'port.open();',
    '}', 'function connect(port){', 'port.open();', 'port.close();', '}', 'connect(device);', 'connect(+device);',
    'function other(){function connect(port){} connect(unrelated);}', 'eval(connect(unrelated))', '</script></body></html>'].join('\r\n')
  const body = injectEarlyPreviewAgent(source, '<script src="agent.js"></script>', true)
  const line = body.slice(0, body.lastIndexOf('port.open();')).split(/\r\n?|\n/).length
  const sourceLine = previewSourceLine({ body, source }, line)
  expect(line).toBeGreaterThan(6)
  expect(sourceLine).toBe(6)
  const message = 'Uncaught TypeError: port.open is not a function'
  const observation = frame({ errors: [{ level: 'error', source: page.path, message, line, sourceLine }],
    quickFacts: { issues: [{ kind: 'runtime-error', message }] } })
  const slice = slicePageFault({ ...inspect(undefined, observation), source })
  expect(slice.scripts).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: 'port.open();', startLine: 6 }),
    span(source, 'function connect(port){'), span(source, 'connect(device)'), span(source, 'connect(+device)'),
  ]))
  expect(slice.scripts.some(s => s.startLine === 3 || s.text.includes('unrelated'))).toBe(false)
})

it('limits automatic script repairs to unambiguous entry errors and reports scoped names', () => {
  function located(code: string, message: string, url: string, sourceLine?: number) {
    const seen = frame({ currentUrl: 'index.html', errors: [{ level: 'error', source: url, message, sourceLine }],
      quickFacts: { issues: [{ kind: 'runtime-error', message }] } })
    const source = '<script>\n' + code + '\n</script>'
    return slicePageFault({ ...inspect(undefined, seen), source }).scripts.filter(s => s.runtime && s.runtime !== 'related')
  }
  const missing = 'Uncaught ReferenceError: show is not defined'
  const code = 'function display(){} function later(data){show(data)} function other(hidden){}'
  expect(located(code, missing, 'helper.js')).toEqual([])
  const names = located(code, missing, 'index.html')[0]?.visibleNames
  expect(names).toEqual(expect.arrayContaining(['display', 'data']))
  expect(names).not.toContain('hidden')
  expect(located('if (false) show("idle");\nshow("real");', missing, 'index.html', 3)).toMatchObject([{ text: 'show("real");' }])
  expect(located('show("different");', missing, 'index.html', 3)).toEqual([])
  const broken = 'TypeError: item.toFix is not a function'
  expect(located('item.toFix(2)', broken, 'index.html')).toHaveLength(1)
  expect(located('item.toFix(2)', broken, 'other.html')).toHaveLength(0)
  expect(located('item.toFix(2); item.toFix(4)', broken, 'index.html', 2)).toHaveLength(0)
})

it('includes the receiver initializer, short callback call and in-scope member uses for script repair', () => {
  function located(code: string, message: string, sourceLine = 2) {
    const seen = frame({ currentUrl: page.path, errors: [{ level: 'error', source: page.path, message, sourceLine }],
      quickFacts: { issues: [{ kind: 'runtime-error', message }] } })
    const source = '<script>\n' + code + '\n</script>'
    const candidates = slicePageFault({ ...inspect(undefined, seen), source }).scripts.filter(s => s.runtime)
    for (const c of candidates) expect(source.slice(c.startOffset, c.endOffset)).toBe(c.text)
    return candidates
  }
  const parts = located('const list = getItem(); list.map(f); function other(){const list = hidden()}', 'TypeError: list.map is not a function')
  expect(parts.map(s => s.text)).toEqual(['list.map(f);', 'list = getItem()'])
  const callback = located('let ids = names.filter(() => position > 2)', 'ReferenceError: position is not defined')
  expect(callback.map(s => s.text)).toEqual(['names.filter(() => position > 2)'])
  const shadow = "ReferenceError: Cannot access 'search' before initialization"
  const code = 'const dom = getUI(); function run(){const search = search.value;} dom.search.focus(); function other(hidden){hidden.search()}'
  expect(located(code, shadow)).toMatchObject([{ text: 'search = search.value', memberUses: ['dom.search'] }])
  expect(located(code, shadow, 3)).toEqual([])
  expect(located('const search = f(); function f(){return search}', shadow)).toEqual([])
  expect(located('function idle(){var search=search.value} alert(search); const search=1;', shadow)).toEqual([])
})

it('omits a source line when the preview or the original has ambiguous or rewritten context', () => {
  const block = 'a()\nb()\nc()\n'
  for (const [body, source] of [[block + block, block], [block, block + block], [block, 'a()\nb(x)\nc()\n']] as const)
    expect(previewSourceLine({ body, source }, 2)).toBeUndefined()
})

it('locates a confirmed free identifier across function scopes in the first bounded repair preview', () => {
  const source = ['<p>🖌</p><script>', 'function label(ctx){', 'const 色值 = "#abc";',
    'ctx.fillStyle = 色值;'.repeat(300), '}', 'function marker(ctx){',
    'ctx.色值; const options = {色值: 1}; typeof 色值; eval("色值");', 'draw(ctx, 色值);', 'fill({色值});', '}', '</script>'].join('\r\n')
  const issue = { kind: 'runtime-error', message: 'Uncaught ReferenceError: 色值 is not defined' }
  const draft = pageDraftPreview({ ...inspect(undefined, frame({ quickFacts: { issues: [issue] } })), source }, 4000)
  expect(draft?.faultSlice?.actual).toEqual(issue)
  expect(draft?.faultSlice?.scripts[0]?.basis).toContain('共 2 处')
  expect(draft?.faultSlice?.scripts).toEqual([
    span(source, 'draw(ctx, 色值);'), span(source, 'const 色值 = "#abc";'),
    span(source, 'function marker(ctx){'), span(source, 'function label(ctx){'),
  ])
})

it('does not infer reference locations from unverified versions, replay text or runtime-generated code', () => {
  const issue = { kind: 'runtime-error', message: 'ReferenceError: badge is not defined' }
  const source = '<script>show(badge);</script>'
  for (const id of [{ ...identity, revision: 1 }, { documentId: 'doc' }]) {
    const observed = frame({ identity: id, observationIssues: [issue] })
    expect(slicePageFault({ ...inspect(undefined, observed), source }).scripts).toEqual([])
  }
  expect(slicePageFault({ ...inspect(), source }, { fault: 'confirmed_defect', actual: issue }).scripts).toEqual([])
  const generated = '<script>eval(make(badge)); new Function("show(badge)")();</script><script>badge(</script>'
  expect(slicePageFault({ ...inspect(undefined, frame({ observationIssues: [issue] })), source: generated }).scripts).toEqual([])
})

// Acceptance copies live outside the repository. The portable tests above
// use the same coordinate contract without requiring a local corpus.
const fixtures = process.env.CW02_FIXTURES
if (fixtures) it('locates the original three CW02 defects within the creation preview budget', () => {
  const locate = (name: string, selectors: string[]) => {
    const source = readFileSync(join(fixtures, name, 'index.html'), 'utf8')
    const slice = slicePageFault({ ...inspect(), source }, { selectors }, 4000)
    for (const c of [...slice.markup, ...slice.styles, ...slice.scripts])
      expect(source.slice(c.startOffset, c.endOffset)).toBe(c.text)
    return slice
  }
  const ferry = locate('starferry/桃', ['#boat-passenger'])
  expect(ferry.styles).toContainEqual(expect.objectContaining({ startLine: 183, selector: '#boat-passenger' }))
  expect(ferry.scripts).toContainEqual(expect.objectContaining({ startLine: 600, text: "passenger.style.display = '';" }))
  const ids = locate('starferry/榆', ['#home-carrots', '#home-pond', '#home-tree'])
  expect(ids.markup.map(c => c.startLine)).toEqual([402, 405, 408])
  expect(ids.scripts.map(c => c.startLine)).toEqual(expect.arrayContaining([465, 470, 475, 545, 619]))
  const shop = locate('tailor/竹', ['#deliverBtn', '.scene-card', '.book-page'])
  expect(shop.styles.map(c => c.startLine)).toEqual(expect.arrayContaining([30, 31]))
})

it('continues a long load-only success with its receipt and no request for fault evidence', () => {
  const source = '<p>' + '正文'.repeat(2100) + '</p>'
  const inspection = { ...inspect(), source }
  const result = frame({ savedPage: page.path, missing: [] })
  const sent = reviewMessages([], [], { callId: 'create', path: page.path, start: 0, result,
    draft: pageDraftPreview(inspection, 4000) })
  expect(JSON.parse(String(sent[1].content))).toEqual(result)
  expect(JSON.stringify(sent)).not.toMatch(/切片|补充同版观察|正文/)

  expect(pageDraftPreview({ ...inspection, missing: ['step.js'] }, 4000)?.faultSlice?.fault).toBe('confirmed_defect')
  expect(pageDraftPreview({ ...inspection, page: { ...page, steps: [{ action: 'click', target: { label: '继续' } }] } }, 4000)
    ?.faultSlice?.fault).toBe('not_dispatched')
})

it('returns a directed repair packet instead of a truncated unrelated script prefix', () => {
  const source = '<script>/*' + 'noise'.repeat(1500) + '*/</script><style>#art{inset:0}</style><svg id="art"></svg>'
  const draft = pageDraftPreview(failed(source), 2000)
  expect(draft).toMatchObject({ faultSlice: { path: page.path, identity, fault: 'confirmed_defect', styles: [span(source, '#art{inset:0}')] } })
  expect(JSON.stringify(draft)).not.toContain('noise')
  expect(pageDraftPreview({ ...inspect(), source: '<p>ok</p>' }, 2000)).toEqual({ source: '<p>ok</p>' })
})

// R2. jsdom supplies DOM semantics. Explicit geometry and center hits model
// the browser's layout results, including a painted br and a pseudo-element.
function preview(content: string, hit: string) {
  const { window } = new JSDOM(content, { runScripts: 'outside-only', url: 'https://preview.test/' })
  window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
  window.HTMLBRElement.prototype.getClientRects = function () {
    return [this.getBoundingClientRect()] as unknown as DOMRectList
  }
  window.document.elementFromPoint = () => window.document.querySelector(hit)
  const sample = () => window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
  const prepare = ({ path, fingerprint }: Pick<HtmlPageState['elements'][number], 'path' | 'fingerprint'>) =>
    window.eval(htmlActionScript({ type: 'click', path, fingerprint })) as HtmlPageActionResult
  return { window, sample, prepare }
}

it('B1 resolves ID lists in their own root before title and keeps painted text independent', async () => {
  const { window, sample } = preview(`<span id="n">红布</span><span aria-hidden="true" id="h">装饰</span>
    <button aria-labelledby="n" title="说明"><span aria-hidden="true">🧵</span></button>
    <button aria-label="  " aria-labelledby="missing h n" title="说明">送</button>
    <button aria-label="确定" aria-labelledby="n">选</button><div id="host"></div>`, 'button')
  try {
    const root = window.document.querySelector('#host')!.attachShadow({ mode: 'open' })
    root.innerHTML = '<span id="n">蓝布</span><button aria-labelledby="n">选</button>'
    const state = sample()
    const buttons = state.elements.filter(e => e.tag === 'button')
    expect(buttons).toMatchObject([{ label: '红布', text: '🧵' }, { label: '装饰 红布', text: '送' },
      { label: '确定' }, { label: '蓝布' }])
    const elements = state.elements.map((e, i) => ({ ...e, handle: String(i) }))
    const act = vi.fn(async () => frame({ actionReceipt: receipt }))
    await executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' } }] },
      async () => frame({ elements }), act, () => null)
    expect(act).toHaveBeenCalledWith(0, 'view.click', { handle: String(state.elements.indexOf(buttons[0]!)) })
  } finally { window.close() }
})

it('B1 ignores a painted aria-hidden br only for the name', () => {
  const { window, sample } = preview('<button>小<span aria-hidden="TRUE">兔<br></span>兔</button><button>小<br>兔</button>', 'button')
  try { expect(sample().elements).toMatchObject([{ label: '小兔', text: '小兔 兔' }, { label: '小 兔' }]) }
  finally { window.close() }
})

it('B2 reports the same ancestor pseudo-element obstruction during observation and click preparation', () => {
  const { state, click } = observe('<div id="wrap"><button>交付</button></div>', '#wrap')
  const hit = { blockedBy: 'div#wrap', blocker: { tag: 'div', id: 'wrap', rect } }
  expect(click).toMatchObject({ applied: false, reason: 'covered-element', ...hit })
  expect(state.observationIssues).toMatchObject([{ kind: 'control-center-covered', target: '交付', ...hit }])
})

it('N1 preserves the other control name and its painted hit geometry', () => {
  const { state } = observe('<button>交付</button><button id="next">下一位</button>', '#next')
  expect(state.observationIssues).toMatchObject([{ kind: 'control-center-hit-other', target: '交付', hitTarget: '下一位',
    blocker: { tag: 'button', id: 'next', rect } }])
})

it.each([
  '<input aria-label="同意" id="x" type="checkbox"><label for="x">同意</label>',
  '<label><input aria-label="同意" type="radio"><span>同意</span></label>',
])('B3 accepts only an associated native label as a proxy: %s', html => {
  const { window, sample, prepare } = preview(html, html.includes('span') ? 'span' : 'label')
  try {
    const state = sample()
    const input = state.elements.find(e => e.tag === 'input')!
    expect(state.observationIssues).toEqual([])
    expect(prepare(input)).toMatchObject({ applied: true })
    window.document.querySelector('label')!.htmlFor = 'elsewhere'
    expect(sample().observationIssues).toContainEqual(expect.objectContaining({ target: '同意' }))
    expect(prepare(input)).toMatchObject({ applied: false, reason: 'covered-element' })
  } finally { window.close() }
})

it.each(['<dialog open><button id="ok">完成</button></dialog>', '<div aria-modal="true"><span id="ok">说明</span></div>'])(
  'B3 retains modal context on background hits in %s', modal => {
    const { state, click } = observe('<button>开始</button>' + modal, '#ok')
    expect(state.observationIssues).toContainEqual(expect.objectContaining({ target: '开始', modalBackground: true }))
    expect(pageVerdict(inspect(undefined, frame({ observationIssues: state.observationIssues })))).toMatchObject({ status: 'passed' })
    expect(click).toMatchObject({ applied: false, reason: 'covered-element' })
  })

it('B3 scopes historical hits to the next action and retains final and load-only defects', async () => {
  const open = item('open', 'button', '开始'), close = item('close', 'button', '完成')
  const historical = { ...cover, target: '开始' }
  const path = (middle: object, final?: object) => executeViewCheck({ steps: [
    { action: 'click', target: { label: '开始' }, expect: { label: '完成' } },
    { action: 'click', target: { label: '完成' }, expect: { text: '结束' } },
  ] }, async () => frame({ elements: [open] }), async index => index === 0
    ? frame({ actionReceipt: receipt, elements: [open, close], observationIssues: [middle] })
    : frame({ actionReceipt: receipt, elements: [open, item('end', 'output', '结束')], observationIssues: final ? [final] : [] }), () => null)
  const passed = await path(historical)
  expect(passed).toMatchObject({ data: { check: { status: 'passed' } } })
  expect(pageVerdict(inspect(passed)).status).toBe('passed')
  expect(pageVerdict(inspect(await path({ ...historical, modalBackground: true }))).status).toBe('passed')
  for (const inspection of [
    inspect(await path({ ...cover, target: '完成' })),
    inspect(await path(historical, cover)),
    inspect(undefined, frame({ observationIssues: [cover] })),
    { ...inspect(), observations: [frame({ observationIssues: [cover] }), frame()] },
  ]) expect(pageVerdict(inspection)).toMatchObject({ status: 'failed', fault: 'confirmed_defect' })
})

it('B3 does not clear an explicit covered action with a later successful step', () => {
  const blocked = { kind: 'error', code: 'rejected', message: '遮挡',
    data: { actionReceipt: { ...receipt, reason: 'covered-element', application: 'not_applied' } } }
  const steps = [{ index: 0, target: { label: '交付' }, result: blocked }, { index: 1, result: frame({ actionReceipt: receipt }) }]
  expect(pageVerdict(inspect(frame({ check: { status: 'passed', steps } })))).toMatchObject({ status: 'failed', fault: 'confirmed_defect' })
})

it.each([false, true])('B4 compares the live node across real consumed handles (replacement=%s)', async replace => {
  const { window, sample, prepare } = preview('<button onclick="this.textContent=0">计数</button>', 'button')
  const lease = { ...identity, leaseId: 'l', loadId: 'load', bindingVersion: 1, url: window.location.href }
  const context = { lease, tabId: 't', webContentsId: 1, bindingPath: page.path }
  const service = new HtmlActionService({ images: new ObservationImageStore(),
    preview: { automationContext: async () => context, automationContextForDocument: async () => context },
    frames: { frameToken: async () => 'f', observe: async () => sample(),
      capture: async () => { throw new Error('unexpected screenshot') },
      act: async (_context, _token, input) => {
        const result = prepare(input)
        if (result.applied) {
          const button = window.document.querySelector('button')!
          window.Function(button.getAttribute('onclick')!).call(button)
          if (replace) button.replaceWith(button.cloneNode(true))
        }
        return result
      },
      navigate: async () => {}, onDiagnostic: () => () => {} } })
  try {
    await service.beginDocumentRun('r', identity)
    const before = await service.observe('r', { detail: 'state' })
    const handle = before.elements[0]!.handle
    const checked = await executeViewCheck({ detail: 'state', steps: [
      { action: 'click', target: { label: '计数' }, expect: { label: '1' } },
    ] }, async () => ({ kind: 'read', data: before }), async (_, __, input) => {
      const data = await service.executeDocumentAction('r', identity, { name: 'html.click', input, operationId: 'click' })
      if (!('elements' in data)) throw new Error('missing post-action frame')
      expect(data.elements[0]!.handle).not.toBe(handle)
      expect(data.elements[0]!.label).toBe('0')
      expect(data.elements[0]).not.toHaveProperty('nodeId')
      expect(service.sameControl('r', handle, data.elements[0]!.handle)).toBe(!replace)
      return { kind: 'read', data }
    }, () => null, undefined, (a, b) => service.sameControl('r', a, b))
    expect(service.viewActionElements('r', handle)).toBeUndefined()
    expect(() => service.click('r', { operationId: 'repeat', handle })).toThrow(/过期/)
    expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
      steps: [{ expectation: { reason: 'label-not-observed' }, changes: { appeared: ['0'], disappeared: ['计数'] } }] } } })
  } finally { service.dispose(); window.close() }
})

it('B5 preserves a continuous inline negative as one text assertion boundary', async () => {
  const { state } = observe('<p>未<span>通过</span></p><button>详情</button><p>下一项</p>', 'button')
  expect(state.structure).toEqual(['未通过', '详情', '下一项'])
  expect(state.elements.map(e => e.text)).not.toContain('通过')
  const checked = await action([item('a')], state.elements.map((e, i) => ({ ...e, handle: String(i) })), { text: '通过' }).result
  expect(checked).toMatchObject({ data: { check: { status: 'unverified' } } })
})

it('B5 does not prove an input transition with a preexisting unrelated assertion', async () => {
  const elements = [{ ...item('entry', 'input', '答案'), editable: true, value: '' }, item('result', 'output', '通过')]
  for (const expected of [{ text: '通过' }, { label: '通过' }]) {
    const checked = await executeViewCheck({ steps: [{ action: 'input', target: { label: '答案' }, value: '甲', expect: expected }] },
      async () => frame({ elements }), async () => frame({ actionReceipt: { ...receipt, goal: 'achieved' },
        elements: [{ ...elements[0], value: '甲' }, elements[1]] }), () => null)
    expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
      steps: [{ expectation: { reason: 'already-matched' } }] } } })
    expect(pageVerdict(inspect(checked))).toMatchObject({ status: 'partial', detail: expect.stringContaining('操作前页面已满足') })
  }
})

it.each(['3 / 3', '3/3', '进度 3/3', 'Gate B 16:30', '耗时 01:23:45', '⭐ 3/3', '小兔已上船，01:23'])(
  'compares the requested reading %s by its full text or label without deciding its meaning', async text => {
    const output = item('out', 'output', text)
    for (const expectReading of [{ text }, { label: text }]) {
      const changed = await action([item('a')], [output], expectReading).result
      expect(changed).toMatchObject({ data: { actionReceipt: { goal: 'unverified' },
        check: { status: 'passed', matchedSteps: [0] } } })
      const unchanged = await action([item('a'), output], [output], expectReading).result
      expect(unchanged).toMatchObject({ data: { check: { status: 'unverified', matchedSteps: [],
        steps: [{ expectation: { reason: 'already-matched' } }] } } })
    }
  })

it('B5 accepts a full sentence that also reports a score', async () => {
  const text = '小船已经载着小兔过河，到家进度 3/3'
  const checked = await action([item('a')], [item('result', 'output', text)], { text }).result
  expect(checked).toMatchObject({ data: { check: { status: 'passed' } } })
})

it.each([
  ['小兔', '', '<span aria-hidden="true">兔<br></span>小<b>兔</b>'],
  ['A&B', '', 'A&amp;B'],
  ['红 布', 'aria-labelledby="a b" title="错"', '按下'],
  ['选中', 'aria-label="选中" aria-labelledby="a b"', '按下'],
  ['说明', 'title="说明"', '按下'],
])('B6 binds %s to its own raw handler and CSS without selector hints', (label, attrs, inner) => {
  const handler = 'go(&quot;r&quot;)', tag = '<button id="r" ' + attrs + ' onclick="' + handler + '">'
  const source = '<style>#r{position:absolute}</style>' + tag + inner + '</button>' +
    '<span id="a" aria-hidden="true">红</span><span id="b">布</span><button onclick="wrong()"></button>'
  const inspection = { ...inspect(), page: { ...page, steps: [{ action: 'click', target: { label } }] }, source }
  const slice = slicePageFault(inspection, {}, 4000)
  expect(slice.markup).toContainEqual(span(source, tag))
  expect(slice.styles).toContainEqual(span(source, '#r{position:absolute}'))
  expect(slice.scripts).toEqual([span(source, handler)])
  expect(scripts(source).inputs[0]!.label).toBe(label)
})

it('N4 retains original candidates and references despite a 5000-character input', () => {
  const source = '<style>#art{inset:0}</style><svg id="art"></svg>' + '<!--' + '.'.repeat(4100) + '-->'
  const steps = [{ action: 'input', target: { label: '答案' }, value: '甲'.repeat(5000) }]
  const inspection = { ...failed(source), page: { ...page, steps } }
  const slice = slicePageFault(inspection, { frames: ['source-frame'] }, 4000)
  expect(JSON.stringify(slice).length).toBeLessThanOrEqual(4000)
  expect(slice.actions).toMatchObject([{ action: 'input', target: { label: '答案' }, value: expect.anything() }])
  expect(slice.frames).toEqual(['source-frame'])
  expect(slice.styles).toContainEqual(span(source, '#art{inset:0}'))
  expect(pageDraftPreview(inspection, 4000)?.faultSlice?.styles).toContainEqual(span(source, '#art{inset:0}'))
  expect(steps[0]!.value).toHaveLength(5000)
})

it.each([
  ['x.js', 'other/x.js', 'module', false],
  ['./x.js', 'pages/x.js', 'module', true],
  ['../lib/x.js', 'lib/x.js', 'module', true],
  ['x.js', 'pages/x.js', 'style', false],
] as const)('N5 resolves %s relative to the entry and checks %s as %s', (ref, file, kind, present) => {
  const source = '<script src="' + ref + '"></script>'
  const inspection = { ...failed(source), page: { ...page, path: 'pages/index.html' } }
  const js = 'art.hidden = true;'
  const slice = slicePageFault(inspection, { terms: ['art'], external: [{ file, kind, source: js }] })
  expect(slice.unmapped.some(e => e.reason === 'unavailable')).toBe(!present)
  if (present) expect(slice.scripts).toContainEqual(span(js, js, file))
  else expect(slice.scripts).toEqual([])
})

it.each(['(0, eval)("art")', 'eval("art"+suffix)', 'new Function("art"+suffix)'])(
  'N6 excludes generated argument subtrees of %s without losing adjacent authored code', expr => {
    const source = '<script>' + expr + ';art.hidden = false;</script>'
    const slice = slicePageFault(failed(source), { terms: ['art'] })
    expect(slice.unmapped).toContainEqual({ file: page.path, reason: 'dynamic' })
    expect(slice.scripts).toEqual([span(source, 'art.hidden = false;')])
  })

it('N7 retains dispatch uncertainty during revision drift without mapping stale evidence', () => {
  const changed = { ...identity, revision: 5 }
  for (const sent of [true, false]) {
    const checked = frame({ identity: changed, ...(sent && { actionReceipt: receipt }),
      check: { status: 'unverified', fault: sent ? 'dispatched_unverified' : 'not_dispatched', steps: [] } })
    const inspection = { ...inspect(checked), source: '<style>#art{inset:0}</style>' }
    const verdict = pageVerdict(inspection)
    expect(verdict.status).toBe('partial')
    if (sent) expect(verdict.fault).toBe('dispatched_unverified')
    else expect([undefined, 'not_dispatched']).toContain(verdict.fault)
    expect(slicePageFault(inspection, { selectors: ['#art'] }).styles).toEqual([])
  }
})

// R3. The original desktop sample from the 竹 offline loop, combined with
// a successful interaction on a separate mobile viewport.
it('R3 B3-R2a retains the desktop SVG obstruction after two successful mobile actions', async () => {
  const ancestors = ['#guestFigure', '.guest-figure', '.scene-card', '#storyPage', '.book-page', '.book']
  const svg = { tag: 'svg', id: '', className: '', ancestors,
    rect: { x: 562.734375, y: 232.265625, width: 361.171875, height: 451.46875 } }
  const path = { ...svg, tag: 'path',
    rect: { x: 612.8971557617188, y: 422.38446044921875, width: 260.84637451171875, height: 214.69659423828125 } }
  const delivery = { kind: 'control-center-covered', target: '交给客人', blockedBy: 'svg', blocker: svg }
  const desktop = frame({ viewport: { width: 1280, height: 800 }, observationIssues: [
    { ...delivery, target: '玫瑰红布' }, { ...delivery, target: '星星图案', blockedBy: 'path', blocker: path }, delivery,
  ] })
  const viewport = { width: 390, height: 844 }
  const mobile = frame({ viewport, elements: [item('blue', 'button', '湖水蓝布')] })
  const checked = await executeViewCheck({ viewport, steps: [
    { action: 'click', target: { label: '湖水蓝布' }, expect: { label: '交给客人' } },
    { action: 'click', target: { label: '交给客人' }, expect: { text: '完成' } },
  ] }, async () => mobile, async index => frame({ viewport, actionReceipt: receipt,
    elements: [index ? item('end', 'output', '完成') : item('deliver', 'button', '交给客人')] }), () => null)
  expect(checked).toMatchObject({ data: { check: { status: 'passed' } } })
  expect(pageVerdict({ ...inspect(checked), observations: [desktop, mobile] })).toMatchObject({
    status: 'failed', fault: 'confirmed_defect', issue: delivery, detail: expect.stringContaining('1280×800') })
  const unrelated = { ...delivery, target: '玫瑰红布' }
  const image = frame({ viewport: { width: 1280, height: 800 }, quickFacts: { render: 'captured', issues: [unrelated] } })
  expect(pageVerdict({ ...inspect(checked), observations: [mobile, image] })).toMatchObject({
    status: 'failed', fault: 'confirmed_defect', issue: unrelated })
})

it.each([true, false])('R3 B3-R2b distinguishes the covered link from the selected button (modal=%s)', async modal => {
  const { window, sample } = preview('<a href="#">确认</a><div' + (modal ? ' aria-modal="true"' : '') +
    '><button>确认</button></div>', 'button')
  try {
    const state = sample()
    const elements = state.elements.map(e => ({ ...e, handle: e.tag }))
    expect(state.observationIssues).toMatchObject([{ target: '确认', targetRole: 'link', hitTarget: '确认',
      ...(modal && { modalBackground: true }) }])
    const initial = frame({ elements, observationIssues: state.observationIssues })
    const act = vi.fn(async () => frame({ actionReceipt: receipt, elements: [item('end', 'output', '关闭')] }))
    const checked = await executeViewCheck({ steps: [
      { action: 'click', target: { label: '确认', role: 'button' }, expect: { text: '关闭' } },
    ] }, async () => initial, act, () => null)
    expect(act).toHaveBeenCalledWith(0, 'view.click', { handle: 'button', expect: { text: '关闭' } })
    expect(checked).toMatchObject({ data: { check: { status: 'passed' } } })
    expect(pageVerdict(inspect(checked, modal ? initial : frame())).status).toBe('passed')
  } finally { window.close() }
})

it.each(['', ' style="display:none"', ' aria-hidden="true"'])(
  'R3 B1-R2 excludes hidden descendants but keeps direct reference text (%s)', async attrs => {
    const { window, sample } = preview('<span id="n"' + attrs + '>红布<i hidden>秘密</i><i aria-hidden="true">饰</i></span>' +
      '<button aria-labelledby="n">选</button>', 'button')
    try {
      const elements = sample().elements.map(e => ({ ...e, handle: e.tag }))
      const act = vi.fn(async () => frame({ actionReceipt: receipt }))
      await executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' } }] }, async () => frame({ elements }), act, () => null)
      expect(elements.find(e => e.tag === 'button')).toMatchObject({ label: '红布', text: '选' })
      expect(act).toHaveBeenCalledWith(0, 'view.click', { handle: 'button' })
    } finally { window.close() }
  })

it.each([
  ['计数', '0', '1', false, false],
  ['0', '1', '2', true, false],
  ['计数', '0', '1', true, true],
  ['播放提示音', '播放提示音', '提示已播放', false, false],
] as const)('keeps a clicked caption %s -> %s distinct from an absent page label %s', async (before, actual, expected, prose, role) => {
  const extra = prose ? [item('help', 'p', '说明')] : []
  const checked = await executeViewCheck({ steps: [{ action: 'click', target: { label: before },
    expect: { label: expected, ...(role && { role: 'button' }) } }] },
  async () => frame({ elements: [item('old', 'button', before), ...extra] }),
  async () => frame({ elements: [...extra, item('new', 'button', actual)], actionReceipt: receipt }), () => null,
  undefined, (a, b) => a === 'old' && b === 'new')
  expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
    steps: [{ expectation: { reason: 'label-not-observed' }, changes: {
      appeared: before === actual ? [] : [actual], disappeared: before === actual ? [] : [before],
    } }] } } })
  expect(pageVerdict(inspect(checked)).status).toBe('partial')
})

it.each([
  ['未<span>通过</span>', ['未通过']],
  ['<span>未</span><span>通过</span>', ['未通过']],
  ['<p>未<span hidden onclick="x()"></span><span>通过</span></p>', ['未通过']],
  ['<p>通<button>取消</button>过</p>', ['通', '取消', '过']],
] as const)('R3 B5-R2 respects visible text runs in %s', async (html, runs) => {
  const { window, sample } = preview(html, 'button')
  try {
    const state = sample()
    const elements = state.elements.map((e, i) => ({ ...e, handle: String(i) }))
    expect(state.structure).toEqual(runs)
    expect(elements.map(e => e.text)).not.toContain('通过')
    expect(await action([item('a')], elements, { text: '通过' }).result).toMatchObject({
      data: { check: { status: 'unverified', fault: 'dispatched_unverified' } } })
    for (const text of runs) expect(await action([item('a')], elements, { text }).result)
      .toMatchObject({ data: { check: { status: 'passed' } } })
  } finally { window.close() }
})

it('stops on an explicit control value mismatch even if another element shows the requested value', async () => {
  const act = vi.fn(async () => frame({ actionReceipt: receipt, elements: [
    item('a'), item('score', 'output', '3 / 3'), { ...item('count', 'input', '计数'), value: '2 / 3' },
  ] }))
  const checked = await executeViewCheck({ steps: [
    { action: 'click', target: { label: '红布' }, expect: { label: '计数', value: '3 / 3' } },
    { action: 'click', target: { label: '红布' } },
  ] }, async () => frame({ elements: [item('a')] }), act, () => null)
  expect(act).toHaveBeenCalledOnce()
  expect(checked).toMatchObject({ data: { check: { status: 'failed', fault: 'confirmed_defect',
    steps: [{ expectation: { status: 'mismatch', actual: '2 / 3' } }] } } })
})

it.each(['text', 'label'] as const)('R3 B5-R2 does not certify a remaining preexisting %s after input', async field => {
  const entry = { ...item('field', 'input', '答案'), editable: true, value: '' }
  const prior = item('result', 'output', '通过')
  const checked = await executeViewCheck({ steps: [{ action: 'input', target: { label: '答案' }, value: '甲',
    expect: field === 'label' ? { label: '通过' } : { text: '通过' } }] },
  async () => frame({ elements: [entry, prior, item('other', 'p', '通过')] }),
  async () => frame({ actionReceipt: { ...receipt, goal: 'achieved' }, elements: [{ ...entry, value: '甲' }, prior] }), () => null)
  expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
    steps: [{ expectation: { reason: 'already-matched' } }] } } })
})

function blockedDelivery(source: string, start = false) {
  const steps = [...(start ? [{ action: 'click', target: { label: '开始' } }] : []),
    { action: 'click', target: { label: '交付', role: 'button' } }]
  const blocked = { kind: 'error', code: 'rejected', message: '遮挡',
    data: { actionReceipt: { ...receipt, reason: 'covered-element', application: 'not_applied' } } }
  const checked = frame({ check: { status: 'failed', fault: 'confirmed_defect', steps: steps.map(({ target }, index) => ({
    index, target, tool: 'view.click', result: index === steps.length - 1 ? blocked : frame({ actionReceipt: receipt }),
  })) } })
  const draft = pageDraftPreview({ ...inspect(checked), source: source + '<!--' + '.'.repeat(4100) + '-->', page: { ...page, steps } }, 4000)
  if (!draft || !('scriptPreview' in draft)) throw new Error('Missing handler preview')
  return draft
}

it('R3 B6-R2 prioritizes a revealed button and its own style and handler', () => {
  const tag = '<button id="r" onclick="go()">'
  const source = '<button onclick="p.hidden=false">开始</button><div id="p" hidden>' + tag + '交付</button></div><style>#r{color:red}</style>'
  const draft = blockedDelivery(source, true)
  expect(draft.faultSlice.markup).toContainEqual(span(source, tag))
  expect(draft.faultSlice.styles).toContainEqual(span(source, '#r{color:red}'))
  expect(draft.scriptPreview).toBe('go()')
  expect(scripts(source).inputs[1]?.label).toBe('交付')
})

it.each(['button', 'span role="button"'])('R3 B6-R2 prefers the requested %s over a namesake link', tag => {
  const source = '<a href="#" onclick="wrong()">交付</a><' + tag + ' onclick="right()">交付</' + tag.split(' ')[0] + '>'
  expect(blockedDelivery(source).scriptPreview).toBe('right()')
})

it('R3 N4 bounds missing and unmapped summaries while retaining CSS with twenty long external paths', () => {
  const links = Array.from({ length: 20 }, (_, i) => '<script src="' + i + '/' + 'a'.repeat(210) + '.js"></script>')
  const source = links.join('') + '<style>#art{inset:0}</style><svg id="art"></svg>'
  const slice = slicePageFault(failed(source), {}, 4000)
  expect(JSON.stringify(slice).length).toBeLessThanOrEqual(4000)
  expect(slice.unmapped).toContainEqual(expect.objectContaining({ reason: 'unavailable' }))
  expect(slice.missing.join('')).toMatch(/\d+/)
  expect(slice.styles).toContainEqual(span(source, '#art{inset:0}'))
})

it('R4 B5-R3b splits status text at a visible input with no text children', async () => {
  const { window, sample } = preview('<p role="status">通<input type="button" value="取消">过</p>', 'input')
  try {
    const state = sample()
    const elements = state.elements.map(e => ({ ...e, handle: e.tag }))
    expect(state.structure).toEqual(['通', '过'])
    expect(elements.find(e => e.role === 'status')?.textRuns).toEqual(['通', '过'])
    expect(await action([item('go')], elements, { text: '通过' }).result).toMatchObject({
      data: { check: { status: 'unverified', steps: [{ expectation: { reason: 'text-not-observed' } }] } } })
  } finally { window.close() }
})

it('matches the complete status, its separate lines and spaced value fields without accepting inline fragments', async () => {
  const { window, sample } = preview(`<div role="status">
    <p><strong id="total">已选 0 处 · 预计 0 分钟</strong> <span id="crossing" hidden>（含过河 10 分钟）</span></p>
    <p id="places">未选择</p><p>仅本次有效</p></div>`, 'strong')
  try {
    const elements = () => sample().elements.map(e => ({ ...e, handle: e.tag }))
    const check = (before: ReturnType<typeof elements>, text: string) => action([item('go'), ...before], elements(), { text }).result
    const doc = window.document, initial = elements()
    const total = doc.querySelector('strong')!, places = doc.getElementById('places')!, crossing = doc.getElementById('crossing')!
    total.textContent = '已选 1 处 · 预计 15 分钟'
    places.textContent = '白帆栈桥'
    expect(await check(initial, total.textContent)).toMatchObject({ data: { check: { status: 'passed' } } })
    const absent = { data: { check: { status: 'unverified', steps: [{ expectation: { reason: 'text-not-observed' } }] } } }
    expect(await check(initial, '预计 15 分钟')).toMatchObject(absent)
    expect(await check(initial, crossing.textContent!)).toMatchObject(absent)
    const one = elements()
    total.textContent = '已选 2 处 · 预计 45 分钟'
    places.textContent = '白帆栈桥、风铃渡'
    crossing.hidden = false
    const line = total.textContent + ' ' + crossing.textContent
    for (const text of [total.textContent, line, line + ' 白帆栈桥、风铃渡 仅本次有效'])
      expect(await check(one, text)).toMatchObject({ data: { check: { status: 'passed' } } })
    expect(await check(one, '仅本次有效')).toMatchObject({ data: { check: { status: 'unverified',
      steps: [{ expectation: { reason: 'already-matched' } }] } } })
    total.textContent = line
    crossing.hidden = true
    expect(await check(one, '已选 2 处 · 预计 45 分钟')).toMatchObject(absent)
    doc.querySelector('p')!.innerHTML = '未<strong id="verdict">通过</strong>'
    expect(await check(one, '通过')).toMatchObject(absent)
  } finally { window.close() }
})

it('R4 B5-R3b counts visible runs across a wrapper-only change', async () => {
  const { window, sample } = preview('<p>通过<button>取消</button>通过</p>', 'button')
  try {
    const before = sample()
    window.document.querySelector('p')!.innerHTML = '通过<button>取消</button><span>通过</span>'
    const after = sample()
    expect(before.structure).toEqual(['通过', '取消', '通过'])
    expect(after.structure).toEqual(before.structure)
    const elements = (state: HtmlPageState) => state.elements.map(e => ({ ...e, handle: e.tag }))
    const checked = await action([item('go'), ...elements(before)], elements(after), { text: '通过' }).result
    expect(checked).toMatchObject({ data: { check: { status: 'unverified', steps: [{ expectation: { reason: 'already-matched' } }] } } })
  } finally { window.close() }
})

it.each(['unrelated', 'unchanged', 'different control', 'new write'])(
  'R4 B5-R3b checks the complete label and value before crediting input (%s)', async scenario => {
    const score = { ...item('old', 'input', '成绩'), editable: true, value: '100' }
    const zero = { ...score, handle: 'zero', value: '0' }
    const answer = { ...item('answer', 'input', '答案'), editable: true, value: '' }
    const selected = scenario === 'unrelated' ? answer : scenario === 'unchanged' ? score : zero
    const value = selected === answer ? '甲' : '100'
    const checked = await executeViewCheck({ steps: [{ action: 'input', target: { handle: selected.handle }, value,
      expect: { label: '成绩', value: '100' } }] }, async () => frame(),
    async () => frame({ actionReceipt: { ...receipt, goal: 'achieved' }, elements: [
      ...(selected === answer ? [{ ...answer, value }] : []), { ...score, handle: 'after' },
    ] }), () => null, () => [answer, score, zero],
    (a, b) => a === (scenario === 'new write' ? 'zero' : 'old') && b === 'after')
    expect(checked).toMatchObject({ data: { check: scenario === 'new write'
      ? { status: 'passed', steps: [{ expectation: { status: 'matched', actual: '100' } }] }
      : { status: 'unverified', fault: 'dispatched_unverified', steps: [{ expectation: { reason: 'already-matched' } }] } } })
  })

it.each(['<div role="dialog" aria-modal="true">', '<dialog open>'])(
  'R4 B3-R3 handles a sibling scrim outside %s', async opening => {
    const { window, sample, prepare } = preview('<a href="#">开始</a><div class="scrim" aria-hidden="true"></div>' +
      opening + '<button>确认</button>' + (opening === '<dialog open>' ? '</dialog>' : '</div>'), '.scrim')
    try {
      const button = window.document.querySelector('button')!
      button.getBoundingClientRect = () => new window.DOMRect(200, 12, 100, 40)
      window.document.elementFromPoint = x => x > 200 ? button : window.document.querySelector('.scrim')
      const state = sample()
      expect(prepare(state.elements.find(e => e.tag === 'button')!).applied).toBe(true)
      expect(prepare(state.elements.find(e => e.tag === 'a')!)).toMatchObject({ applied: false, reason: 'covered-element' })
      expect(state.observationIssues).toMatchObject([{ kind: 'control-center-covered', target: '开始', modalBackground: true }])
      const initial = frame({ elements: state.elements.map(e => ({ ...e, handle: e.tag })), observationIssues: state.observationIssues })
      const checked = await executeViewCheck({ steps: [{ action: 'click', target: { label: '确认' }, expect: { text: '关闭' } }] },
        async () => initial, async () => frame({ actionReceipt: receipt, elements: [item('end', 'output', '关闭')] }), () => null)
      expect(pageVerdict(inspect(checked, initial)).status).toBe('passed')
      button.parentElement!.style.display = 'none'
      expect(pageVerdict(inspect(undefined, frame({ observationIssues: sample().observationIssues }))))
        .toMatchObject({ status: 'failed', fault: 'confirmed_defect' })
    } finally { window.close() }
  })

it.each([
  ['input', '答案', '甲', '通过', true],
  ['click', '播放提示音', '暂停', '提示已播放', false],
  ['click', '0', '1', '2', true],
] as const)('R4 B4-R3 keeps %s changing %s to %s unverified for missing %s', async (kind, before, after, expected, editable) => {
  const control = (label: string) => ({ ...item('same', editable ? 'div' : 'button', label, editable ? 'textbox' : 'button'), editable })
  const step = { target: { label: before }, expect: { label: expected } }
  const checked = await executeViewCheck({ steps: [kind === 'input' ? { ...step, action: kind, value: after } : { ...step, action: kind }] },
    async () => frame({ elements: [control(before)] }),
    async () => frame({ elements: [control(after)], actionReceipt: kind === 'input' ? { ...receipt, goal: 'achieved' } : receipt }), () => null)
  expect(checked).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
    steps: [{ expectation: { reason: 'label-not-observed' } }] } } })
  expect(pageVerdict(inspect(checked)).status).toBe('partial')
})

it.each(['hidden', 'collapse'])('R4 B1-R3 skips visibility:%s descendants when resolving the button name', async visibility => {
  const { window, sample } = preview('<span id="n">红布<i style="visibility:' + visibility +
    '">秘密</i></span><button aria-labelledby="n">选</button>', 'button')
  try {
    const elements = sample().elements.map(e => ({ ...e, handle: e.tag }))
    const act = vi.fn(async () => frame({ actionReceipt: receipt }))
    await executeViewCheck({ steps: [{ action: 'click', target: { label: '红布' } }] }, async () => frame({ elements }), act, () => null)
    expect(elements.find(e => e.tag === 'button')).toMatchObject({ label: '红布', text: '选' })
    expect(act).toHaveBeenCalledWith(0, 'view.click', { handle: 'button' })
  } finally { window.close() }
})

it('R4 B3-R4 keeps a real obstruction blocking even when a non-modal dialog is open', () => {
  const { window, sample } = preview('<button>交付</button><svg id="art"></svg><dialog open aria-modal="false">帮助</dialog>', '#art')
  try {
    const dialog = window.document.querySelector('dialog')!
    dialog.getBoundingClientRect = () => new window.DOMRect(400, 12, 120, 60)
    const state = sample()
    expect(state.observationIssues).toMatchObject([{ kind: 'control-center-covered', target: '交付', blockedBy: 'svg#art' }])
    expect((state.observationIssues![0] as { modalBackground?: boolean }).modalBackground).toBeUndefined()
    expect(pageVerdict(inspect(undefined, frame({ observationIssues: state.observationIssues }))))
      .toMatchObject({ status: 'failed', fault: 'confirmed_defect' })
  } finally { window.close() }
})

it('CW01+CW02 omits inline image bytes from faultSlice and observation issue targets in reviewMessages', () => {
  const payload = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
  const dataUrl = 'data:image/png;base64,' + payload
  const faultSlice = slicePageFault({ ...inspect(undefined, frame()), source: '<style>.hero{background:url(' + dataUrl + ')}</style><div class="hero"></div>' },
    { fault: 'confirmed_defect', selectors: ['.hero'] }, 4000)
  expect(JSON.stringify(faultSlice.styles)).toContain(payload)
  const sent = reviewMessages([], [], {
    callId: 'w', path: 'index.html', start: 0,
    result: { kind: 'read', data: { quickFacts: { issues: [{ kind: 'image-load-failed', target: dataUrl }] } } },
    draft: { faultSlice },
  })
  const text = JSON.stringify(sent)
  expect(text).not.toContain(payload)
  expect(text.match(/data:image\/\[omitted\]/g)?.length).toBeGreaterThanOrEqual(2)
  expect(JSON.stringify(faultSlice.styles)).toContain(payload)
  const svgUrl = 'data:image/svg+xml,' + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg'><rect fill='rgb(1,2,3)'/></svg>")
  const svgSlice = slicePageFault({ ...inspect(undefined, frame()), source: '<style>.icon{background:url(' + svgUrl + ') no-repeat}</style><div class="icon"></div>' },
    { fault: 'confirmed_defect', selectors: ['.icon'] }, 4000)
  const svgSent = reviewMessages([], [], {
    callId: 's', path: 'index.html', start: 0,
    result: { kind: 'read', data: { quickFacts: { issues: [{ kind: 'image-load-failed', target: svgUrl }] } } },
    draft: { faultSlice: svgSlice },
  })
  const svgPayload = JSON.parse(svgSent[1].content as string)
  expect(svgPayload.data.quickFacts.issues[0].target).toBe('data:image/[omitted]')
  expect(svgPayload.draft.faultSlice.styles.map((s: { text: string }) => s.text))
    .toEqual(['.icon{background:url(data:image/[omitted]) no-repeat}'])
  const quotedSvgSlice = slicePageFault({ ...inspect(undefined, frame()), source: `<style>.icon{background:url("data:image/svg+xml;charset=utf-8,<svg xmlns='http://www.w3.org/2000/svg'/>") no-repeat}</style><div class="icon"></div>` },
    { fault: 'confirmed_defect', selectors: ['.icon'] }, 4000)
  const quotedSvgSent = reviewMessages([], [], {
    callId: 'q', path: 'index.html', start: 0,
    result: { kind: 'read', data: {} },
    draft: { faultSlice: quotedSvgSlice },
  })
  expect(JSON.parse(quotedSvgSent[1].content as string).draft.faultSlice.styles.map((s: { text: string }) => s.text))
    .toEqual(['.icon{background:url("data:image/[omitted]") no-repeat}'])
  const spacedAndBare = reviewMessages([], [], {
    callId: 'sb', path: 'index.html', start: 0,
    result: { kind: 'read', data: { quickFacts: { issues: [
      { kind: 'image-load-failed', target: 'data:image/png;base64,AAAA failed to load' },
    ] } } },
    draft: { faultSlice: slicePageFault({ ...inspect(undefined, frame()), source: '<style>.icon{background:url(   ' + svgUrl + ')}</style><div class="icon"></div>' },
      { fault: 'confirmed_defect', selectors: ['.icon'] }, 4000) },
  })
  const sbPayload = JSON.parse(spacedAndBare[1].content as string)
  expect(sbPayload.data.quickFacts.issues[0].target).toBe('data:image/[omitted] failed to load')
  expect(sbPayload.draft.faultSlice.styles.map((s: { text: string }) => s.text))
    .toEqual(['.icon{background:url(   data:image/[omitted])}'])
  const spaceAndNested = reviewMessages([], [], {
    callId: 'sn', path: 'index.html', start: 0,
    result: { kind: 'read', data: { quickFacts: { issues: [
      { kind: 'image-load-failed', target: 'data:image/png; base64,AAAA' },
      { kind: 'image-load-failed', target: 'data:image/svg+xml,<svg><svg></svg><text>innerData</text></svg> failed' },
    ] } } },
    draft: { faultSlice: slicePageFault({ ...inspect(undefined, frame()), source: '<style>.icon{background:url("data:image/png; base64,AAAA") no-repeat}</style><div class="icon"></div>' },
      { fault: 'confirmed_defect', selectors: ['.icon'] }, 4000) },
  })
  const snPayload = JSON.parse(spaceAndNested[1].content as string)
  expect(snPayload.data.quickFacts.issues[0].target).toBe('data:image/[omitted]')
  expect(snPayload.data.quickFacts.issues[1].target).toBe('data:image/[omitted] failed')
  expect(JSON.stringify(snPayload)).not.toContain('innerData')
  expect(snPayload.draft.faultSlice.styles.map((s: { text: string }) => s.text))
    .toEqual(['.icon{background:url("data:image/[omitted]") no-repeat}'])
  const r5 = reviewMessages([], [], {
    callId: 'r5', path: 'index.html', start: 0,
    result: { kind: 'read', data: { quickFacts: { issues: [
      { kind: 'image-load-failed', target: 'data:image/svg+xml,<svg><svg/><!-- </svg> --><text>innerData</text></svg> failed' },
      { kind: 'image-load-failed', target: 'data:image/png; base64, AAAA failed' },
      { kind: 'image-load-failed', target: 'metadata:image/png,example' },
    ] } } },
  })
  const r5Issues = JSON.parse(r5[1].content as string).data.quickFacts.issues
  expect(r5Issues.map((i: { target: string }) => i.target)).toEqual([
    'data:image/[omitted] failed',
    'data:image/[omitted] failed',
    'metadata:image/png,example',
  ])
})

it('CW01+CW02 pageFaultSlicer allows empty observations only for confirmed_defect replay', () => {
  const empty = { ...inspect(undefined, frame()), observations: [], checked: undefined, source: '<style>.btn{color:red}</style><button class="btn">提交</button>' }
  const confirmed = slicePageFault(empty, { fault: 'confirmed_defect', selectors: ['.btn'] }, 4000)
  expect(confirmed.styles.map(s => s.text)).toContain('.btn{color:red}')
  const unconfirmed = slicePageFault(empty, { selectors: ['.btn'] }, 4000)
  expect(unconfirmed.styles).toEqual([])
  expect(unconfirmed.missing.length).toBeGreaterThan(0)
})
