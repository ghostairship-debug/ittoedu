// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { htmlEditEvidence, htmlEditReceipt } from '../../src/main/workbench/execution/htmlEditEvidence'
import { applyDirectEdit } from '../../src/shared/html/v2/directEditFacade'
import { htmlActionScript } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { createAndReviewPage } from '../../src/main/workbench/execution/htmlCreation'
import { previewNavigation } from '../../src/core/delivery/navigation'
import { parseProject } from '../../src/core/v2/guolingProject'
import { flowEdges, flowWrite } from '../../src/renderer/glx/glxFlowSource'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'
import { originalChoices } from '../fixtures/glx-v2/blueDescent'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('samples authored body text, separating an exact source hit from ambiguous ones', () => {
  const evidence = htmlEditEvidence('<title>页名</title><style>b{color:red}</style><h1>A &amp; B</h1>'
    + '<b>同名</b><b>同名</b><template>模板</template><p>未抽样</p>')
  expect(evidence).toMatchObject({
    scope: 'source-sample', directEdit: 'untested',
    text: { total: 4, sampled: 3, mapped: 1, unresolved: 2 }, dataRows: 0,
    examples: [{ text: 'A & B', mapped: true }, { text: '同名', mapped: false, reason: 'ambiguous' },
      { text: '同名', mapped: false, reason: 'ambiguous' }],
  })
})

it('keeps action and timing candidates local, reporting only located obstacles on the authored source', () => {
  const source = '<button id="fixed" onclick="reader.go(\'p2\')">打开</button>' +
    '<button id="computed" onclick="reader.go(nextPage())">按成绩继续</button>' +
    '<script>document.querySelector("#fixed").animate([{opacity:0},{opacity:1}], 800);' +
    'document.querySelector("#computed").animate([{opacity:0},{opacity:1}], {duration:calcTime()})</script>'
  expect(htmlEditEvidence(source)).toMatchObject({ candidates: { destinations: 1, durations: 1 }, directEdit: 'untested' })
  const receipt = htmlEditReceipt(source)
  expect(receipt).toEqual({ scope: 'source-sample', directEdit: 'untested', obstacles: [
    { at: '#computed', issue: expect.stringContaining('计算') },
    { at: expect.stringContaining('#computed'), issue: expect.stringContaining('时长') },
  ] })
})

it('edits the historical Blue Descent choice page offline, checking the actual destination and entrance duration', async () => {
  const ids = ['evidence', 'route', 'pressure']
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'descent', title: '深蓝之下', entry: 'evidence.html' },
    deck: { navigation: 'authored', pages: ids.map(id => ({ id, path: id + '.html', title: id, width: 1280, height: 720 })),
      toc: [{ pageIds: ids }] },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { 'evidence.html': originalChoices, 'route.html': '<p>航线</p>', 'pressure.html': '<p>压力</p>' },
  })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'no-preference', viewport: { width: 1920, height: 1080 } })
  await page.context().setOffline(true)
  async function observe(source: string, to: string, duration: string) {
    await page.setContent(source)
    await page.addScriptTag({ content: previewNavigation(project, 'evidence') +
      'addEventListener("message", ({data}) => { if(data.type === "glx.navigate") document.body.dataset.page = data.pageId })' })
    const seen = await page.locator('.entrance').evaluate(element => {
      const path = []
      for (let node: Element | null = element; node; node = node.parentElement) {
        const index = node.parentElement ? Array.from(node.parentElement.children).indexOf(node) : 0
        path.unshift({ name: node.localName, id: node.id, className: node.className, index })
      }
      const { animationName, animationDuration, transitionProperty } = getComputedStyle(element)
      const media = ['(prefers-reduced-motion:no-preference)'].filter(query => matchMedia(query).matches)
      return { path, motion: { animationName, transitionProperty, media }, duration: animationDuration }
    })
    expect(seen.duration).toBe(duration)
    await page.locator('footer button[data-jump]').click()
    await page.waitForFunction(() => document.body.dataset.page, undefined, { timeout: 2000 })
    expect(await page.locator('body').getAttribute('data-page')).toBe(to)
    return seen
  }
  const initial = await observe(originalChoices, 'route', '0.65s')
  const edge = flowEdges(project).find(item => item.to === 'route')!
  const { changes } = flowWrite(project, { from: 'evidence', edgeId: edge.id, to: 'pressure' })
  const redirected = changes![0].after
  const entrance = glxMotionTracks(redirected, initial).find(track => track.name === 'enter')!
  const changed = entrance.write({ duration: 1.2 })
  await observe(changed, 'pressure', '1.2s')
  expect(htmlEditReceipt(changed).directEdit).toBe('untested')
}, 20000)

