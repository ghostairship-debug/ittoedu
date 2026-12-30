// @vitest-environment node
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageState, type HtmlScrollCandidate } from '../../src/main/workbench/observation/HtmlActionPageScript'

it('reports only the expanded record when adjacent details stretch to the same height', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(`<!doctype html><style>main { display:flex } details { flex:1; overflow:hidden }</style>
      <main><details><summary>平纸</summary><p>2 枚</p></details>
      <details><summary><span>波纹纸</span></summary>试验记录<div><span>9 枚</span><button aria-label="记录结果"></button></div></details></main>`)
    const read = async () => await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    await page.getByText('平纸').click()
    const first = await read()
    expect(first.structure).toEqual(['平纸', '2 枚', '波纹纸'])
    expect(first.elements.some(element => element.label === '记录结果')).toBe(false)
    const second = first.elements.find(element => element.tag === 'summary' && element.label === '波纹纸')!
    const click = await page.evaluate(htmlActionScript({ type: 'click', path: second.path, fingerprint: second.fingerprint })) as HtmlPageActionResult
    expect(click.applied).toBe(true)
    await page.mouse.click(click.point!.x, click.point!.y)
    const both = await read()
    expect(both.structure).toContain('9 枚')
    expect(both.elements.some(element => element.label === '记录结果')).toBe(true)
  } finally { await browser.close() }
})

it('scopes readings, controls and scroll destinations to the active native dialog until it closes', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(`<!doctype html><output>图表读数 62</output><button>查看图表</button>
      <div style="overflow:hidden;height:0">
        <dialog style="height:120px;overflow:auto">
          <button>返回课堂</button><div style="height:200px">三组发言</div><button>保存发言</button>
        </dialog>
      </div>`)
    const read = async () => await page.evaluate(htmlActionScript({ type: 'observe', scrollTargets: true })) as HtmlPageState
    const locate = htmlActionScript({ type: 'locate', label: '查看图表', action: 'click' })
    const background = (await read()).elements.find(item => item.label === '查看图表')!
    await page.locator('dialog').evaluate(dialog => (dialog as HTMLDialogElement).showModal())
    const state = await read()
    expect(state.structure).toEqual(['返回课堂', '三组发言'])
    expect(state.elements.filter(item => item.interactive).map(item => item.label)).toEqual(['返回课堂'])
    expect(state.scrollTargets).toEqual([{ label: '保存发言', role: 'button' }])
    expect(await page.evaluate(locate)).toEqual([])
    expect(await page.evaluate(htmlActionScript({ type: 'reveal', path: background.path, fingerprint: background.fingerprint })))
      .toMatchObject({ applied: false })
    const back = state.elements.find(item => item.label === '返回课堂')!
    expect(await page.evaluate(htmlActionScript({ type: 'click', path: back.path, fingerprint: back.fingerprint })))
      .toMatchObject({ applied: true })
    await page.keyboard.press('Escape')
    expect((await read()).structure).toEqual(['图表读数 62', '查看图表'])
  } finally { await browser.close() }
})

it('distinguishes identical offscreen choices by their own legends without reporting them as visible', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 500 } })
    await page.setContent(`<!doctype html><div style="height:700px"></div>
      <fieldset><legend>第一句</legend><button>亲见</button></fieldset>
      <fieldset><legend>第二句</legend><button>亲见</button></fieldset>`)
    const read = async () => await page.evaluate(htmlActionScript({ type: 'observe', scrollTargets: true })) as HtmlPageState
    const state = await read()
    expect(state.structure).toEqual([])
    expect(state.scrollTargets?.map(target => target.within)).toEqual(['第一句', '第二句'])
    const choices = await page.evaluate(htmlActionScript({ type: 'locate', label: '亲见', action: 'click' })) as HtmlScrollCandidate[]
    const { path, fingerprint } = choices.find(item => item.within === '第二句')!
    expect(await page.evaluate(htmlActionScript({ type: 'reveal', path, fingerprint }))).toMatchObject({ applied: true })
    expect((await read()).elements.find(item => item.within === '第二句')).toMatchObject({ path, fingerprint })
    await page.locator('legend').last().evaluate(item => { item.textContent = '第三句' })
    expect(await page.evaluate(htmlActionScript({ type: 'click', path, fingerprint }))).toMatchObject({ reason: 'stale-element' })
  } finally { await browser.close() }
})

