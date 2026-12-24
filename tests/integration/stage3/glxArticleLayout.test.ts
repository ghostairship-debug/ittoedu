// @vitest-environment node
import { build } from 'esbuild'
import { EditorState } from 'prosemirror-state'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { compileHtml, ReaderSources } from '../../../src/core/delivery/html'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyArticleMedia, articleColumns, articleLayout, articleRef, articleStructure, articleWidth, type ArticleMedia } from '../../../src/renderer/glx/glxArticleLayoutSource'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { editorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { framePatches } from '../../../src/renderer/glx/glxLiveFramePatch'
import { passageAt, passageSource } from '../../../src/renderer/glx/glxPassageSource'
import { writeReaderNote } from '../../../src/shared/html/v2/glxPassage'

vi.mock('electron', () => ({ app: {} }))

const owner = 'text/body.html'
const article = '<!doctype html><html><head><title>阅读</title></head><body><article><h2>分组</h2>' +
  '<p>同名词 <a href="#end">链接</a></p><p id="end">同名词 <!--笔记--><span>公式</span></p>' +
  '<script>document.title="已运行"</script></article></body></html>'
const paragraphs = (source: string) => articleLayout(source, source.indexOf('<p>'), source.lastIndexOf('</p>') + 4)

it('changes selected paragraph roles without losing attributes, mixed content or repeated text', () => {
  const source = articleStructure(paragraphs(article), 'h3')
  const headings = articleLayout(source, source.indexOf('<h3>'), source.lastIndexOf('</h3>') + 5)
  expect(headings.headings.map(h => h.level)).toEqual([2, 3, 3])
  const list = articleStructure(headings, 'ol')
  const items = articleLayout(list, list.indexOf('<li>'), list.lastIndexOf('</li>') + 5)
  expect(articleStructure(items, 'p')).toBe(article)
  expect(items.paragraphKind).toBe('ol')
  expect(articleStructure(items, 'table')).toContain('<td id="end">同名词 <!--笔记--><span>公式</span></td></tr>')
  const split = '<article><ul id="x" class="demo"><li>甲<li>乙<li>丙</ul></article>'
  const partial = articleStructure(articleLayout(split, split.indexOf('<li>乙'), split.indexOf('<li>丙')), 'h2')
  expect(partial).toContain('甲</ul><h2>乙</h2><ul class="demo"><li>丙')
  expect(partial.match(/id="x"/g)).toHaveLength(1)
  const ordered = '<ol start="7"><li>甲<li value="11">乙<li>丙</ol>'
  const second = articleLayout(ordered, ordered.indexOf('<li value'), ordered.indexOf('<li>丙'))
  expect(articleStructure(second, 'p')).toContain('<ol start="12"><li>丙</ol>')
})

it('keeps original paragraphs and scripts on column changes, media edits and caption updates', () => {
  const columns = articleColumns(paragraphs(article), 2)
  expect(columns).toContain('columns: 14em 2')
  expect(articleColumns(paragraphs(columns), 1)).toBe(article)
  const wide = articleWidth(paragraphs(article), '72rem')
  expect(wide).toContain('max-width: 72rem')
  const video: ArticleMedia = { kind: 'video', src: '../media/clip.mp4', caption: '第 1 段', alt: '说明',
    track: '../media/zh.vtt', width: 45, placement: 'sticky', x: 0, y: 0, behind: false }
  const layout = paragraphs(applyArticleMedia(paragraphs(wide), video))
  const changed = applyArticleMedia(layout, { ...video, caption: '换片 <重播>', src: '../media/scene.mp4', track: '' }, layout.figures[0])
  expect(changed).toContain('position: sticky')
  expect(changed).toContain('src="../media/scene.mp4"')
  expect(changed).toContain('换片 &lt;重播&gt;')
  expect(changed).not.toContain('<track')
  expect(changed).toContain('<!--笔记--><span>公式</span>')
  expect(changed).toContain('<script>document.title="已运行"</script>')
  const raw = paragraphs(article.replace('</article>', '<img id="photo" src="../img.svg" onclick="this.hidden=true"></article>'))
  const placed = applyArticleMedia(raw, { ...raw.figures[0].data, src: '../other.svg', placement: 'paper',
    behind: true, caption: '现场', x: 12, y: 23 }, raw.figures[0])
  expect(placed).toContain('position: relative')
  expect(placed).toContain('isolation: isolate')
  expect(placed).toContain('onclick="this.hidden=true"')
  expect(placed).toContain('<figcaption>现场</figcaption>')
  const adopted = paragraphs(placed)
  const replaced = applyArticleMedia(adopted, { ...adopted.figures[0].data, src: '../next.svg' }, adopted.figures[0])
  expect(paragraphs(replaced).figures[0].data).toMatchObject({ src: '../next.svg', x: 12, y: 23,
    placement: 'paper', behind: true, caption: '现场' })
})

const harness = `
  import {createRoot} from 'react-dom/client'
  import {SelectionQuickBar} from './src/renderer/editing/quickbar/SelectionQuickBar'
  import {GlxArticleLayout} from './src/renderer/glx/GlxArticleLayout'
  const root = createRoot(document.getElementById('fixture'))
  function show(source) {
    window.source = source
    root.render(<SelectionQuickBar label="段落" anchor={{left:90,top:120,width:260,height:24}}
      bounds={{left:0,top:0,bottom:760,right:900}}>
      <GlxArticleLayout source={source} from={source.indexOf('<p id="end"')} to={source.lastIndexOf('</p>')+4}
        project={{files:window.files,manifest:{}}} path="text/body.html" onLocate={from=>window.located=from} onSource={show}/>
    </SelectionQuickBar>)
  }
  show(window.original)
`

it('places a selected picture and interactive HTML, returns to the heading and reads both offline on a narrow screen', async () => {
  const picture = 'media/img 1.svg'
  const files = { [owner]: article, [picture]: '<svg width="80" height="60" xmlns="http://www.w3.org/2000/svg"><circle r="18"/></svg>',
    'demo.html': '<button onclick="this.textContent=42">计算</button>' }
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() }, platform: 'browser',
    bundle: true, write: false, outdir: 'in-memory', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 760 } })
    page.setDefaultTimeout(4500)
    await page.setContent('<!doctype html><div id="fixture"></div>')
    await page.evaluate(data => Object.assign(window, { original: data['text/body.html'], files: data }) && undefined, files)
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    const click = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
    await click('图文与排版')
    await click('目录')
    await click(/分组/)
    expect(await page.evaluate(() => Reflect.get(window, 'located'))).toBe(article.indexOf('<h2>'))
    await click('图文与排版')
    await page.getByLabel('原件', { exact: true }).selectOption(articleRef(owner, picture))
    await page.getByLabel('摆放').selectOption('left')
    await page.getByLabel('替代文字').fill('圆形')
    await page.getByLabel('题注').fill('示意图')
    await click('插入图片')
    for (const mode of ['both', 'paragraph', 'left']) {
      await click('图文与排版')
      await page.getByLabel('编辑对象').selectOption('0')
      await page.getByLabel('摆放').selectOption(mode)
      await click('应用调整')
      const current: string = await page.evaluate(() => Reflect.get(window, 'source'))
      const { figures } = articleLayout(current, current.indexOf('<p id="end"'), current.lastIndexOf('</p>') + 4)
      expect(figures.map(item => item.data.placement)).toEqual([mode])
    }
    await click('图文与排版')
    await page.getByLabel('原件', { exact: true }).selectOption('../demo.html')
    await page.getByLabel('媒体标题').fill('试一试')
    await click('插入网页')
    await click('图文与排版')
    await click('段落与分栏')
    await page.getByLabel('段落行距').selectOption('1.75')
    await page.getByLabel('段落对齐').selectOption('center')
    await page.getByLabel('段落底色').selectOption('#fff4c2')
    await page.getByLabel('段落溢出').selectOption('grow')
    await click('应用到选中段落')
    const source: string = await page.evaluate(() => Reflect.get(window, 'source'))
    expect(source.indexOf('示意图')).toBeGreaterThan(source.indexOf('</a>'))
    expect(source.indexOf('示意图')).toBeLessThan(source.indexOf('<p id="end"'))
    await click('图文与排版')
    await click('段落与分栏')
    await page.getByLabel('段落类型').selectOption('h3')
    await click('转换选段')
    const converted = await page.evaluate(() => Reflect.get(window, 'source'))
    expect(converted).toContain('<h3 id="end"')
    expect(converted).toContain('<!--笔记--><span>公式</span></h3>')
    const project = modelToProjectData(createGlxModel({ title: '混排', entry: owner, files:
      Object.fromEntries(Object.entries({ ...files, [owner]: source }).map(([path, value]) => [path, Buffer.from(value)])) }))
    const reader = await compileHtml(source, owner, new ReaderSources(project))
    await page.setContent(reader)
    expect(await page.locator('#end').evaluate((p: HTMLElement) => [p.style.lineHeight, p.style.textAlign, p.style.backgroundColor, p.style.height]))
      .toEqual(['1.75', 'center', 'rgb(255, 244, 194)', 'auto'])
    expect(await page.locator('p').first().getAttribute('style')).toBeNull()
    const figure = page.locator('figure').first()
    expect(await figure.evaluate(el => getComputedStyle(el).float)).toBe('left')
    await page.setViewportSize({ width: 390, height: 760 })
    expect(await figure.evaluate(el => getComputedStyle(el).float)).toBe('none')
    expect(await page.getByAltText('圆形').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(80)
    const frame = page.frameLocator('iframe[title="试一试"]')
    await frame.getByText('计算').click()
    await frame.getByText('42').waitFor()
  } finally { await browser.close() }
}, 25_000)

