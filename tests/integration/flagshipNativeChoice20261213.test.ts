// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { assembleMeasuredHtml, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { planContentApply } from '../../src/main/workbench/contentApply/application/plan'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { measurementImageSources, prepareMeasurementDocument, retainedMeasurementScopeHtml } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import { applyPageDraftStyle } from '../../src/shared/html/pageDraftStyle'
import { bindPresentationNavigation, parsePresentationScriptPages } from '../../src/shared/html/presentationScriptPages'

const fixture = `<style>
  html,body{width:100%;height:100%;margin:0}*{box-sizing:border-box}
  .page{width:100%;height:100%;position:relative;padding:55px 80px;background:linear-gradient(#183346,#102832);color:white}
  .page::before{content:"";position:absolute;inset:20px;border:1px solid gold;pointer-events:none}
  .columns{display:grid;grid-template-columns:1fr 1fr;gap:34px}
  .masthead{display:flex;letter-spacing:.16em;text-transform:uppercase;font-size:12px}
  h2{font-size:clamp(30px,4vw,52px);font-weight:600}
  .card{padding:18px 20px;border:1px solid gray;margin-bottom:16px}
  .nav{display:flex;position:absolute;left:80px;right:80px;bottom:32px;justify-content:space-between}
  button:hover{color:red}
</style>
<section class="page">
  <header class="masthead"><span>夜班编辑部</span></header>
  <div class="columns"><div><h2>汇总记录</h2></div><div>
    <div class="card"><p>判断</p><guoling-native style="display:block;width:100%;min-height:165px">
      <script type="application/json">{"nativeType":"choice","inputs":{"choice":{"prompt":"能照发吗？","options":[{"text":"可照发"},{"text":"暂不照发","correct":true}],"feedback":{"success":"需要看分线记录","failure":"请再核对"}}}}</script>
    </guoling-native></div>
    <div class="card"><label for="note">依据</label><textarea id="note" style="display:block;height:86px;width:100%"></textarea></div>
  </div></div>
  <div class="nav"><button data-guoling-nav="step.previous">回看</button><button data-guoling-nav="step.next">下一页</button></div>
</section>`

const cover = `<style>
  html,body{--ink:#071522;margin:0;min-height:100%;background:var(--ink);color:white}
  body{background:linear-gradient(90deg,rgba(0,0,0,.7),transparent),url("cw-resource:port") center / cover fixed no-repeat,var(--ink)}
  main{position:relative;isolation:isolate;min-height:100vh;padding:36px}
  main::before{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(110deg,#05111b66,transparent)}
  p{height:840px}
</style><main><h1>雾港夜报</h1><p>夜班编辑部</p><button data-guoling-nav="step.next">下一页</button></main>`

const card = `<style>
body{margin:0;font:18px/1.5 sans-serif}
.card{padding:22px;width:540px;border-radius:18px;box-shadow:0 8px 24px #2223;background:white}
textarea{box-sizing:border-box;width:100%;height:88px}
</style><section><div class="card"><strong>判断</strong>
<guoling-native style="display:block;min-height:112px;margin-top:12px"><script type="application/json">
{"nativeType":"choice","inputs":{"choice":{"graded":false,"prompt":"能照发吗？","options":[{"text":"能"},{"text":"不能"}]}}}
</script></guoling-native>
<label for="basis">依据</label><textarea id="basis"></textarea></div></section>`

const labels = `<style>
body{margin:0;font:20px/1.55 sans-serif}
.page:not(.first) .eyebrow{margin-top:10px!important}
.eyebrow,.data-label,.kicker{font-size:14px;letter-spacing:.14em;font-weight:800}
.data-label{display:inline-block;padding:3px 8px;border:1px solid red;font-size:13px}
</style><section class="page"><p class="eyebrow" style="margin-top:24px">先核第一张记录</p>
<div><span class="data-label">实际记录</span></div><div><span class="kicker">待审标题</span></div>
<a href="#end" style="display:inline-block;letter-spacing:.14em;text-shadow:1px 1px red">跳转</a><button id="end">结束</button></section>`