it('distinguishes a committed patch from the text actually visible on reload and after the same redraw', async () => {
  const original = '<h1 id="title">说明</h1><p id="out">初值</p><button onclick="redraw()">刷新</button>' +
    '<script>function redraw(){ document.getElementById("out").textContent="程序当前值" }</script>'
  const id = { documentId: 'doc', epoch: 'open', revision: 2 }
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.context().setOffline(true)
  async function observe(clicked: boolean) {
    const data = await page.evaluate<Record<string, unknown>>(htmlActionScript({ type: 'observe' }))
    return { kind: 'read' as const, data: { ...data, identity: id,
      ...(clicked && { actionReceipt: { application: 'applied', observation: 'complete' } }) } }
  }
  const change = { beforeRevision: 1, changedText: '东门' }
  const shadowed = original.replace('初值', '东门')
  await page.setContent(shadowed)
  const first = await observe(false)
  await page.getByRole('button').click()
  const redrawn = await observe(true)
  expect(await page.locator('#out').textContent()).toBe('程序当前值')
  const bad = htmlEditReceipt(shadowed, id, change, [first], redrawn)
  expect(bad).toMatchObject({ sourceWrite: { revision: 2, afterRender: 'unverified' }, directEdit: 'untested',
    obstacles: [{ at: '#out', issue: expect.stringContaining('重写') }] })
  expect(bad.sourceWrite).not.toHaveProperty('afterInteraction')
  const editable = original.replace('说明', '东门')
  await page.setContent(editable)
  const rendered = await observe(false)
  await page.getByRole('button').click()
  const checked = await observe(true)
  expect(htmlEditReceipt(editable, id, change, [rendered], checked)).toMatchObject({
    sourceWrite: { operation: 'file.patch', revision: 2, afterRender: 'text-observed', afterInteraction: 'text-observed' },
    directEdit: 'untested',
  })
  for (const stale of [{ ...id, revision: 3 }, { ...id, epoch: 'reopened' }]) {
    const receipt = htmlEditReceipt(editable, stale, change, [rendered], checked)
    expect(receipt.sourceWrite).toEqual({ operation: 'file.patch', revision: stale.revision, afterRender: 'unverified' })
  }
  const failed = { ...checked, data: { ...checked.data, actionReceipt: { application: 'applied', observation: 'failed' } } }
  expect(htmlEditReceipt(editable, id, change, [rendered], failed).sourceWrite).not.toHaveProperty('afterInteraction')
  const next = applyDirectEdit(editable, { kind: 'text', hit: { id: 'title', tag: 'h1', rawText: '东门' } }, '西门')
  expect(next.status).toBe('applied')
  await page.setContent(next.source)
  await page.getByRole('button').click()
  expect(await page.locator('#title').textContent()).toBe('西门')
  expect(await page.locator('#out').textContent()).toBe('程序当前值')
})

it.each(['error', 'warning', 'failed-tool'])('does not let a visible desktop hide a mobile failure (%s)', async level => {
  const identity = { documentId: 'page', epoch: 'open', revision: 2 }
  const calls: string[] = []
  const { result } = await createAndReviewPage(async (size, call) => {
    calls.push(size)
    if (size === 'mobile' && level === 'failed-tool')
      return { call, result: { kind: 'error' as const, code: 'tool-failed', message: '移动预览失败' } }
    return { call, result: { kind: 'read' as const, data: { identity, readyState: 'complete',
      errors: size === 'mobile' ? [{ level, message: '移动预览消息' }] : [], structure: ['修改后'] } } }
  }, undefined, { source: '<h1>修改后</h1>', saved: { path: 'index.html', identity },
    patch: { beforeRevision: 1, changedText: '修改后' } })
  expect(calls).toEqual(['desktop', 'mobile'])
  expect(result).toMatchObject({ data: { editing: { sourceWrite: {
    afterRender: level === 'warning' ? 'text-observed' : 'unverified',
  } } } })
})

it('does not count script-overwritten source text as an editable hit', () => {
  const evidence = htmlEditEvidence('<span id="out">初值</span><script>document.getElementById("out").textContent = Date.now()</script>')
  expect(evidence).toMatchObject({ text: { mapped: 0, unresolved: 1 },
    examples: [{ text: '初值', mapped: false, reason: 'script-overwrites-text' }] })
})

it('distinguishes source data rows from runtime instances without executing authored code', () => {
  const evidence = htmlEditEvidence('<ul id="list"></ul><script>const items=[{id:"a", title:"同名"},{id:"b", title:"同名"}];'
    + 'document.querySelector("#list").innerHTML=items.map(item=>`<li data-id="${item.id}">${item.title}</li>`).join("")</script>')
  expect(evidence).toMatchObject({ directEdit: 'untested', dataRows: 2,
    text: { total: 0, sampled: 0, mapped: 0, unresolved: 0 }, examples: [] })
})
