// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { transform } from 'esbuild'
import { unzipSync } from 'fflate'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportGlxOriginal, prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { locateJsxText, rememberJsxMap, type ViteJsxMaps } from '../../src/shared/html/modules/viteJsxText'
import { applyDirectEdit, mapJsxTextEdit } from '../../src/shared/html/v2/directEditFacade'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'glx-originals-'))
  const host = new DocumentHostService(join(root, 'host')), cold = new DocumentHostService(join(root, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const session = (documentId: string) => {
    const live = host.registry.get(documentId)
    const port = createGlxProjectSession(live, { actor: 'human' })
    const reopen = async () => {
      const saved = join(root, '路线.glx')
      await host.saveGlx(documentId, saved)
      await closeTestDocuments(host)
      const snapshot = await cold.open(saved)
      return { snapshot, live: cold.registry.get(snapshot.documentId), project: modelToProjectData(snapshot.model) }
    }
    return { live, port, reopen }
  }
  async function create(files: Record<string, Uint8Array>) {
    return session((await host.createGlx(createGlxModel({ title: '路线', entry: 'index.html', files }))).documentId)
  }
  async function fromDisk(files: Record<string, string | Uint8Array>) {
    const folder = join(root, '活动')
    for (const [path, body] of Object.entries(files)) {
      const name = join(folder, path)
      await mkdir(dirname(name), { recursive: true })
      await writeFile(name, body)
    }
    const doc = await importGlxOriginal(host, { path: join(folder, 'index.html') }, async path => path)
    await rm(folder, { recursive: true })
    const result = session(doc.documentId)
    const entry = result.port.snapshot().manifest.entry
    const member = (name: string) => entry.slice(0, entry.lastIndexOf('/') + 1) + name
    return { ...result, entry, member }
  }
  return { root, create, fromDisk }
}

async function offline(root: string, bytes: Uint8Array) {
  const file = join(root, '独立.html')
  await writeFile(file, bytes)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.context().setOffline(true)
  await page.goto(pathToFileURL(file).href)
  return { page, errors }
}

async function portable(text: string, files: Record<string, string>, readerProfile: 'uncompressed' | 'safe') {
  const siblingFiles = new Map(Object.entries(files).map(([path, data]) => [path, Buffer.from(data)]))
  const closure = await captureHtmlClosure({ html: text, siblingFiles, portableData: true })
  return preparePortableHtml({ filename: 'index.html', text, closure }, [], { readerProfile })
}

const image = (width: number) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="20"><rect width="100%" height="20"/></svg>'

it('moves the script and its reference atomically, preserving the selected picture and styles in the reopened source and offline reader', async () => {
  const { root, fromDisk } = await fixture()
  const source = '<!doctype html><html><head><link rel="stylesheet" href="theme/main.css"></head>' +
    '<body><img src="map.svg"><img src="map.svg"><button>投票</button>' +
    '<script type="module" src="lib/start.js"></script></body></html>'
  const run = 'import { step } from "./step.js"; const b=document.querySelector("button"); b.onclick=()=>b.textContent=String(step)'
  const style = 'button { display: block; color: rgb(4, 5, 6) }'
  const { entry, member, port, reopen } = await fromDisk({
    'index.html': source, 'map.svg': image(8), 'theme/main.css': style, 'lib/start.js': run, 'lib/step.js': 'export const step=2',
  })
  const data = port.snapshot()
  const before = port.revision
  expect(data.files[entry]).toBe(source)
  const adjusted = patchHtmlAuthoringRecords(source, {
    second: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1 }], baseline: 'map.svg' },
      overrides: { src: 'new.svg', style: { translate: '31px 0px' } } },
  })
  data.files[entry] = adjusted.replace('lib/start.js', 'lib/vote.js')
  data.files[member('new.svg')] = image(16)
  data.files[member('lib/vote.js')] = data.files[member('lib/start.js')]
  delete data.files[member('lib/start.js')]
  data.files[member('lib/step.js')] = 'export const step=7'
  expect(await port.commit(data, before)).toBe(before + 1)
  const { project, live, snapshot } = await reopen()
  expect(project.files).toEqual(data.files)
  expect(project.files[member('lib/start.js')]).toBeUndefined()
  expect(project.files[entry]).toContain('<img src="map.svg"><img src="new.svg"')
  expect(project.files[entry]).not.toMatch(/cw-resource:|cw-html-authoring/)
  for (const name of ['index.html', 'theme/main.css', 'lib/vote.js', 'lib/step.js', 'new.svg', 'map.svg']) {
    const output = join(root, name.replace('/', '-'))
    await exportGlxOriginal(live, snapshot, member(name), output)
    expect(await readFile(output, 'utf8')).toBe(data.files[member(name)])
  }
  const reader = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const { page, errors } = await offline(root, reader.bytes)
  const pictures = await page.locator('img').evaluateAll(nodes =>
    nodes.map(node => [(node as HTMLImageElement).naturalWidth, getComputedStyle(node).translate]))
  expect(pictures).toEqual([[8, 'none'], [16, '31px']])
  const button = page.getByRole('button')
  expect(await button.evaluate(node => getComputedStyle(node).color)).toBe('rgb(4, 5, 6)')
  await button.click()
  expect(await button.textContent()).toBe('7')
  expect(errors).toEqual([])
})

