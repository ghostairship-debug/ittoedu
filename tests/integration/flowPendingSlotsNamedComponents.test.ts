// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { alignFlowBlocks, parseFlowHtml, serializeFlowHtml } from '../../src/shared/document/html'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { compileDelivery } from '../../src/core/delivery'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { launchTestChromium } from '../helpers/launchTestChromium'

const DOC = 'docs/讲义.html'
const HANDOUT = `<!doctype html><html><body>
<h1>地球公转</h1>
<figure><img src="../assets/轨道.svg" alt="地球轨道示意图"><figcaption>图 1 轨道</figcaption></figure>
<p><iframe src="../components/公转模拟.html" title="公转演示" style="width:100%;height:360px"></iframe></p>
<iframe src="../components/季节.html" title="季节变化" data-wrap="right"></iframe>
<iframe src="https://example.org/embed"></iframe>
</body></html>`

const ORBIT = { id: 'orbit', filename: '轨道.svg', mimeType: 'image/svg+xml', kind: 'image' as const, path: 'assets/轨道.svg', byteLength: 3 }
const context = { assets: {}, packageName: (id: string) => id }
const handout = () => parseFlowHtml(HANDOUT, { assets: {} })
const local = () => serializeFlowHtml({ title: '讲义', blocks: handout().blocks }, context)

describe('handout media and named HTML references', () => {
  it('keeps written references, titles, size and wrap through a second source read', () => {
    const { blocks, diagnostics } = handout()
    expect(blocks.find(b => b.type === 'media')).toMatchObject({ source: '../assets/轨道.svg',
      altText: '地球轨道示意图', mediaKind: 'image' })
    expect(blocks.filter(b => b.type === 'course-component')).toMatchObject([
      { name: '公转模拟', title: '公转演示', height: 360 }, { name: '季节', title: '季节变化', wrap: 'right' },
    ])
    expect(diagnostics.map(item => item.code)).toEqual(['flow-iframe'])
    const html = local()
    expect(html).toContain('<img src="../assets/轨道.svg" alt="地球轨道示意图">')
    expect(html).toContain('<iframe src="../components/公转模拟.html" title="公转演示" height="360"></iframe>')
    expect(html).toContain('<iframe src="../components/季节.html" title="季节变化" data-wrap="right"></iframe>')
    const again = parseFlowHtml(html, { assets: {} })
    expect(again.diagnostics).toEqual([])
    expect(alignFlowBlocks(again.blocks, blocks, context).blocks).toEqual(blocks)
  })

  it('binds only a matching image and retains its pending source when the asset is missing or incompatible', () => {
    const html = local()
    const photo = (asset?: typeof ORBIT | Omit<typeof ORBIT, 'kind'> & { kind: 'video' }) =>
      parseFlowHtml(html, { assets: asset ? { orbit: asset } : {} }).blocks.find(b => b.type === 'media')
    expect(photo()).not.toHaveProperty('assetId')
    expect(photo(ORBIT)).toMatchObject({ source: '../assets/轨道.svg', assetId: 'orbit' })
    expect(photo({ ...ORBIT, filename: '改名.svg', path: 'assets/改名.svg' })).not.toHaveProperty('assetId')
    expect(photo({ ...ORBIT, kind: 'video' })).not.toHaveProperty('assetId')
  })

  it('reports missing siblings by name, then uses a relocated matching file without discarding the other authored content', () => {
    const html = local().replace('公转模拟.html', '地球公转.html')
    const before = extractHtmlResources({ html })
    expect(before.diagnostics).toContainEqual(expect.objectContaining({ reference: '../components/地球公转.html' }))
    const after = extractHtmlResources({ html, siblingFiles: new Map([
      ['../components/地球公转.html', Buffer.from('<p>地球绕太阳公转</p>')],
    ]) })
    expect(after.html).toContain('地球绕太阳公转')
    expect(after.html).toContain('地球公转</h1>')
    expect(after.diagnostics.some(issue => issue.reference === '../components/季节.html')).toBe(true)
    expect(after.diagnostics.some(issue => issue.reference === '../components/地球公转.html')).toBe(false)
  })

  it('reopens the handout and runs its actual local iframe documents offline', async () => {
    const model = createGlxModel({ title: '讲义', entry: DOC, files: {
      [DOC]: Buffer.from(local()),
      [ORBIT.path]: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="35"></svg>'),
      'components/公转模拟.html': Buffer.from('<button onclick="this.textContent=42">公转</button>'),
      'components/季节.html': Buffer.from('<h2>夏至</h2>'),
    } })
    const project = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
    const { html } = await compileDelivery(project)
    const browser = await launchTestChromium()
    try {
      const page = await browser.newPage({ offline: true })
      page.setDefaultTimeout(4000)
      await page.setContent(html)
      const button = page.frameLocator('[title="公转演示"]').getByRole('button')
      await button.click()
      expect(await button.textContent()).toBe('42')
      expect(await page.frameLocator('[title="季节变化"]').getByRole('heading').textContent()).toBe('夏至')
      expect(await page.getByAltText('地球轨道示意图').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(90)
    } finally { await browser.close() }
  })
})
