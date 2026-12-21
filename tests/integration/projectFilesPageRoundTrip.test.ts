// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { compileDelivery } from '../../src/core/delivery'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { launchTestChromium } from '../helpers/launchTestChromium'

const SOURCE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>地球公转</title>
<style>
.stage { background: #f8fafc url("diagram.png") no-repeat; padding: 24px; }
.fragment { opacity: 1; }
</style>
</head>
<body>
<section class="stage" id="intro">
  <h1 class="fragment">四季的成因&nbsp;·&nbsp;导入</h1>
  <p title="提示 &quot;引号&quot; &amp; 符号">温度 &lt; 30 &amp; 光照 &gt; 10</p>
  <img src="diagram.png" alt="地轴倾斜示意">
  <img src="photo.png" alt="照片">
  <svg viewBox="0 0 100 50" width="200"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="100" height="50" fill="url(#g)"/><foreignObject width="10" height="10"><p>内嵌</p></foreignObject></svg>
  <table><tr><th>季节</th><td>夏</td></tr></table>
  <pre>
  缩进的代码
</pre>
  <template><p>模板内容</p></template>
  <!-- 教师备注 -->
  <details><summary>展开</summary><p>原生交互</p></details>
  <script type="application/json" id="chart">{"chartType":"bar","title":"日照","categories":["春","夏"],"series":[{"name":"时长","values":[10,14]}]}</script>
  <script id="outline" type="application/json">{"blocks":[
    {"type":"heading","level":2,"content":{"inlines":[{"type":"text","text":"要点"}]}},
    {"type":"paragraph","content":{"inlines":[{"type":"text","text":"能量 "},{"type":"math","latex":"E=mc^2","accessibleText":"E 等于 m c 平方"}]}},
    {"type":"list","ordered":true,"items":[{"content":{"inlines":[{"type":"text","text":"第一条"}]}},{"content":{"inlines":[{"type":"text","text":"第二条"}]}}]},
    {"type":"formula","latex":"a^2+b^2=c^2","accessibleText":"勾股定理"},
    {"type":"table","columns":[{"id":"c1","header":{"inlines":[{"type":"text","text":"列"}]}}],"rows":[{"id":"r1","cells":{"c1":{"inlines":[{"type":"text","text":"值"}]}}}]},
    {"type":"section","title":{"inlines":[{"type":"text","text":"拓展"}]},"collapsedByDefault":false,"blocks":[{"type":"paragraph","content":{"inlines":[{"type":"text","text":"更多 <\\/script> 内容"}]}}]}
  ]}</script>
  <iframe title="内嵌模拟" srcdoc="<!doctype html><html><body><img src=&quot;diagram.png&quot;><script>document.body.dataset.ready = '1'</script></body></html>"></iframe>
</section>
</body>
</html>
`


const entry = 'slides/公转.html'
const image = (width: number) => sharp({ create: { width, height: 3, channels: 4, background: '#dcfce7' } }).png().toBuffer()

async function archive(source: string) {
  const model = createGlxModel({ title: '地球公转', entry, files: {
    [entry]: Buffer.from(source), 'slides/diagram.png': await image(2), 'slides/photo.png': await image(5),
  } })
  return readGlxModel(await createGlxBytes(model))
}

it('reopens a rich page as the original HTML including inline data, comments, templates and source-relative media', async () => {
  const reopened = modelToProjectData(await archive(SOURCE))
  expect(reopened.files[entry]).toBe(SOURCE)
  const { data } = inspectHtmlSource(String(reopened.files[entry]))
  expect(data.map(item => item.name)).toEqual(['chart', 'outline'])
  expect(data[0].value).toMatchObject({ series: [{ values: [10, 14] }] })
  expect(JSON.stringify(data[1].value)).toContain('更多 </script> 内容')
  expect(await sharp(reopened.files['slides/photo.png']).metadata()).toMatchObject({ width: 5, height: 3 })
})

it('combines source-position edits with an ordinary file patch and restores the edited page on undo', async () => {
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(SOURCE).roots)
  const heading = nodes.find(node => node.name === 'h1')!
  const paragraph = nodes.find(node => node.name === 'p' && node.attributes.title)!
  if (!heading.address || !paragraph.address || !paragraph.children[0].address) throw new Error('Missing source position')
  const edit = applyHtmlSourceEdit(SOURCE, { type: 'batch', commands: [
    { type: 'style', target: heading.address, patch: { position: 'absolute', left: '120px', top: '48px', width: '640px', color: '#1d4ed8' } },
    { type: 'attributes', target: paragraph.address, patch: { class: 'note emphasis' } },
    { type: 'text', target: paragraph.children[0].address, text: '温度 < 30 & 光照 > 10，人工修改' },
  ] })
  if (!edit.ok) throw new Error(edit.message)
  const model = await archive(edit.source)
  const session = new ProjectEditSession(modelToProjectData(model))
  const result = await executeGlxSourceTool(session, { name: 'file.patch', input: {
    source: 'project', path: entry, oldText: '人工修改', newText: '模型修改',
  } })
  expect(result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const modelAfter = projectDataToGlxModel(session.snapshot(), model)
  const html = String(modelToProjectData(await readGlxModel(await createGlxBytes(modelAfter))).files[entry])
  expect(html).toBe(edit.source.replace('人工修改', '模型修改'))
  const edited = flattenHtmlSourceNodes(inspectHtmlSource(html).roots)
  expect(edited.find(node => node.name === 'p')!).toMatchObject({
    attributes: { title: '提示 "引号" & 符号', class: 'note emphasis' },
    children: [{ value: '温度 < 30 & 光照 > 10，模型修改' }],
  })
  expect(edited.find(node => node.name === 'h1')!.attributes.style).toMatch(/left:\s*120px/)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[entry]).toBe(edit.source)
})

it('keeps a new reference until a local file supplies it without losing the other image', async () => {
  const html = '<img src="photo.png" alt="照片"><img src="新增.png" alt="示意图">'
  const siblingFiles = new Map([['photo.png', await image(2)]])
  const pending = extractHtmlResources({ html, siblingFiles })
  expect(pending.html).toContain('新增.png')
  expect(pending.diagnostics).toContainEqual(expect.objectContaining({ code: 'missing-relative-resource', level: 'warning' }))
  siblingFiles.set('新增.png', await image(5))
  const filled = extractHtmlResources({ html, siblingFiles })
  expect(filled.diagnostics).toEqual([])
  expect(filled.html).toContain('alt="示意图"')
  expect(filled.html).toContain('alt="照片"')
})

it('runs the page and child script offline with actual source-relative images and native controls after reopening', async () => {
  const source = SOURCE.replace('</section>', '</section><script>document.title=JSON.parse(document.getElementById("chart").textContent).title</script>')
  const { html } = await compileDelivery(modelToProjectData(await archive(source)))
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(4000)
    await page.setContent(html)
    expect(await page.title()).toBe('日照')
    expect(await page.locator('img').evaluateAll(images => images.map(node => (node as HTMLImageElement).naturalWidth))).toEqual([2, 5])
    expect(await page.locator('svg linearGradient').getAttribute('id')).toBe('g')
    expect(await page.locator('foreignObject p').textContent()).toBe('内嵌')
    await page.locator('summary').click()
    expect(await page.locator('details p').isVisible()).toBe(true)
    const child = page.frameLocator('iframe')
    expect(await child.locator('body').getAttribute('data-ready')).toBe('1')
    expect(await child.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(2)
  } finally { await browser.close() }
})