it('keeps detached JS editable and reuses the latest bytes when restoring the same script tag', async () => {
  const { root, fromDisk } = await fixture()
  const tag = '<script src="vote.js"></script>'
  const source = '<button>投票</button>' + tag
  const { entry, member, port, reopen } = await fromDisk({ 'index.html': source, 'vote.js': 'window.count=1' })
  const detached = port.snapshot()
  detached.files[entry] = source.replace(tag, '')
  await port.commit(detached, port.revision)
  const path = member('vote.js')
  expect(port.snapshot().files[path]).toBe('window.count=1')
  const script = 'document.querySelector("button").textContent="已恢复"'
  const edit = await executeGlxSourceTool(port, { name: 'file.patch',
    input: { source: 'project', path, oldText: 'window.count=1', newText: script } })
  expect(edit).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const restored = port.snapshot()
  restored.files[entry] = source
  await port.commit(restored, port.revision)
  const { project, live, snapshot } = await reopen()
  expect(project.files[path]).toBe(script)
  const reader = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const { page, errors } = await offline(root, reader.bytes)
  expect(await page.getByRole('button').textContent()).toBe('已恢复')
  expect(errors).toEqual([])
})

it('exports one shared video in the offline archive and the original clip independently after the source folder is gone', async () => {
  const { root, fromDisk } = await fixture()
  const original = await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const text = '<video src="clips/motion.webm" controls></video><video src="clips/motion.webm"></video>'
  const { member, reopen } = await fromDisk({ 'index.html': text, 'clips/motion.webm': original })
  const { project, live, snapshot } = await reopen()
  const path = member('clips/motion.webm')
  expect(project.manifest.media).toEqual([path])
  const output = join(root, '原件.webm')
  await exportGlxOriginal(live, snapshot, path, output)
  expect((await readFile(output)).equals(original)).toBe(true)
  const reader = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const chunks: Uint8Array[] = []
  for await (const chunk of reader.archive()) chunks.push(chunk)
  const archived = unzipSync(Buffer.concat(chunks))
  const names = Object.keys(archived).filter(name => name !== 'index.html')
  expect(names).toHaveLength(1)
  expect(original.equals(archived[names[0]])).toBe(true)
  expect(new TextDecoder().decode(archived['index.html']).split(names[0])).toHaveLength(3)
})

