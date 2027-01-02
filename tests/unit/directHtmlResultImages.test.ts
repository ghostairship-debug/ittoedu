// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles, prepareDirectHtml } from '../../src/main/workbench/execution/directHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'

const png = (width: number) => sharp({ create: { width, height: 12, channels: 3, background: '#468' } }).png().toBuffer()

it('packages a shared result used by the page and its named script and stylesheet', async () => {
  const source = '<base href="parts/"><link rel="stylesheet" href="css/lesson.css">'
    + '<img src="cw-result:hero"><img id="other"><script src="js/reader.js"></script>'
  const answer = ['~~~html', source, '~~~', 'parts/js/reader.js', '~~~js',
    'document.getElementById("other").src="cw-result:hero"', '~~~', 'parts/css/lesson.css', '~~~css',
    'body{background-image:url(cw-result:hero)}', '~~~', 'unused.js', '~~~js', 'new Image().src="cw-result:unused"', '~~~'].join('\n')
  const requested: string[] = []
  const page = await collectPageFiles(source, [], undefined, true, async id => {
    requested.push(id)
    return { bytes: await png(49), mimeType: 'image/png' }
  }, undefined, answer)
  expect(requested).toEqual(['hero'])
  expect(page.missing).toEqual([])
  const closure = await captureHtmlClosure({ html: page.source, portableData: true,
    siblingFiles: new Map(Object.entries(page.resources.assets)) })
  const bytes = await preparePortableHtml({ filename: 'index.html', text: page.source, closure }, [], { readerProfile: 'uncompressed' })
  // JSDOM returns the literal var() expression instead of the computed URL.
  const browser = await launchTestChromium()
  try {
    const tab = await browser.newPage({ offline: true })
    const html = new TextDecoder().decode(bytes)
    await tab.setContent(html)
    const [first, other, background] = await tab.evaluate(() => [document.images[0].src,
      document.images[1].src, getComputedStyle(document.body).backgroundImage])
    expect(other).toBe(first)
    expect(background).toContain(first)
    expect((await sharp(Buffer.from(first.split(',')[1]!, 'base64')).metadata()).width).toBe(49)
    expect(html.split(first.split(',')[1])).toHaveLength(2)
  } finally { await browser.close() }
})

it('locates the sole unnamed script in direct HTML output and resolves script-only results', async () => {
  const source = '<base href="parts/chapter.html?v=1"><script src="reader.js?v=3"></script>'
  const answer = ['~~~html', source, '~~~', '~~~js', 'new Image().src="cw-result:hero"', '~~~'].join('\n')
  const page = await prepareDirectHtml(answer, [], undefined, async () => ({ bytes: await png(23), mimeType: 'image/png' }))
  expect(page.missing).toEqual([])
  expect(new TextDecoder().decode(page.resources.assets['parts/reader.js'])).toContain('data:image/png;base64,')
})

it('uses a directory base with a query for named and unnamed companions in a new HTML draft', async () => {
  const current = 'new@image_' + '1'.repeat(64), earlier = 'old@image_' + '2'.repeat(64)
  const html = '<base href="parts/?v=1"><link rel="stylesheet" href="lesson.css"><body><img id="pic"><script src="reader.js"></script>'
  const answer = ['~~~html', html, '~~~', 'parts/reader.js', '~~~js',
    'document.images[0].src="cw-result:' + current + '"', '~~~', 'reader.js', '~~~js',
    'document.images[0].src="cw-result:' + earlier + '"', '~~~', '~~~css', 'body{color:blue}', '~~~'].join('\n')
  const requested: string[] = []
  const page = await prepareDirectHtml(answer, [], undefined, async id => {
    requested.push(id)
    return { mimeType: 'image/png', bytes: await png(id === current ? 49 : 12) }
  })
  expect(page.missing).toEqual([])
  expect(requested).toEqual([current])
  expect(Object.keys(page.resources.assets).sort()).toEqual(['parts/lesson.css', 'parts/reader.js'])
  const closure = await captureHtmlClosure({ html: page.source, portableData: true,
    siblingFiles: new Map(Object.entries(page.resources.assets)) })
  const bytes = await preparePortableHtml({ filename: 'index.html', text: page.source, closure }, [], { readerProfile: 'uncompressed' })
  const { window } = new JSDOM(Buffer.from(bytes).toString(), { runScripts: 'dangerously' })
  try {
    expect(window.getComputedStyle(window.document.body).color).toBe('rgb(0, 0, 255)')
    const image = Buffer.from(window.document.images[0].src.split(',')[1], 'base64')
    expect((await sharp(image).metadata()).width).toBe(49)
  } finally { window.close() }
})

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