const paper = `<style>
body{margin:0}.scene{background:#effaff;padding:32px}
.sheets{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.sheet{background:white;padding:20px;box-shadow:0 8px 0 #d9f1fb}
.paper{width:260px;height:94px;margin:auto;background:#dff6ff}
.wavy{background:repeating-linear-gradient(135deg,#69bfdf 0 16px,#dff6ff 16px 32px);clip-path:polygon(0 50%,25% 0,50% 50%,75% 0,100% 50%,100% 100%,0 100%)}
</style><div class="scene"><div class="sheets"><div class="sheet"><div class="paper"></div></div>
<div class="sheet"><div class="paper wavy" aria-hidden="true"></div></div></div>
<guoling-native style="display:block;min-height:190px;margin-top:30px"><script type="application/json">
{"nativeType":"choice","inputs":{"choice":{"graded":false,"prompt":"猜一猜","options":[{"text":"平放"},{"text":"波纹"}]}}}
</script></guoling-native><button data-guoling-nav="step.next">继续</button></div>`

it.each(['choice', 'cover', 'card', 'labels', 'paper'])('keeps measured %s paint and interaction through compiled playback', async kind => {
  const input = kind === 'choice' && process.env.GUOLING_TEST_NATIVE_CHOICE_HTML
  let html = input ? readFileSync(input, 'utf8') : kind === 'choice' ? fixture : cover
  if (kind === 'card') html = process.env.GUOLING_TEST_CONTROL_CARD_HTML ? readFileSync(process.env.GUOLING_TEST_CONTROL_CARD_HTML, 'utf8') : card
  if (kind === 'paper') {
    html = paper
    if (process.env.GUOLING_TEST_PAPER_SCRIPT) {
      const { pages, sharedCss } = parsePresentationScriptPages(readFileSync(process.env.GUOLING_TEST_PAPER_SCRIPT, 'utf8'))
      html = applyPageDraftStyle(pages[0]!.content!, sharedCss)
    }
  }
  if (kind === 'labels') {
    html = labels
    if (process.env.GUOLING_TEST_LABEL_SCRIPT) {
      const { pages, sharedCss } = parsePresentationScriptPages(readFileSync(process.env.GUOLING_TEST_LABEL_SCRIPT, 'utf8'))
      html = applyPageDraftStyle(pages[2]!.content!, sharedCss)
    }
  }
  const blank = createBlankCourseProjectV10()
  const surfaceId = blank.rootIds[0]!
  blank.instances.next = { ...structuredClone(blank.instances[surfaceId]!), id: 'next', name: '下一页' }
  blank.rootIds.push('next')
  const assetBytes: Record<string, Uint8Array> = {}, bindings: Record<string, string> = {}, resources: Record<string, string> = {}
  const dir = kind === 'cover' && process.env.GUOLING_TEST_SLIDE_COVER_DIR
  if (kind === 'cover') {
    const file = dir ? openCourseProjectV10Archive(readFileSync(dir + '/first-saved-r2.glx')) : undefined
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="orange"/></svg>')
    const asset = file ? Object.values(file.project.assets)[0]! : { id: 'port', kind: 'image' as const,
      path: 'assets/port.svg', filename: 'port.svg', mimeType: 'image/svg+xml', byteLength: svg.length, width: 90, height: 90 }
    const ref = 'cw-resource:' + asset.id
    blank.assets[asset.id] = asset
    assetBytes[asset.id] = file ? file.resources.assets[asset.id]! : svg
    bindings[ref] = asset.id
    resources[ref] = 'data:' + asset.mimeType + ';base64,' + Buffer.from(assetBytes[asset.id]!).toString('base64')
    if (dir) {
      const { pages, sharedCss } = parsePresentationScriptPages(readFileSync(dir + '/second-script.md', 'utf8'))
      html = applyPageDraftStyle(bindPresentationNavigation(pages[0]!, blank.rootIds), sharedCss).replaceAll('雾港.png', ref)
    }
  }
  const bundle = await build({ stdin: { contents: `
    export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'
    export {measuredSlideTextDiagnostics} from './src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'
    export {compileCoursePlayback} from './src/core/publish/componentPlatform/compileCoursePlayback'
    export {renderCompiledBuiltin} from './src/renderer/export/componentPlatform/renderCompiledBuiltin'
    export {mountCompiledCourse} from './src/player/componentPlatform/compiledPlayer'
  `, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'NativeChoice', target: 'es2022' })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  const viewport = { width: 1280, height: 720 }
  try {
    const page = await browser.newPage({ viewport, offline: true })
    page.setDefaultTimeout(5000)
    const origin = 'https://measure.invalid'
    const media = measurementImageSources(resources, origin)
    if (kind === 'cover') expect(Object.values(media.urls)[0]).toMatch(/^https:\/\/measure\.invalid\//)
    await page.route(origin + '/**', route => {
      const image = media.image(route.request().url())
      return image ? route.fulfill({ body: image.bytes, contentType: image.type }) : route.abort()
    })
    const measure = async (source: string) => {
      await page.goto('about:blank')
      await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
      const prepared = prepareMeasurementDocument({ html: source, resourceUrls: media.urls })
      await page.setContent(prepared.html)
      const capture: HtmlDesignCapture = await page.evaluate(() => {
        const api = (window as any).NativeChoice
        return api.captureHtmlDesignViewport(200, undefined, undefined, api.measuredSlideTextDiagnostics)
      })
      for (const element of capture.elements) {
        const original = prepared.originalElements.get(element.sourcePath.join('/'))
        if (original) { element.attributes = original.attributes; element.sourceHtml = original.sourceHtml }
      }
      for (const scope of capture.sourceScopes ?? []) scope.html = retainedMeasurementScopeHtml({ html: source }, capture.elements[scope.index]!.sourcePath)
      return assembleMeasuredHtml(capture, { html: source }, prepared.documentKind === 'fragment' ? 'content' : 'viewport')
    }
    const assembly = await measure(html)
    const hasChoice = kind === 'choice' || kind === 'card' || kind === 'paper'
    const bounds = hasChoice ? await page.locator('guoling-native').boundingBox() : null
    const inputBounds = kind === 'choice' || kind === 'card' ? await page.locator('textarea').boundingBox() : null
    const readWave = (node: Element) => {
      const style = getComputedStyle(node)
      return { clip: style.clipPath, fill: style.backgroundImage, width: style.width, height: style.height }
    }
    const wave = kind === 'paper' ? await page.locator('.paper.wavy').evaluate(readWave) : null
    const headingSize = kind === 'choice' ? await page.locator('h2').evaluate(node => getComputedStyle(node).fontSize) : ''
    if (kind === 'cover') {
      expect(assembly.root.frame).toMatchObject(viewport)
      expect(assembly.root.retainedSource?.html).toContain('cw-resource:')
      expect(assembly.diagnostics.some(d => d.code === 'html-css-image-decode')).toBe(false)
      expect(assembly.diagnostics.some(d => d.level === 'warning' && d.code === 'html-source-scope-overflow')).toBe(true)
    }
    const draft = assemblyContentDraft(assembly, bindings, { definitions: blank.definitions, createFormulaId: randomUUID, page: { ...viewport, adoptBackground: true } })
    if (kind === 'labels' && draft.pageBackground) blank.instances[surfaceId]!.container!.background = draft.pageBackground
    const planned = planContentApply({ project: blank, createId: randomUUID, request: { intent: 'insert',
      target: { kind: 'container', container: { kind: 'surface', surfaceId } },
      source: { kind: 'objects', objects: draft.drafts ?? [draft.draft], definitions: draft.definitions } } })
    const project = applyComponentOperation(blank, planned.command)
    const choices = Object.values(project.instances).filter(item => item.definitionId === 'com.ittoedu.teaching.choice.v3')
    if (hasChoice) {
      expect(choices).toHaveLength(1)
      expect(choices[0]!.frame!.width).toBeCloseTo(bounds!.width, 1)
    }
    const published = await buildPublishedCourseV3({ project, assetBytes }, { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
    await page.goto('about:blank')
    await page.setContent('<!doctype html><style>html,body,#root{margin:0;width:100%;height:100%}</style><div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.evaluate(async serialized => {
      const api = (window as any).NativeChoice
      const artifact = await api.compileCoursePlayback(JSON.parse(serialized), { document,
        renderBuiltin: (instance: unknown, key: string, value: unknown) => api.renderCompiledBuiltin(instance, key, value, document) })
      ;(window as any).player = await api.mountCompiledCourse(artifact, document.getElementById('root'))
    }, JSON.stringify(published.payload))
    const locate = async (selector: string) => {
      const found = (await Promise.all(page.frames().map(async frame => await frame.locator(selector).count() ? frame.locator(selector) : null))).find(Boolean)
      if (!found) throw new Error('Missing published control ' + selector)
      return found
    }
    if (kind === 'cover') {
      const button = await locate('button[data-guoling-nav]')
      const documentInfo = await button.evaluate(node => {
        const d = node.ownerDocument
        return { paintedBody: getComputedStyle(d.body).backgroundImage.includes('url('),
          rootColor: getComputedStyle(d.documentElement).backgroundColor, height: d.documentElement.scrollHeight,
          originalButtonTop: node.getBoundingClientRect().top }
      })
      expect(documentInfo.paintedBody).toBe(true)
      expect(documentInfo.height).toBeGreaterThan(viewport.height)
      expect(documentInfo.rootColor).toBe('rgb(7, 21, 34)')
      expect(documentInfo.originalButtonTop).toBeGreaterThan(viewport.height)
      if (process.env.GUOLING_TEST_SLIDE_COVER_SHOT) await page.screenshot({ path: process.env.GUOLING_TEST_SLIDE_COVER_SHOT })
      const title = await locate('h1')
      await title.dblclick({ position: { x: 14, y: 18 } })
      expect(await title.evaluate(node => node.ownerDocument.getSelection()?.toString().trim().length)).toBeGreaterThan(0)
      await page.mouse.move(700, 500)
      await page.mouse.wheel(0, 1000)
      await expect.poll(async () => (await button.boundingBox())!.y).toBeLessThan(viewport.height - 20)
      if (process.env.GUOLING_TEST_SLIDE_COVER_SCROLLED) await page.screenshot({ path: process.env.GUOLING_TEST_SLIDE_COVER_SCROLLED })
      expect(await button.evaluate(node => node.ownerDocument.body.getBoundingClientRect().bottom >= node.getBoundingClientRect().bottom)).toBe(true)
      await button.click()
      await expect.poll(() => page.evaluate(() => (window as any).player.navigation.read().locationId)).toBe('next')
      const ordinary = await measure('<style>body{margin:0;background:#112233}main{height:100vh}</style><main><h1>独立标题</h1><p>正文</p></main>')
      expect(ordinary.root.kind).toBe('group')
      expect(ordinary.root.children.length).toBeGreaterThan(0)
      return
    }
    if (kind === 'labels') {
      if (process.env.GUOLING_TEST_LABEL_SHOT) await page.screenshot({ path: process.env.GUOLING_TEST_LABEL_SHOT })
      for (const cls of ['eyebrow', 'data-label', 'kicker']) {
        const label = await locate('.' + cls)
        const report = await label.evaluate(node => {
          const rect = node.getBoundingClientRect(), range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect(), style = getComputedStyle(node)
          return { top: rect.top, bottom: rect.bottom, height: innerHeight, textBottom: text.bottom,
            margin: style.marginTop, padding: style.paddingTop, border: style.borderBottomWidth }
        })
        expect(report.margin, cls).toBe('0px')
        expect(report.bottom, cls).toBeLessThanOrEqual(report.height + 1)
        expect(report.textBottom, cls).toBeLessThanOrEqual(report.bottom + 1)
        if (cls === 'data-label') expect(report).toMatchObject({ padding: '3px', border: '1px' })
      }
      if (html === labels) expect(await (await locate('a[href="#end"]')).evaluate(node => getComputedStyle(node).display)).toBe('inline-block')
      return
    }
    if (kind === 'paper') {
      expect(wave?.clip).toContain('polygon(')
      expect(await (await locate('.paper.wavy')).evaluate(readWave)).toEqual(wave)
      await page.locator('[data-option-id]').nth(1).click()
      expect(await page.locator('.teaching-interaction .status').innerText()).toContain('已提交选择')
      if (process.env.GUOLING_TEST_PAPER_SHOT) await page.screenshot({ path: process.env.GUOLING_TEST_PAPER_SHOT })
      await (await locate('[data-guoling-nav="step.next"]')).click()
      await expect.poll(() => page.evaluate(() => (window as any).player.navigation.read().locationId)).toBe('next')
      const overlap = await measure(paper.replace('margin-top:30px', 'margin-top:-100px'))
      expect(overlap.root.retainedSource?.reason).toContain('ancestor-paint-order')
      expect(() => assemblyContentDraft(overlap, {}, { definitions: blank.definitions, createFormulaId: randomUUID,
        page: { ...viewport, adoptBackground: true } })).toThrow(/guoling-native/)
      const shadow = await measure(paper.replace('margin-top:30px', 'margin-top:30px;box-shadow:0 -100px 0 red'))
      expect(shadow.root.retainedSource?.reason).toContain('ancestor-paint-order')
      return
    }
    const note = await locate('textarea')
    if (kind === 'card') {
      const label = await locate('label[for="basis"]')
      const options = page.locator('[data-option-id]')
      await options.first().click()
      expect(await page.locator('.teaching-interaction .status').innerText()).toContain('已提交选择')
      await label.click()
      expect(await note.evaluate(el => el.matches(':focus'))).toBe(true)
      await page.keyboard.type('first')
      await options.nth(1).click()
      expect(await note.inputValue()).toBe('first')
      if (process.env.GUOLING_TEST_CONTROL_CARD_SHOT) await page.screenshot({ path: process.env.GUOLING_TEST_CONTROL_CARD_SHOT })
      expect((await note.boundingBox())!.y).toBeCloseTo(inputBounds!.y, 0)
      expect((await label.first().boundingBox())!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height - 1)
      const asDraft = async (source: string) => assemblyContentDraft(await measure(source), {},
        { definitions: blank.definitions, createFormulaId: randomUUID, page: { ...viewport, adoptBackground: true } })
      const invalid = await asDraft(card.replace('"graded":false,', ''))
      expect(invalid.diagnostics.some(diagnostic => diagnostic.code === 'html-professional-declaration-retained')).toBe(true)
      expect(JSON.stringify(invalid.drafts ?? invalid.draft)).toContain('<guoling-native')
      const overlap = card.replace('margin-top:12px', 'margin-top:12px;margin-bottom:-60px')
      await expect(asDraft(overlap)).rejects.toMatchObject({ code: 'html-native-declaration-unfulfilled' })
      return
    }
    await note.fill('请核对分线数据')
    expect((await note.boundingBox())!.y).toBeCloseTo(inputBounds!.y, 0)
    const options = page.locator('[data-option-id]')
    await options.first().click()
    const wrong = await page.locator('.teaching-interaction .status').innerText()
    expect(wrong).toBeTruthy()
    await options.nth(1).click()
    const right = await page.locator('.teaching-interaction .status').innerText()
    expect(right).toBeTruthy()
    expect(right).not.toBe(wrong)
    expect(await note.inputValue()).toBe('请核对分线数据')
    const rules = (await Promise.all(page.frames().map(frame => frame.locator('.page').evaluateAll(nodes => nodes.filter(node => getComputedStyle(node, '::before').content === '""')
      .map(node => getComputedStyle(node, '::before').borderTopWidth))))).flat()
    expect(rules).toEqual(['1px'])
    expect(await (await locate('h2')).evaluate(node => getComputedStyle(node).fontSize)).toBe(headingSize)
    expect(await (await locate('.masthead span')).first().evaluate(node => getComputedStyle(node).display)).toBe('block')
    if (process.env.GUOLING_TEST_NATIVE_CHOICE_SCREENSHOT) await page.screenshot({ path: process.env.GUOLING_TEST_NATIVE_CHOICE_SCREENSHOT })
    await (await locate('[data-guoling-nav="step.next"]')).click()
    await expect.poll(() => page.evaluate(() => (window as any).player.navigation.read().locationId)).toBe('next')
    const crossing = await measure(fixture.replace('inset:20px', 'inset:125px 180px'))
    expect(crossing.diagnostics.some(item => item.message.includes('generated-paint'))).toBe(true)
  } finally { await browser.close() }
}, 60_000)