it('refuses stale multi-file drafts, obsolete exports and missing sources without changing the current hand edit', async () => {
  const { root, create } = await fixture()
  const html = '<button></button><script src="vote.js"></script>'
  const path = 'vote.js', initial = 'window.count=3'
  const { port, live, reopen } = await create({ 'index.html': Buffer.from(html), [path]: Buffer.from(initial) })
  const stale = live.read(), draft = port.snapshot()
  const run = (name: string, fields: object = {}) => executeGlxSourceTool(port, { name, input: { source: 'project', path, ...fields } })
  const read = await run('file.read')
  if (read.kind !== 'read') throw new Error(JSON.stringify(read))
  const { version } = read.data as { version: string }
  expect(await run('file.write', { mode: 'replace', content: initial, expectedVersion: version }))
    .toMatchObject({ kind: 'read', data: { status: 'unchanged', revision: stale.revision } })
  expect(await run('file.patch', { path: 'missing.js', oldText: '3', newText: '6' })).toMatchObject({ code: 'not-found' })
  expect(port.revision).toBe(stale.revision)
  const current = port.snapshot()
  current.files[path] = 'window.count=9'
  await port.commit(current, port.revision)
  draft.files['index.html'] = html.replace('vote.js', 'other.js')
  draft.files['other.js'] = initial
  delete draft.files[path]
  await expect(port.commit(draft, stale.revision)).rejects.toThrow(/工程已改变/)
  expect(await run('file.write', { mode: 'replace', content: initial, expectedVersion: version }))
    .toMatchObject({ kind: 'error', code: 'version-conflict' })
  const output = join(root, '过期.js')
  await expect(exportGlxOriginal(live, stale, path, output)).rejects.toThrow(/工程已变化/)
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await reopen()).project.files).toEqual(current.files)
})

it('keeps only UTF-8 source members editable and preserves neighboring binary originals during a text edit', async () => {
  const { root, create } = await fixture()
  const binary = {
    'invalid.js': Buffer.from([0x61, 0xc3, 0x28]), 'contains-null.css': Buffer.from('a\0b'),
    'opaque.png': Buffer.from('abc'), 'book.xlsx': Buffer.from('abc'),
  }
  const source = '\uFEFFexport const 标题="今日"\r\n'
  const { port, reopen } = await create({ 'index.html': Buffer.from('<p>今日</p>'), 'src/标题.js': Buffer.from(source), ...binary })
  const revision = port.revision
  for (const path of Object.keys(binary)) {
    expect(port.snapshot().files[path]).toBeInstanceOf(Uint8Array)
    expect(await executeGlxSourceTool(port, { name: 'file.patch', input: { source: 'project', path, oldText: 'a', newText: 'b' } }))
      .toMatchObject({ kind: 'error', code: 'binary-source' })
  }
  expect(port.revision).toBe(revision)
  expect(await executeGlxSourceTool(port, { name: 'file.patch', input: {
    source: 'project', path: 'src/标题.js', oldText: '今日', newText: '本周',
  } })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const { live, snapshot, project } = await reopen()
  expect(project.files['src/标题.js']).toBe(source.replace('今日', '本周'))
  for (const [path, bytes] of Object.entries(binary)) {
    const name = join(root, path)
    await exportGlxOriginal(live, snapshot, path, name)
    expect((await readFile(name)).equals(bytes)).toBe(true)
  }
})

it('edits the actual JSX import declaration and invalidates old positions when the source has changed', async () => {
  const { root } = await fixture()
  async function locate(field: string, limits: string, value: string) {
    const maps: ViteJsxMaps = new Map()
    const url = 'courseware-preview://local/'
    const guide = 'import { ' + field + ' as row } from "./limits.ts"; export const view = <p>每户 {row.cap} 人</p>'
    let code = ''
    for (const [name, source] of [['limits.ts', limits], ['Guide.tsx', guide]]) {
      await writeFile(join(root, name), source)
      const compiled = await transform(source, { loader: 'tsx', sourcefile: name, sourcemap: 'inline', jsxFactory: 'render' })
      rememberJsxMap(maps, url + name, url + name, '/', Buffer.from(compiled.code))
      if (name === 'Guide.tsx') code = compiled.code
    }
    const lines = code.split('\n')
    const line = lines.findIndex(text => text.includes('render("p"'))
    expect(line).toBeGreaterThanOrEqual(0)
    const call = { url: url + 'Guide.tsx', line: line + 1, column: lines[line].indexOf('render("p"') + 1, child: 1, count: 3 }
    return locateJsxText(root, maps, { call, tag: 'p', value })
  }
  const source = 'export const west = { cap: "2" }; export const east = { cap: "2" }'
  const hit = await locate('east', source, '2')
  expect(hit).toMatchObject({ name: 'limits.ts', from: source.lastIndexOf('"2"') })
  const revised = source.replace(/"2" }$/, '"4" }')
  expect(mapJsxTextEdit(revised, hit)).toMatchObject({ status: 'rejected' })
  expect(await locate('east', revised, '4')).toMatchObject({ from: revised.lastIndexOf('"4"') })
  expect(await locate('east', revised, '2')).toBeNull()
  expect(await locate('west', source, '2')).toMatchObject({ from: source.indexOf('"2"') })
})

