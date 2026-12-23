// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { previewNavigation } from '../../../src/core/delivery/navigation'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { writeGlxGesture } from '../../../src/shared/html/v2/glxGesture'
import { checkGlxPaths, pathEvidence, type GlxTrailStep } from '../../../src/renderer/glx/glxPathCheck'
import { htmlGlxFixture } from '../../helpers/htmlGlxFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('uses trusted preview input to separate a keyboard-only step from the same route with touch support', async () => {
  const f = await htmlGlxFixture('')
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  for (const dual of [false, true]) {
    const source = '<script>document.addEventListener("keydown", e => { if (e.key === "Enter") reader.go("page-2") })</script>' +
      (dual ? '<button id="answer" onclick="reader.go(\'page-2\')">查看答案</button>' : '<p id="answer">按回车查看答案</p>')
    const draft = await f.workflow({ slides: [source, '<h1>答案</h1>'] })
    const project = modelToProjectData(draft.model)
    const page = await browser.newPage({ hasTouch: true })
    await page.context().setOffline(true)
    await page.setContent('<script>' + previewNavigation(project, 'start') +
      'const trail = []; addEventListener("message", ({data}) => { if (data.type === "glx.navigate")' +
      ' trail.push({...data, from:"start", to:data.pageId}); if (data === "flush") postMessage({trail}, "*") });</script>' + source)
    await page.keyboard.press('Enter')
    await page.locator('#answer').tap()
    // Flush the bridge queue, also when the tap did not cause a navigation.
    const trail = await page.evaluate(() => new Promise<GlxTrailStep[]>(resolve => {
      window.addEventListener('message', event => {
        if (event.data.trail) resolve(event.data.trail)
      })
      window.postMessage('flush', '*')
    }))
    expect(trail.map(t => t.input)).toEqual(dual ? ['keyboard', 'touch'] : ['keyboard'])
    const report = checkGlxPaths(project, pathEvidence(project), 'start', 'page-2', trail)
    expect(report.keyboardOnly.size).toBe(dual ? 0 : 1)
    expect(report.successful.size).toBe(dual ? 1 : 0)
    expect(report.issues).toHaveLength(dual ? 0 : 1)
    if (!dual) expect(report.issues[0]).toMatchObject({ pageId: 'start', edgeId: expect.any(String), detail: expect.stringMatching(/必经操作/) })
    await page.close()
  }
}, 30000)

it('attributes id-less delegates after DOM movement and keeps two same-destination controls independent', async () => {
  const f = await htmlGlxFixture('')
  const pages = ['start', 'page-2', 'page-3', 'page-4']
  const buttons = ['余位查询', '报名登记', '志愿者简报', '筹备会议']
  const draft = await f.workflow({ slides: pages.map((from, i) =>
    pages.map((to, j) => from === to ? '' :
      '<button data-jump="' + (!i && j === 1 ? 'page-3' : to) + '"><span>' + buttons[j] +
      '</span><svg width="15" height="15"><rect width="15" height="15"/></svg></button>').join('')) })
  const project = modelToProjectData(draft.model)
  const graph = pathEvidence(project)
  const check = (trail: GlxTrailStep[]) => checkGlxPaths(project, graph, 'start', '', trail)
  expect(check([]).review).toHaveLength(12)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.context().setOffline(true)
  const trail: GlxTrailStep[] = []
  for (const [i, j] of [[0, 1], [2, 1], [1, 3], [3, 0], [0, 2]]) {
    const { path, id: from } = project.deck.pages[i]
    const preview = await renderGlxSource(project, path, { pageId: from, mediaUrl: p => p, renderOffice: async () => '' })
    expect(project.files[path]).not.toContain('data-glx-trigger')
    await page.setContent(preview)
    const button = page.getByRole('button', { name: buttons[j] })
    await button.evaluate(el => {
      el.parentNode!.appendChild(el)
      window.addEventListener('message', ({ data }) => {
        if (data.type === 'glx.navigate') document.title = JSON.stringify(data)
      })
    })
    await button.locator(i ? 'span' : 'rect').click()
    await page.waitForFunction(() => document.title.startsWith('{'))
    const value = JSON.parse(await page.title())
    trail.push({ ...value, from, to: value.pageId })
  }
  const first = trail.slice(0, 4)
  const report = check(first)
  expect(report.review).toHaveLength(8)
  expect(report.records[0].detail).toContain('报名登记')
  expect(report.review.some(line => line.title.includes('/ 志愿者简报'))).toBe(true)
  expect(check([...first, first[0]]).review).toHaveLength(8)
  expect(check(trail).review).toHaveLength(7)
  const incomplete = check([{ ...first[0], sourceSlot: undefined }, ...first.slice(1)])
  expect(incomplete.review).toHaveLength(9)
  expect(incomplete.records[0].detail).toMatch(/2 个候选.*报名登记.*志愿者简报/)
}, 30000)

it('identifies the fired direction and branch of a delayed gesture even when both directions have the same target', async () => {
  const f = await htmlGlxFixture('')
  const source = '<p id="hint" style="height:150px">拖动</p>'
  const project = modelToProjectData((await f.workflow({ slides: [source, '<p>结束</p>'] })).model)
  const { path } = project.deck.pages[0]
  for (const direction of ['left', 'right'] as const) project.files[path] = writeGlxGesture(String(project.files[path]), {
    selector: '#hint', trigger: { kind: 'swipe', direction },
    branches: [{ actions: [{ kind: 'page', target: 'page-2', delay: .05 }] }],
  })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.context().setOffline(true)
  await page.setContent(await renderGlxSource(project, path, { pageId: 'start', editing: true, mediaUrl: p => p, renderOffice: async () => '' }))
  await page.evaluate(() => {
    window.postMessage({ type: 'glx.edit.control', playing: true, editable: false }, '*')
    window.addEventListener('message', ({ data }) => {
      if (data.type === 'glx.navigate') document.title = JSON.stringify(data)
    })
  })
  await page.mouse.move(250, 76)
  await page.mouse.down()
  await page.mouse.move(50, 76, { steps: 4 })
  await page.mouse.up()
  await page.waitForFunction(() => document.title.startsWith('{'), null, { timeout: 3000 })
  const step = JSON.parse(await page.title())
  expect(step).toMatchObject({ trigger: 'swipe-left', branch: 0, action: 0, input: 'mouse' })
  const report = checkGlxPaths(project, pathEvidence(project), 'start', '', [{ ...step, from: 'start', to: step.pageId }])
  expect(report.successful.size).toBe(1)
  expect(report.review[0].title).toContain('向右滑动')
}, 30000)