it('reports only readable status text when the final line barely enters a scroll container', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent('<style>body {margin:0} main {width:200px;overflow:auto} [role=status] {width:5ch;word-break:break-all;font:20px/28px monospace;padding-bottom:50px}</style><main><div role="status">ABCDEFGHIJ</div></main>')
    const lines = await page.getByRole('status').evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element.firstChild!)
      return [...range.getClientRects()].map(rect => ({ top: rect.top, bottom: rect.bottom }))
    })
    expect(lines).toHaveLength(2)
    const read = async (height: number) => {
      await page.locator('main').evaluate((element, pixels) => { element.style.height = pixels + 'px' }, height)
      const snapshot = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
      return snapshot.elements.find(element => element.role === 'status')
    }
    expect(await read(lines[1]!.top + 2)).toMatchObject({ text: 'ABCDE', label: 'ABCDE' })
    // The last line and the scroll clip share their painted edge.
    expect(await read(lines[1]!.bottom - 1 / 16)).toMatchObject({ text: 'ABCDEFGHIJ', label: 'ABCDEFGHIJ' })
    // All characters fit even though the status element's padding still overflows.
    expect(await read(lines[1]!.bottom + 1)).toMatchObject({ text: 'ABCDEFGHIJ', label: 'ABCDEFGHIJ' })
    await page.setContent(`<!doctype html><style>section { overflow:hidden;height:2px } * { font:20px/20px monospace }</style>
      <section><output>读数</output></section><section><div role="alert">讲评</div></section>
      <section><div role="log">记录</div></section>`)
    expect((await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState).structure).toEqual([])
  } finally { await browser.close() }
})

it('observes and acts on viewport-propagated body overflow while retaining ordinary zero-height clipping', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } })
    await page.setContent(`<!doctype html><style>
      body { margin:0; overflow:hidden }
      #visible { position:absolute; left:30px; top:50px; width:100px; height:40px }
      #clipped { position:absolute; left:30px; top:130px; width:120px; height:0; overflow:hidden }
      #clipped button { width:100px; height:40px }
      </style><button id="visible">可见按钮</button><div id="clipped"><button>被裁剪按钮</button></div>`)
    expect(await page.locator('body').evaluate(body => body.getBoundingClientRect().height)).toBe(0)
    const observed = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const button = observed.elements.find(element => element.text === '可见按钮')!
    expect(button).toBeDefined()
    expect(observed.elements.some(element => element.text === '被裁剪按钮')).toBe(false)
    expect(await page.evaluate(htmlActionScript({ type: 'click', path: button.path, fingerprint: button.fingerprint }))).toMatchObject({ applied: true })
    await page.locator('#visible').click()
    // A static body's box does not clip an absolute child whose containing block
    // is the viewport, even when html's overflow is hidden.
    await page.addStyleTag({ content: 'html { overflow:hidden }' })
    expect(await page.evaluate(() => document.elementFromPoint(60, 70)?.id)).toBe('visible')
    expect((await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState).elements.some(element => element.text === '可见按钮')).toBe(true)
    // Once body itself is the containing block, its zero-height clip is real.
    await page.addStyleTag({ content: 'body { position:relative; height:0 }' })
    expect(await page.evaluate(() => document.elementFromPoint(60, 70)?.id)).not.toBe('visible')
    const clipped = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    expect(clipped.elements.some(element => element.text === '可见按钮')).toBe(false)
    // An inner containing block can itself belong to a viewport-positioned
    // subtree. The body's clip must not reappear at that inner boundary.
    await page.setContent(`<!doctype html><style>html{overflow:hidden}body{margin:0;overflow:hidden;height:0}
      #outer{position:absolute;left:0;top:0;width:200px;height:200px}
      #inner{position:relative;width:200px;height:200px}
      #target{position:absolute;left:30px;top:50px;width:100px;height:40px}</style>
      <div id="outer"><div id="inner"><button id="target">Nested viewport button</button></div></div>`)
    expect(await page.evaluate(() => document.elementFromPoint(60, 70)?.id)).toBe('target')
    const nested = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const target = nested.elements.find(element => element.text === 'Nested viewport button')!
    expect(target).toBeDefined()
    expect(await page.evaluate(htmlActionScript({ type: 'click', path: target.path, fingerprint: target.fingerprint }))).toMatchObject({ applied: true })
  } finally { await browser.close() }
})