it('clears only the selected heading and moves only the selected duplicate while retaining the mixed caption', async () => {
  const { root, create } = await fixture()
  const source = '<html><head><style>span{color:navy}</style></head><body><p>左</p><p>相同</p><p>相同</p>' +
    '<p>每户 <span>两位</span> 家长</p><script src="vote.js"></script></body></html>'
  const body = { tag: 'body', index: 1 }
  const adjusted = patchHtmlAuthoringRecords(source, {
    left: { kind: 'text', binding: { kind: 'dom', path: [body, { tag: 'p', index: 0 }], baseline: '左' }, overrides: { text: '' } },
    second: { kind: 'text', binding: { kind: 'dom', path: [body, { tag: 'p', index: 2 }], baseline: '相同' },
      overrides: { geometry: { translateX: 42 } } },
    caption: { kind: 'text', binding: { kind: 'dom', path: [body, { tag: 'p', index: 3 }, { tag: 'span', index: 0 }], baseline: '两位' },
      overrides: { text: '三位', style: { color: 'red' } } },
  })
  const { port, reopen } = await create({ 'index.html': Buffer.from(adjusted), 'vote.js': Buffer.from('window.total=2') })
  const next = port.snapshot()
  next.files['vote.js'] = 'window.total=3'
  await port.commit(next, port.revision)
  const { live, snapshot, project } = await reopen()
  expect(project.files['index.html']).toBe(adjusted)
  expect(adjusted).toContain('<style>span{color:navy}</style>')
  expect(adjusted).not.toContain('cw-html-authoring')
  const { page, errors } = await offline(root, (await prepareGlxReader(live, snapshot, { profile: 'safe' })).bytes)
  expect(await page.locator('p').allTextContents()).toEqual(['', '相同', '相同', '每户 三位 家长'])
  expect(await page.locator('p').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).translate)))
    .toEqual(['none', 'none', '42px', 'none'])
  expect(await page.locator('span').evaluate(node => getComputedStyle(node).color)).toBe('rgb(255, 0, 0)')
  expect(await page.evaluate(() => Reflect.get(window, 'total'))).toBe(3)
  expect(errors).toEqual([])
})

it.each([['visual', ''], ['interactive', ' onclick="this.dataset.on=1"']])(
  'exports SVG and %s canvas poses as editable CSS without inventing a source URL or injecting a runtime', async (_, handler) => {
    const { root, create } = await fixture()
    const original = '<svg id="seat"><text>窗边读席</text></svg><canvas id="lamp" aria-label="灯下单座"' + handler + '>灯</canvas>'
    const source = patchHtmlAuthoringRecords(original, {
      window: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'svg', attributes: { id: 'seat' }, index: 0 }], baseline: '' },
        overrides: { geometry: { translateX: 20 } } },
      light: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'canvas', attributes: { id: 'lamp' }, index: 1 }], baseline: '' },
        overrides: { geometry: { translateX: -16 } } },
    })
    const { reopen } = await create({ 'index.html': Buffer.from(source) })
    const { snapshot, live } = await reopen()
    const path = join(root, '取出.html')
    await exportGlxOriginal(live, snapshot, 'index.html', path)
    const html = await readFile(path, 'utf8')
    expect(html).toContain('translate: 20px 0px')
    expect(html).toContain('translate: -16px 0px')
    expect(html).toContain('<text>窗边读席</text>')
    expect(html).toContain('>灯</canvas>')
    if (handler) expect(html).toContain(handler)
    expect(html).not.toMatch(/src=|<script|cw-html-authoring/)
  })

