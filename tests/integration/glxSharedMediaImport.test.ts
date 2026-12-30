// @vitest-environment node
import { mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { insertGlxMaterials } from '../../src/main/workbench/glx/GlxInsert'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { wavFixture } from '../helpers/glxMediaResources'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

async function offlineProgram(html: string, files: Record<string, string>) {
  const entry = 'index.html'
  const model = createGlxModel({ title: '图集', entry, files: Object.fromEntries(
    Object.entries({ [entry]: html, ...files }).map(([name, text]) => [name, Buffer.from(text)])) })
  const project = projectDelivery(modelToProjectData(model), { programPath: entry })
  const source = await compileHtml(html, entry, new ReaderSources(project))
  const { window } = new JSDOM(source, { runScripts: 'dangerously', resources: 'usable', url: 'file:///offline/index.html' })
  await new Promise<void>(resolve => window.addEventListener('load', () => resolve()))
  return window
}

it('selects the encoded image once even when a literal percent filename also exists', async () => {
  const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1" fill="' + color + '"/></svg>'
  const blue = svg('blue'), green = svg('green')
  const window = await offlineProgram('<body><script src="scripts/gallery.js"></script>', {
    'scripts/gallery.js': 'window.pick = name => { const p = new Image(); p.src = "./paint/" + name + ".svg"; return p.getAttribute("src") }',
    'paint/C#4.svg': blue, 'paint/c%234.svg': green, 'paint/蓝 色.svg': blue, 'paint/蓝%20色.svg': green,
  })
  try {
    const url = (source: string) => 'data:image/svg+xml;base64,' + Buffer.from(source).toString('base64')
    expect(window.pick('C%234')).toBe(url(blue))
    expect(window.pick('c%25234')).toBe(url(green))
    expect(window.pick(encodeURIComponent('蓝 色'))).toBe(url(blue))
    expect(window.pick('蓝%2520色')).toBe(url(green))
  } finally { window.close() }
})

it('keeps dynamic query and fragment values out of GLX image path discovery', async () => {
  const blue = '<svg xmlns="http://www.w3.org/2000/svg"><title>blue</title></svg>'
  const window = await offlineProgram(`<body><img id="hero"><img id="icon"><script>
    window.paint=(name,v)=>{
      document.getElementById("hero").src="paint%20cards/"+name+".svg?v="+v+"#q"
      document.getElementById("icon").src=\`paint%20cards/\${name}.svg#\${v}\`
    }
  </script>`, { 'paint cards/C#4.svg': blue, 'paint cards/C%234.svg': blue.replace('blue', 'red') })
  try {
    window.paint('C%234', '2')
    const src = 'data:image/svg+xml;base64,' + Buffer.from(blue).toString('base64')
    expect([...window.document.images].map(img => img.src)).toEqual([src + '#q', src + '#2'])
  } finally { window.close() }
})

it('embeds both conditional image choices relative to the effective page base in an external classic script', async () => {
  const red = '<svg xmlns="http://www.w3.org/2000/svg"><title>红</title></svg>'
  const blue = red.replace('红', '蓝')
  const window = await offlineProgram('<base href="parts/%2e?v=1"><body><img id="hero"><script src="scripts/pick.js"></script>', {
    'parts/scripts/pick.js': 'window.show = active => { const img = document.getElementById("hero"); img.src = active ? "red.svg" : "blue.svg" }',
    'parts/red.svg': red, 'parts/blue.svg': blue, 'parts/scripts/red.svg': blue,
  })
  try {
    for (const active of [true, false]) {
      window.show(active)
      expect(window.document.images[0].src).toBe('data:image/svg+xml;base64,' + Buffer.from(active ? red : blue).toString('base64'))
    }
  } finally { window.close() }
})

it('preserves the query and fragment of each repeated classic script in a GLX reader', async () => {
  const window = await offlineProgram('<script>window.results=[]</script>'
    + '<script src="./scripts/pick.js?v=1&amp;class=A%2BB#first"></script>'
    + '<script src="scripts/pick.js?class=C#second"></script>', {
    'scripts/pick.js': `(function () {
      const script = document.currentScript, url = new URL(script.src || document.URL)
      window.results.push([script.getAttribute("SRC"), url.pathname, url.searchParams.get("class"), url.hash])
    })()`,
  })
  try {
    expect(window.results).toEqual([
      ['./scripts/pick.js?v=1&class=A%2BB#first', '/scripts/pick.js', 'A+B', '#first'],
      ['scripts/pick.js?class=C#second', '/scripts/pick.js', 'C', '#second'],
    ])
  } finally { window.close() }
})

it.runIf(process.platform === 'win32')('从目录联接入库时保留网页和动态 SVG 当前稿，归并大小写后仍能离线取图', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察</h1>' })
  const site = join(draft.root, 'site'), link = join(draft.root, 'linked')
  const folder = join(site, 'paint'), html = join(site, 'title.html'), green = join(folder, 'green.svg')
  const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1" fill="' + color + '"/></svg>'
  await mkdir(folder, { recursive: true })
  await writeFile(html, '<h1>原文</h1>')
  await writeFile(green, svg('gray'))
  await writeFile(join(folder, 'Red.svg'), svg('red'))
  await writeFile(join(site, 'gallery.html'), '<img src="paint/red.svg"><script src="paint.js"></script>')
  await writeFile(join(site, 'paint.js'),
    'window.paint = name => { const pic = new Image(); pic.src = "./PAINT/" + name + ".svg"; return pic.src }')
  for (const [file, source] of [[html, '<h1>当前稿</h1>'], [green, svg('green')]]) {
    const { documentId, epoch, revision } = await draft.host.open(file)
    const result = await draft.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: 'edit-' + documentId, mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    expect(result.status).toBe('applied')
  }
  await symlink(site, link, 'junction')
  try {
    await insertGlxMaterials(draft.owner, [join(link, 'title.html'), join(link, 'gallery.html')],
      { epoch: draft.epoch, baseRevision: draft.session.revision, pageId: 'start', libraryOnly: true }, draft.host)
  } finally { await unlink(link) }
  const project = await draft.save()
  const entry = (suffix: string) => Object.keys(project.files).find(name => name.endsWith('/' + suffix))!
  expect.soft(project.files[entry('title.html')]).toMatch(/^\uFEFF?<h1>当前稿<\/h1>$/)
  const owner = entry('gallery.html')
  const reader = new ReaderSources(projectDelivery(project, { programPath: owner }))
  const code = reader.scriptResources(reader.text(reader.path(owner, 'paint.js')), { owner, workbookResponse: false })
  const window = {} as { paint(name: string): string }
  Function('window', 'Image', code)(window, class {})
  expect.soft(window.paint('Red')).toBe(reader.assetUrl(owner, 'paint/red.svg'))
  expect.soft(window.paint('green')).toBe('data:image/svg+xml;base64,' + Buffer.from(svg('green')).toString('base64'))
  expect(await readFile(html, 'utf8')).toBe('<h1>原文</h1>')
  expect(await readFile(green, 'utf8')).toBe(svg('gray'))
}, 20_000)

