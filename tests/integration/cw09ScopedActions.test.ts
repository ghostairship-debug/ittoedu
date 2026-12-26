// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { executeViewCheck, viewCheckInputSchema, viewCheckTargets } from '../../src/core/tools/ViewActionTools'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'

const register = { role: 'button', label: '报名此场' }
const applied = { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' }
const frame = (data: object) => ({ kind: 'read' as const, data })

it('resolves a short visible title on each fresh capture and reports the full control it actually dispatched', async () => {
  const { window } = new JSDOM('<button>🌰 松果 1 克</button><button>⭐ 星灯 4 克</button><output></output>',
    { runScripts: 'outside-only' })
  try {
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    const clicked: string[] = []
    const buttons = window.document.querySelectorAll('button')
    buttons.forEach(button => button.onclick = () => {
      clicked.push(button.textContent!)
      window.document.querySelector('output')!.textContent = String(clicked.length) + ' 件'
    })
    let generation = 0
    const capture = () => {
      const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
      generation++
      return state.elements.map((element, i) => ({ ...element, handle: generation + '-' + i }))
    }
    let elements = capture()
    const result = await executeViewCheck({ steps: [
      { action: 'click', target: { label: '松果' }, expect: { text: '1 件' } },
      { action: 'click', target: { label: '星灯' }, expect: { text: '2 件' } },
    ] }, async () => frame({ elements }), async (_index, _tool, { handle }) => {
      const { path, fingerprint } = elements.find(e => e.handle === handle)!
      const target = path.reduce<Element>((node, i) => node.children[i]!, window.document.documentElement)
      window.document.elementFromPoint = () => target
      expect(window.eval(htmlActionScript({ type: 'click', path, fingerprint }))).toMatchObject({ applied: true })
      ;(target as HTMLButtonElement).click()
      elements = capture()
      return frame({ elements, actionReceipt: applied })
    }, () => null)
    expect(clicked).toEqual(['🌰 松果 1 克', '⭐ 星灯 4 克'])
    expect(result).toMatchObject({ data: { check: { status: 'passed', steps: [
      { target: { label: clicked[0] } }, { target: { label: clicked[1] } },
    ] } } })
  } finally { window.close() }
})

it('prefers full names and never guesses between short titles, other roles or incomplete captures', async () => {
  const button = (label: string, within: string) => ({ label, within, text: label, handle: within,
    role: 'button', tag: 'button', editable: false })
  const queue = [button('🔔 通知（3）', '周六'), button('通知 2 条', '周日')]
  const act = vi.fn(async () => frame({ elements: queue, actionReceipt: applied }))
  const check = (target: { label: string; role?: string; within?: string }, elements = queue, partial = false) =>
    executeViewCheck({ steps: [{ action: 'click', target, expect: { label: '通知' } }] },
      async () => frame({ elements, observationScope: { frames: [{ truncatedElements: Number(partial) }] } }), act, () => null)
  const short = { label: '通知' }
  expect(await check(short)).toMatchObject({ data: { check: { fault: 'not_dispatched', steps: [
    { result: { code: 'view-check-target-ambiguous' }, candidates: [{ handle: '周六' }, { handle: '周日' }] },
  ] } } })
  for (const result of [await check(short, [button('取消通知', '周一')]),
    await check({ label: '通' }, [queue[1]!]), await check({ ...short, role: 'link' }, [queue[1]!]),
    await check(short, [queue[1]!], true)])
    expect(result).toMatchObject({ data: { check: { fault: 'not_dispatched' } } })
  expect(act).not.toHaveBeenCalled()
  const delegated = { ...button('通知', '消息栏'), role: '', tag: 'div' }
  await check(short, [delegated, queue[1]!])
  expect(act.mock.calls).toMatchObject([[0, 'view.click', { handle: '消息栏' }]])
  act.mockClear()
  expect(await check({ ...short, within: '周六' })).toMatchObject({ data: { check: { fault: 'dispatched_unverified',
    steps: [{ expectation: { reason: 'label-not-observed' } }] } } })
  await check(short, [...queue, button('通知', '周一')])
  expect(act.mock.calls).toMatchObject([[0, 'view.click', { handle: '周六' }], [0, 'view.click', { handle: '周一' }]])
})

it('resolves only a unique control under the exact session heading and invalidates a renamed session', async () => {
  const { window } = new JSDOM(['周六场', '周日场'].map(title =>
    `<article role="button"><div><h3>${title}</h3><h3 style="opacity:0">旧场次</h3></div><button>报名此场</button></article>`).join(''),
  { runScripts: 'outside-only' })
  try {
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    window.document.elementFromPoint = () => window.document.querySelector('article:last-child button')
    const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const buttons = state.elements.filter(e => e.tag === 'button').map((e, i) => ({ ...e, handle: String(i) }))
    const targets = ['周六场', '周日场'].map(within => ({ ...register, within }))
    expect(viewCheckTargets(buttons)).toEqual(targets)
    const act = vi.fn(async () => frame({ actionReceipt: applied, elements: [{ ...buttons[1], text: '报名成功' }] }))
    const check = (within?: string, elements = buttons) => executeViewCheck(viewCheckInputSchema.parse({ steps: [
      { action: 'click', target: { ...register, within }, expect: { text: '报名成功' } },
    ] }), async () => frame({ elements }), act, () => null)
    expect(await check()).toMatchObject({ data: { check: { status: 'unverified', fault: 'not_dispatched',
      steps: [{ candidates: targets, result: { code: 'view-check-target-ambiguous' } }] } } })
    expect(await check('周六')).toMatchObject({ data: { check: { fault: 'not_dispatched' } } })
    expect(await check('周日场', buttons.map(e => ({ ...e, within: '周日场' })))).toMatchObject({
      data: { check: { fault: 'not_dispatched' } } })
    expect(act).not.toHaveBeenCalled()
    expect(await check('周日场')).toMatchObject({ data: { check: { status: 'passed', steps: [{ target: targets[1] }] } } })
    expect(act).toHaveBeenCalledExactlyOnceWith(0, 'view.click', { handle: '1', expect: { text: '报名成功' } })
    const { path, fingerprint } = buttons[1]!
    window.document.querySelector('article:last-child h3')!.textContent = '周一场'
    expect(window.eval(htmlActionScript({ type: 'click', path, fingerprint }))).toMatchObject({
      applied: false, reason: 'stale-element' })
  } finally { window.close() }
})

it('reacquires the Saturday button through every card redraw until waitlist, leaving Sunday untouched', async () => {
  const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' })
  try {
    const root = window.document.querySelector('main')!
    const sessions = [{ name: '周六场', count: 13, capacity: 16 }, { name: '周日场', count: 11, capacity: 20 }]
    const waitlist = '本场名额已满，已加入候补名单。'
    const render = (waiting?: number) => {
      root.innerHTML = sessions.map(({ name, count, capacity }, i) =>
        `<article role="button" tabindex="0"><div><div><h3>${name}</h3></div></div>
          <div class="stats"><output>${count}/${capacity - count}</output></div>
          <button class="register" data-signup="${i}">${count < capacity ? '报名此场' : '加入候补'}</button>
          <p aria-live="polite">${waiting === i ? waitlist : ''}</p></article>`).join('')
      root.querySelectorAll('button').forEach((button, i) => {
        button.onclick = () => {
          const session = sessions[i]!
          if (session.count === session.capacity) return render(i)
          session.count++
          render()
        }
      })
    }
    render()
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    const counts: string[][] = []
    const capture = () => {
      counts.push([...root.querySelectorAll('output')].map(e => e.value))
      const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
      return state.elements.map(e => ({ ...e, handle: e.nodeId! }))
    }
    let elements = capture()
    const used = new Set<string>()
    const steps = ['14/2', '15/1', '16/0', waitlist].map((text, i) => ({ action: 'click',
      target: { ...register, within: '周六场', label: i === 3 ? '加入候补' : register.label }, expect: { text } }))
    const result = await executeViewCheck(viewCheckInputSchema.parse({ steps }), async () => frame({ elements }),
      async (_index, _tool, { handle }) => {
        const { path, fingerprint } = elements.find(e => e.handle === handle)!
        const target = path.reduce<Element>((node, i) => node.children[i]!, window.document.documentElement)
        expect(target.matches('button.register')).toBe(true)
        window.document.elementFromPoint = () => target
        expect(window.eval(htmlActionScript({ type: 'click', path, fingerprint }))).toMatchObject({ applied: true })
        used.add(handle)
        ;(target as HTMLButtonElement).click()
        expect(target.isConnected).toBe(false)
        elements = capture()
        return frame({ elements, actionReceipt: applied })
      }, () => null)
    expect(counts).toEqual(['13/3', '14/2', '15/1', '16/0', '16/0'].map(sat => [sat, '11/9']))
    expect(used.size).toBe(4)
    expect(result).toMatchObject({ data: { check: { status: 'passed' } } })
  } finally { window.close() }
})

it('checks repeated document and viewport against the live preview without refreshing its handle', async () => {
  const step = { action: 'click', target: { handle: 'sat' } }
  const viewport = { width: 400, height: 700 }
  const element = { handle: 'sat', tag: 'button', label: '报名', role: 'button', text: '报名', editable: false,
    rect: { x: 10, y: 20, width: 40, height: 20 } }
  const observe = vi.fn(async () => frame({}))
  const act = vi.fn(async () => frame({ actionReceipt: applied }))
  for (const target of [{ path: 'index.html', viewport }, { target: 'other' }]) {
    const input = viewCheckInputSchema.parse({ ...target, steps: [step] })
    for (const [scope, live] of [[false, true], [true, false]]) {
      const result = await executeViewCheck(input, observe, act, () => null, () => live ? [element] : undefined,
        undefined, async () => !!scope)
      expect(result).toMatchObject({ data: { check: { fault: 'not_dispatched', initial: { code: 'observation-stale' } } } })
    }
  }
  expect(await executeViewCheck(viewCheckInputSchema.parse({ steps: [step] }), observe, act, () => null,
    () => [{ ...element, handle: 'new' }])).toMatchObject({
    data: { check: { fault: 'not_dispatched', initial: { code: 'observation-stale' } } },
  })
  expect(act).not.toHaveBeenCalled()
  await executeViewCheck(viewCheckInputSchema.parse({ target: 'same', viewport, steps: [step] }), observe, act,
    () => null, () => [element], undefined, async () => true)
  expect(act).toHaveBeenCalledOnce()
  expect(observe).not.toHaveBeenCalled()
  expect(viewCheckInputSchema.safeParse({ project: 'course', path: 'index.html', steps: [step] }).success).toBe(false)
  expect(viewCheckInputSchema.safeParse({ steps: [{ action: 'click', target: register }, step] }).success).toBe(false)
})

it('blocks the next input stage if onfocus reuses the same field for a different session', () => {
  const { window } = new JSDOM('<article><h3>周六场</h3><input aria-label="姓名"></article>', { runScripts: 'outside-only' })
  try {
    const field = window.document.querySelector('input')!
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    window.document.elementFromPoint = () => field
    const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const { path, fingerprint } = state.elements.find(e => e.tag === 'input')!
    const step = { type: 'input' as const, path, fingerprint, value: '张三' }
    const prepared = window.eval(htmlActionScript(step)) as HtmlPageActionResult
    expect(prepared).toMatchObject({ applied: true, identityFingerprint: expect.any(String) })
    field.onfocus = () => { window.document.querySelector('h3')!.textContent = '周日场' }
    field.focus()
    expect(window.document.activeElement).toBe(field)
    const next = window.eval(htmlActionScript({ ...step, requireFocus: true, expectedIdentity: prepared.identityFingerprint }))
    expect(next).toMatchObject({ applied: false, reason: 'stale-element' })
    expect(field.value).toBe('')
  } finally { window.close() }
})

it('does not infer a successful registration from preexisting text, or replay an unverified click', async () => {
  const control = { ...register, tag: 'button', editable: false, within: '周六场', handle: 'sat', text: '报名此场' }
  const elements = [control, { ...control, handle: 'notice', text: '报名成功', label: '公告', role: 'status', tag: 'p' }]
  const step = { action: 'click', target: { ...register, within: '周六场' }, expect: { text: '报名成功' } }
  const act = vi.fn(async () => frame({ elements, actionReceipt: applied }))
  const result = await executeViewCheck(viewCheckInputSchema.parse({ steps: [step, step] }), async () => frame({ elements }), act, () => null)
  expect(result).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified',
    steps: [{ expectation: { reason: 'already-matched' } }] } } })
  expect(act).toHaveBeenCalledTimes(1)
})
