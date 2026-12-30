// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles } from '../../src/main/workbench/execution/directHtml'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'

const png = (width: number) => sharp({ create: { width, height: 12, channels: 3, background: '#468' } }).png().toBuffer()

it('embeds a result when the base has no portable sibling path and still reports an unavailable result', async () => {
  const source = '<base href="/parts/"><img src="cw-result:ready"><img src="cw-result:pending">'
  const page = await collectPageFiles(source, [], undefined, true, async id =>
    id === 'ready' ? { bytes: await png(49), mimeType: 'image/png' } : null)
  expect(page.missing).toEqual(['pending'])
  const encoded = /src="data:image\/png;base64,([^"]+)"/.exec(page.source)![1]
  expect((await sharp(Buffer.from(encoded, 'base64')).metadata()).width).toBe(49)
})

it('resolves the same picture from HTML, the document base and the entry URL', async () => {
  const source = '<base href="parts/"><img src="cw-result:hero"><img id="a"><img id="b">'
    + '<script>const src="cw-result:hero";a.src=new URL(src,location.href);b.src=new URL(src,document.baseURI)</script>'
  const page = await collectPageFiles(source, [], undefined, true, async () => ({ bytes: await png(49), mimeType: 'image/png' }))
  const dom = new JSDOM(page.source, { url: 'https://test.invalid/unit/index.html', runScripts: 'dangerously' })
  try {
    const images = [...dom.window.document.images]
    expect(images).toHaveLength(3)
    for (const { src } of images) {
      const bytes = src.startsWith('data:') ? Buffer.from(src.split(',')[1]!, 'base64')
        : page.resources.assets[new URL(src).pathname.slice('/unit/'.length)]
      expect(bytes, src).toBeDefined()
      expect((await sharp(bytes).metadata()).width).toBe(49)
    }
  } finally { dom.window.close() }
})

it.each(['parts/', 'parts/chapter.html'])('resolves a new picture under the local HTML base %s', async base => {
  const withStyle = base.endsWith('/')
  const source = `<base href="${base}">` + (withStyle ? '<link rel="stylesheet" href="style.css">' : '')
    + '<img src="cw-result:new"><img src="missing.png">'
  const assets: Record<string, Uint8Array> = withStyle ? {
    'parts/style.css': Buffer.from('body{background-image:url(assets/result-1.png)}'),
    'parts/assets/result-1.png': await png(23),
  } : {}
  const page = await collectPageFiles(source, [], undefined, true, async () => ({ bytes: await png(49), mimeType: 'image/png' }),
    undefined, undefined, { assets, components: {} })
  expect(page.missing).toEqual(['parts/missing.png'])
  const files = new Map(Object.entries(page.resources.assets))
  const reopened = extractHtmlResources({ html: page.source, siblingFiles: files })
  expect(reopened.diagnostics.filter(item => item.code === 'missing-relative-resource').map(item => item.reference)).toEqual(page.missing)
  const key = 'parts/assets/result-' + (withStyle ? 2 : 1) + '.png'
  expect(reopened.localReferences).toContain(key)
  expect((await sharp(files.get(key)).metadata()).width).toBe(49)
  if (withStyle) expect((await sharp(files.get('parts/assets/result-1.png')).metadata()).width).toBe(23)
})

it.each(['submitted stylesheet', 'previous iframe'])('keeps the original picture used by a %s alongside a new result', async kind => {
  const prior = kind === 'previous iframe'
  const original = await png(23)
  const added = await png(49)
  const entry = prior ? '<iframe src="旧课.html"></iframe>' : '<link rel="stylesheet" href="assets/style.css"><main>原图</main>'
  const dependency = prior ? '旧课.html' : 'assets/style.css'
  const text = prior ? '<img src="assets/result-1.png">' : 'main{background-image:url(result-1.png)}'
  const old = { [dependency]: Buffer.from(text), 'assets/result-1.png': original }
  const directory = await mkdtemp(join(tmpdir(), 'original-result-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const materials = new AttachmentService({ directory })
  const earlier = async () => Promise.all(Object.entries(old).map(async ([path, bytes]) => {
    const card = await materials.receiveBytes({ name: path.replace(/^assets\//, ''), bytes, source: { kind: 'file' } })
    return { attachmentId: card.id, representationId: card.representations[0]!.id,
      delivery: path === dependency ? 'source' as const : 'inline' as const, role: 'reference' as const }
  }))
  const handle = prior ? 'job@image_' + 'a'.repeat(64) : 'cw-result:artwork'
  const page = await collectPageFiles(entry + '<img src="' + handle + '">', [], materials, true,
    async () => ({ bytes: added, mimeType: 'image/png' }), prior ? earlier : undefined,
    undefined, prior ? undefined : { assets: old, components: {} })
  expect(page.missing).toEqual([])
  expect(page.source).toBe(entry + '<img src="assets/result-2.png">')
  expect(new TextDecoder().decode(page.resources.assets[dependency])).toBe(text)
  expect((await sharp(page.resources.assets['assets/result-1.png']).metadata()).width).toBe(23)
  expect((await sharp(page.resources.assets['assets/result-2.png']).metadata()).width).toBe(49)
})