it('wraps real lines around the captioned media, edits from the right lane and moves the anchor with its paragraph', async () => {
  const text = '沿河的小径通往远处的车站，到了车站再向右转，就能看到两排银杏。'.repeat(5)
  const source = '<!doctype html><html><head><style>main{max-width:660px;margin:auto}section{max-width:516px}</style></head>' +
    '<body><main><section><h2>出发</h2><p>' + text + '</p><p id="return">回程</p></section></main></body></html>'
  const selection = (src: string, start = '<p>') => articleLayout(src, src.indexOf(start), src.indexOf('</p>', src.indexOf(start)) + 4)
  const data: ArticleMedia = { kind: 'img', src: '../map.svg', caption: '路线', alt: '地图', track: '',
    width: 35, placement: 'both', x: 25, y: 12, behind: false }
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
    page.setDefaultTimeout(3500)
    const show = async (src: string, editing = false) => {
      const project = modelToProjectData(createGlxModel({ title: '路线', entry: owner, files: {
        [owner]: Buffer.from(src), 'map.svg': Buffer.from('<svg width="180" height="80" xmlns="http://www.w3.org/2000/svg"/>'),
      } }))
      await page.setContent(editing ? await renderGlxSource(project, owner, {
        editing, renderOffice: async () => '', mediaUrl: path => path,
      }) : await compileHtml(src, owner, new ReaderSources(project)))
      return project
    }
    const wrapped = applyArticleMedia(selection(source), data)
    const project = await show(wrapped, true)
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'attached' })
    const lanes = await page.evaluate(() => {
      const figure = document.querySelector('figure')!.getBoundingClientRect()
      const text = document.querySelector('p')!
      const range = document.createRange()
      const rects = [...text.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).flatMap(n => {
        range.selectNodeContents(n)
        return [...range.getClientRects()].filter(rect => rect.top < figure.bottom)
      })
      const right = rects.find(rect => rect.left >= figure.right && rects.some(a => a.right <= figure.left && a.top === rect.top))!
      return { hits: rects.filter(r => r.right > figure.left && r.left < figure.right).length,
        x: (right.left + 3) / innerWidth, y: (right.y + right.height / 2) / innerHeight }
    })
    expect(lanes.hits).toBe(0)
    const activate = async (point: { x: number; y: number }) => editorHit.parse(await page.evaluate(({ x, y }) => new Promise(resolve => {
      addEventListener('message', event => { if (event.data.type === 'glx.edit.hit' || event.data.type === 'glx.edit.miss') resolve(event.data) })
      window.postMessage({ type: 'glx.edit.activate', request: 1, x, y }, '*')
    }), point))
    const hit = await activate(lanes)
    expect(hit.staticRun).toBe(true)
    const passage = passageAt(wrapped, hit)!
    expect(passage.model.textContent).toBe(text)
    expect(passage.focus).toBeGreaterThan(5)
    const edited = EditorState.create({ doc: passage.model }).tr.insertText('路标', passage.focus).doc
    const changed = passageSource(edited, passage).source
    expect(changed).toContain(text.slice(0, passage.focus - 1) + '路标' + text.slice(passage.focus - 1))
    expect(changed).not.toContain('data-flow-bilateral-gap')
    const sync = (before: string, after: string) => page.evaluate(patches => new Promise(resolve => {
      function reply(event: MessageEvent) {
        if (event.data.type !== 'glx.edit.result') return
        removeEventListener('message', reply)
        resolve(event.data.ok)
      }
      addEventListener('message', reply)
      window.postMessage({ type: 'glx.edit.patch', request: 2, revision: 2, patches }, '*')
    }), framePatches(before, after, project, owner))
    expect(await sync(wrapped, changed)).toBe(true)
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'attached' })
    expect(await page.locator('p').first().textContent()).toBe(edited.textContent)
    expect(await sync(changed, wrapped)).toBe(true)
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'attached' })
    const current = selection(wrapped)
    const anchoredHere = applyArticleMedia(current, { ...data, placement: 'paragraph' }, current.figures[0])
    expect(await sync(wrapped, anchoredHere)).toBe(false)
    await page.evaluate(() => {
      const fragment = document.querySelector('[data-flow-bilateral-gap]')!.nextSibling as Text
      fragment.data = fragment.data
    })
    expect(await sync(wrapped, changed)).toBe(false)
    const adjust = (src: string, patch: Partial<ArticleMedia>, move = false) => {
      const layout = selection(src, move ? '<p id="return">' : '<p>')
      const figure = layout.figures[0]
      return applyArticleMedia(layout, { ...figure.data, ...patch }, figure, move)
    }
    const video = source.replace('</section>', '<figure><video controls title="视频" style="width:100%;height:90px"></video>' +
      '<figcaption>开头<a href="#return">回程</a>结束</figcaption></figure></section>')
    const captioned = adjust(video, { captionParts: ['开始', '回程 & 返航', '结束'], width: 35, placement: 'both', alt: '路线讲解' })
    await show(captioned)
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'attached' })
    expect(await page.locator('video').getAttribute('aria-label')).toBe('路线讲解')
    expect(await page.locator('figcaption a').textContent()).toBe('回程 & 返航')
    const floating = adjust(captioned, { placement: 'viewport', x: 10, y: 15 })
    await show(floating)
    expect(await page.locator('figure').evaluate(f => getComputedStyle(f).position)).toBe('fixed')
    const returned = adjust(floating, { placement: 'inline' })
    await show(returned)
    expect(await page.locator('figure').evaluate(f => getComputedStyle(f).position)).toBe('static')
    expect(await page.locator('video[controls][title="视频"]').count()).toBe(1)
    expect(selection(returned).figures[0].data).toMatchObject({
      captionParts: ['开始', '回程 & 返航', '结束'], alt: '路线讲解', placement: 'inline', title: '视频',
    })
    const from = source.indexOf('车站')
    const annotated = writeReaderNote({ source, from, to: from + 2 }, '候车的地方')
    await page.goto('about:blank')
    await show(annotated, true)
    const notePoint = await page.locator('[popovertarget]').evaluate(el => {
      const b = el.getBoundingClientRect()
      return { x: (b.left + b.width / 2) / innerWidth, y: (b.top + b.height / 2) / innerHeight }
    })
    const note = passageAt(annotated, await activate(notePoint))!
    expect(note.atomic).toBe(true)
    expect(note.model.nodeAt(note.focus)?.attrs.label).toBe('车站')
    await show(adjust(changed, { caption: '去程路线', width: 32 }))
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'attached' })
    await page.setViewportSize({ width: 390, height: 800 })
    await page.waitForSelector('[data-flow-bilateral-gap]', { state: 'detached' })
    expect(await page.locator('p').first().textContent()).toBe(edited.textContent)
    await page.setViewportSize({ width: 1280, height: 800 })
    const anchored = adjust(changed, { placement: 'paragraph', x: 25, y: 12, behind: true }, true)
    await show(anchored)
    expect(await page.evaluate(() => {
      const f = document.querySelector('figure')!, p = document.querySelector('#return')!
      const before = f.getBoundingClientRect().top - p.getBoundingClientRect().top
      document.querySelector('h2')!.style.height = '200px'
      return [f.parentElement === p.parentElement, f.getBoundingClientRect().top - p.getBoundingClientRect().top - before,
        f.style.left, f.style.top, f.style.zIndex]
    })).toEqual([true, 0, '25%', '12%', '-1'])
    const columns = articleColumns(selection(anchored), 2)
    const wide = adjust(columns, { placement: 'wide' })
    await show(wide)
    expect(await page.evaluate(() => {
      const p = document.querySelector('p')!, f = document.querySelector('figure')!.getBoundingClientRect()
      return [p.getClientRects().length, p.parentElement!.clientWidth, f.width, f.left]
    })).toEqual([2, 516, 1152, 64])
    await show(adjust(wide, { placement: 'full' }))
    expect(await page.locator('figure').evaluate(f => f.clientWidth)).toBe(1280)
    await page.setViewportSize({ width: 390, height: 800 })
    expect(await page.locator('p').first().evaluate(p => [p.getClientRects().length, document.documentElement.scrollWidth])).toEqual([1, 390])
  } finally { await browser.close() }
}, 20_000)
