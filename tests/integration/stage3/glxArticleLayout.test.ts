// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { compileHtml, ReaderSources } from '../../../src/core/delivery/html'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyArticleMedia, articleColumns, articleLayout, articleRef, articleWidth, type ArticleMedia } from '../../../src/renderer/glx/glxArticleLayoutSource'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const owner = 'text/body.html'
const article = '<!doctype html><html><head><title>阅读</title></head><body><article><h2>分组</h2>' +
  '<p>同名词 <a href="#end">链接</a></p><p id="end">同名词 <!--笔记--><span>公式</span></p>' +
  '<script>document.title="已运行"</script></article></body></html>'
const paragraphs = (source: string) => articleLayout(source, source.indexOf('<p>'), source.lastIndexOf('</p>') + 4)

it('keeps original paragraphs and scripts on column changes, media edits and caption updates', () => {
  const columns = articleColumns(paragraphs(article), 2)
  expect(columns).toContain('columns: 17em 2')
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