it.each(['uncompressed', 'safe'] as const)('delivers changed nested modules and the right document and module-relative data offline (%s)', async profile => {
  const { root, create } = await fixture()
  const html = '<!doctype html><meta charset="utf-8"><style>output{color:black}</style>' +
    '<link rel="stylesheet" href="theme/a.css"><link rel="stylesheet" href="theme/b.css">' +
    '<output>等待</output><script src="counter.js"></script><script src="counter.js"></script>' +
    '<script type="module" src="js/start.js"></script>'
  const body = 'import {read} from "./data/read.js"; read().then(result => document.querySelector("output").textContent=result+" / "+window.count)'
  const read = 'export async function read(){const a=await fetch("./workbook.json").then(r=>r.json());' +
    'const b=await fetch(new URL("./workbook.json", import.meta.url)).then(r=>r.json()); return a.title+" + "+b.title}'
  const files = {
    'index.html': html, 'counter.js': 'window.count=(window.count||0)+1',
    'theme/a.css': 'output{color:green;font-weight:600}', 'theme/b.css': 'output{color:red}',
    'js/start.js': body, 'js/data/read.js': read, 'workbook.json': '{"title":"场次"}', 'js/data/workbook.json': '{"title":"票数"}',
  }
  const { port, reopen } = await create(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])))
  const edit = port.snapshot()
  edit.files['js/data/read.js'] = read.replace(' + ', ' & ')
  edit.files['theme/b.css'] = 'output{color:blue}'
  edit.files['workbook.json'] = '{"title":"本周"}'
  await port.commit(edit, port.revision)
  const { project } = await reopen()
  expect(project.files).toEqual(edit.files)
  const { 'index.html': entry, ...siblings } = project.files as Record<string, string>
  const bytes = await portable(entry, siblings, profile)
  const { page, errors } = await offline(root, bytes)
  const output = page.locator('output')
  await output.filter({ hasText: '本周 & 票数 / 2' }).waitFor()
  expect(await output.evaluate(node => [getComputedStyle(node).color, getComputedStyle(node).fontWeight]))
    .toEqual(['rgb(0, 0, 255)', '600'])
  expect(errors).toEqual([])
  expect(new TextDecoder().decode(bytes)).not.toContain('cw-resource:')
  expect(siblings['js/data/read.js']).toContain('new URL("./workbook.json", import.meta.url)')
  expect(siblings['counter.js']).toBe(files['counter.js'])
})

it('keeps a script-created picture and edits the adjacent literal in its original template', async () => {
  const { root } = await fixture()
  const html = '<main id="route"></main><script>document.getElementById("route").innerHTML=' +
    '`<b>原路线</b><img src="marks/site.svg">`</script>'
  const target = { kind: 'text' as const, hit: { tag: 'b', rawText: '原路线' } }
  const edit = applyDirectEdit(html, target, '春季 & 夏季')
  if (edit.status !== 'applied') throw new Error(edit.reason)
  expect(edit.undo(edit.source)).toBe(html)
  expect(applyDirectEdit(edit.source, target, '过时稿')).toMatchObject({ status: 'rejected', source: edit.source })
  const bytes = await portable(edit.source, { 'marks/site.svg': image(24) }, 'uncompressed')
  const { page, errors } = await offline(root, bytes)
  expect(await page.locator('main b').textContent()).toBe('春季 & 夏季')
  expect(await page.locator('main img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(24)
  expect(errors).toEqual([])
})

it.each([
  ['image', '<img src="missing.svg">'],
  ['stylesheet', '<link rel="stylesheet" href="missing.css">'],
  ['module', '<script type="module" src="missing.js"></script>'],
  ['data', '<script>fetch("missing.json")</script>'],
])('does not publish an incomplete offline reader with missing %s', async (_, html) => {
  await expect(portable(html, {}, 'uncompressed')).rejects.toThrow(/未能导出离线网页|missing/)
})

it.each([
  ['duplicate', '<b>原路线</b><b>原路线</b>'],
  ['computed', '<b id="route">原路线</b><script>document.getElementById("route").textContent=compute()</script>'],
  ['repeated template', '<main id="list"></main><script>document.getElementById("list").innerHTML=rows.map(x=>"<b>原路线</b>").join("")</script>'],
])('leaves the source intact when a %s caption cannot identify a single writable original', (_, html) => {
  const edit = applyDirectEdit(html, { kind: 'text', hit: { tag: 'b', rawText: '原路线' } }, '覆盖')
  expect(edit).toMatchObject({ status: 'rejected', level: 'L3', source: html })
})