it('observes and inputs into a textarea under contents overflow without bypassing a real clipping container', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } })
    await page.setContent(`<!doctype html><style>
      body { margin:24px }
      .source { width:1280px; height:720px; padding:42px 64px; overflow:hidden }
      [data-guoling-source-ancestor] { display:contents!important }
      textarea { display:block; box-sizing:border-box; width:360px; height:96px; margin:0 0 16px; padding:12px }
      #real-clip { width:400px; height:112px; overflow:hidden }
      </style><div class="source" data-guoling-source-ancestor>
        <textarea id="advice" aria-label="课堂建议"></textarea>
      </div><div id="real-clip"><div class="source" data-guoling-source-ancestor>
        <textarea id="clipped" aria-label="容器内建议"></textarea>
      </div></div><output id="feedback"></output>`)
    await page.evaluate(() => {
      document.querySelector('#advice')!.addEventListener('input', event => {
        document.querySelector('#feedback')!.textContent = event.isTrusted
          ? '真实输入：' + (event.target as HTMLTextAreaElement).value : '非真实输入'
      })
    })
    expect(await page.locator('.source').first().evaluate(element => ({
      display: getComputedStyle(element).display,
      overflow: getComputedStyle(element).overflow,
      width: element.getBoundingClientRect().width,
      height: element.getBoundingClientRect().height,
    }))).toEqual({ display: 'contents', overflow: 'hidden', width: 0, height: 0 })
    expect(await page.evaluate(() => document.elementFromPoint(60, 60)?.id)).toBe('advice')
    const observed = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const advice = observed.elements.find(element => element.label === '课堂建议')!
    const clipped = observed.elements.find(element => element.label === '容器内建议')!
    expect(advice).toMatchObject({ tag: 'textarea', editable: true, value: '' })
    expect(clipped).toMatchObject({ tag: 'textarea', editable: true, value: '' })
    const value = '步行区采用透水砖，绿化区保留草地。'
    const input = await page.evaluate(htmlActionScript({ type: 'input', path: advice.path,
      fingerprint: advice.fingerprint, value })) as HtmlPageActionResult
    expect(input.applied).toBe(true)
    await page.mouse.click(input.point!.x, input.point!.y)
    expect(await page.evaluate(htmlActionScript({ type: 'input', path: advice.path,
      fingerprint: advice.fingerprint, value, requireFocus: true }))).toMatchObject({ applied: true })
    await page.keyboard.insertText(value)
    expect(await page.locator('#advice').inputValue()).toBe(value)
    expect(await page.locator('#feedback').textContent()).toBe('真实输入：' + value)
    expect((await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState)
      .elements.find(element => element.label === '课堂建议')?.value).toBe(value)
    // The same no-box ancestor inside a real zero-height clip must not make
    // the previously captured control observable or actionable.
    await page.addStyleTag({ content: '#real-clip { height:0 }' })
    const afterClip = await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    expect(afterClip.elements.some(element => element.label === '容器内建议')).toBe(false)
    expect(afterClip.elements.find(element => element.label === '课堂建议')?.value).toBe(value)
    expect(await page.evaluate(htmlActionScript({ type: 'input', path: clipped.path,
      fingerprint: clipped.fingerprint, value: '不得输入' }))).toMatchObject({ applied: false, reason: 'not-visible' })
    expect(await page.locator('#clipped').inputValue()).toBe('')
  } finally { await browser.close() }
})

it('reports the control under an obscured center without clicking or counting the target’s own children', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>
      button { position:absolute; top:20px; left:20px; width:80px; height:48px }
      #second { left:110px }
      #second svg { position:absolute; left:-80px; top:0; width:120px; height:40px }
    </style>
    <button aria-label="Back">Back</button>
    <button id="second" aria-label="Next"><svg><rect width="120" height="40"/></svg></button>
    <script>document.onclick = e => document.title = e.target.closest('button').id</script>`)
    const observe = async () => await page.evaluate(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const state = await observe()
    expect(state.observationIssues).toEqual([{ kind: 'control-center-hit-other', target: 'Back', hitTarget: 'Next',
      blocker: { tag: 'rect', id: '', className: '', ancestors: ['#second'], rect: await page.locator('#second rect').boundingBox() } }])
    const back = state.elements.find(e => e.label === 'Back')!
    const click = htmlActionScript({ type: 'click', path: back.path, fingerprint: back.fingerprint })
    expect(await page.evaluate(click)).toMatchObject({ applied: false, reason: 'covered-element' })
    expect(await page.title()).toBe('')
    await page.mouse.click(60, 44)
    expect(await page.title()).toBe('second')
    await page.addStyleTag({ content: 'svg {pointer-events:none}' })
    expect((await observe()).observationIssues).toEqual([])
    expect(await page.evaluate(click)).toMatchObject({ applied: true })
  } finally { await browser.close() }
})