it.runIf(process.platform === 'win32')('目录联接下视频与 SVG 混用大小写时，整批网页仍可入库并重开', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察记录</h1>' })
  const first = join(draft.root, 'normal.html')
  const site = join(draft.root, 'site'), link = join(draft.root, 'linked')
  const media = join(site, 'originals'), alias = join(site, 'media')
  const video = await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const html = '<link rel="stylesheet" href="Media/show.css"><link rel="stylesheet" href="media/SHOW.css">' +
    '<video src="media/a.webm"></video><video src="MEDIA/b.webm"></video><video src="MEDIA/A.webm#t=1"></video>' +
    '<img src="logo.svg"><img src="LOGO.svg#mark">'
  await mkdir(media, { recursive: true })
  await writeFile(join(media, 'a.webm'), video)
  await writeFile(join(media, 'b.webm'), video)
  const css = join(media, 'show.css')
  await writeFile(css, 'body { color: gray }')
  const { documentId, epoch, revision } = await draft.host.open(css)
  const source = 'body { color: green }'
  const result = await draft.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: 'edit-css', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  expect(result.status).toBe('applied')
  await writeFile(join(site, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle id="mark" r="3"/></svg>')
  await writeFile(first, '<p>正常页</p>')
  await writeFile(join(site, 'mixed.html'), html)
  const skipped: string[] = []
  await symlink(site, link, 'junction')
  await symlink(media, alias, 'junction')
  try {
    await insertGlxMaterials(draft.owner, [first, join(link, 'mixed.html')], { epoch: draft.epoch, baseRevision: draft.session.revision,
      pageId: 'start', libraryOnly: true }, draft.host, skipped)
  } finally { await unlink(alias); await unlink(link) }
  expect(skipped).toEqual([])
  const project = await draft.save()
  const pages = Object.keys(project.files)
  expect(pages.some(file => file.endsWith('/normal.html'))).toBe(true)
  const page = pages.find(file => file.endsWith('/mixed.html'))!
  expect(project.files[page]).toBe(html)
  expect(project.manifest.media).toHaveLength(2)
  expect(pages.filter(file => /\/logo\.svg$/i.test(file))).toHaveLength(1)
  const reader = new ReaderSources(project, file => file)
  expect(reader.text(reader.path(page, 'media/show.css'))).toBe(source)
  expect(await readFile(css, 'utf8')).toBe('body { color: gray }')
  expect(reader.assetUrl(page, 'MEDIA/b.webm')).not.toBe(reader.assetUrl(page, 'media/a.webm'))
  expect(reader.assetUrl(page, 'MEDIA/A.webm#t=1')).toBe(reader.assetUrl(page, 'media/a.webm') + '#t=1')
  expect(reader.assetUrl(page, 'LOGO.svg#mark')).toBe(reader.assetUrl(page, 'logo.svg') + '#mark')
}, 20_000)

it.runIf(process.platform === 'win32')('同页大小写不同的同一视频只入库一次，另一网页仍有独立原件', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察记录</h1>' })
  const first = join(draft.root, 'one.html'), second = join(draft.root, 'two.html')
  const video = '<video controls src="./motion.webm"></video>'
  const both = video + '<video controls src="./MOTION.webm#t=1"></video>'
  await writeFile(join(draft.root, 'motion.webm'), await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm'))
  await writeFile(first, both)
  await writeFile(second, video)
  const skipped: string[] = []
  await insertGlxMaterials(draft.owner, [first, second], { epoch: draft.epoch, baseRevision: draft.session.revision,
    pageId: 'start', libraryOnly: true }, draft.host, skipped)
  expect(skipped).toEqual([])
  const project = draft.snapshot()
  expect(project.manifest.media).toHaveLength(2)
  const one = Object.keys(project.files).find(file => file.endsWith('/one.html'))!
  const two = Object.keys(project.files).find(file => file.endsWith('/two.html'))!
  expect(project.files[one]).toBe(both)
  const reader = new ReaderSources(project, file => draft.owner.readMediaRef(file)!.storageRef)
  const original = reader.assetUrl(one, './motion.webm')
  expect(reader.assetUrl(one, './MOTION.webm#t=1')).toBe(original + '#t=1')
  expect(reader.assetUrl(two, './motion.webm')).not.toBe(original)
})

it.each([
  { title: '网页与引用的视频一起入库', libraryOnly: true, filename: 'motion.webm', tag: 'video' },
  { title: '两份共用同一音频的网页一起拖入画布', libraryOnly: false, filename: 'shared.wav', tag: 'audio' },
])('$title，一次撤销重做后移走外部文件，保存冷开仍可读取两处媒体', async ({ libraryOnly, filename, tag }) => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察记录</h1>' })
  const bytes = libraryOnly ? await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm') : wavFixture()
  const media = join(draft.root, filename), first = join(draft.root, 'begin.html'), last = join(draft.root, 'end.html')
  const element = `<${tag} controls src="./${filename}"></${tag}>`
  await writeFile(media, bytes)
  await writeFile(first, '<h1>开始</h1>' + element)
  if (!libraryOnly) await writeFile(last, '<h1>结束</h1>' + element)
  const files = [first, libraryOnly ? media : last], skipped: string[] = []
  const baseRevision = draft.session.revision
  await insertGlxMaterials(draft.owner, files, { epoch: draft.epoch, baseRevision, pageId: 'start', libraryOnly,
    ...(!libraryOnly && { point: { x: 480, y: 300 } }) }, draft.host, skipped)
  expect(skipped).toEqual([])
  expect(draft.session.revision).toBe(baseRevision + 1)
  expect((await draft.history('undo')).manifest.media ?? []).toHaveLength(0)
  await draft.history('redo')
  for (const file of new Set([...files, media])) await rm(file)
  const target = join(draft.root, '观察记录.glx')
  await draft.host.saveGlx(draft.documentId, target)
  await closeTestDocuments(draft.host)
  const cold = new DocumentHostService(join(draft.root, 'reopened'))
  try {
    const opened = await cold.open(target), project = modelToProjectData(opened.model)
    const pages = Object.keys(project.files).filter(path => path.startsWith('web/') && path.endsWith('.html'))
    expect(pages).toHaveLength(libraryOnly ? 1 : 2)
    expect(project.canvas.blocks.map(block => block.path).sort()).toEqual(libraryOnly ? [] : pages.sort())
    const paths = pages.map(page => {
      expect(project.files[page]).toContain(element)
      return posix.join(posix.dirname(page), filename)
    })
    if (libraryOnly) paths.push('media/' + filename)
    expect(project.manifest.media?.slice().sort()).toEqual(paths.sort())
    for (const path of paths) {
      const ref = opened.model.resources.glx!.media[path]!
      const content = await cold.glx(opened.documentId).container!.readEntry(ref.storageRef)
      expect(Buffer.from(content)).toEqual(Buffer.from(bytes))
    }
  } finally { await closeTestDocuments(cold) }
}, 20_000)
