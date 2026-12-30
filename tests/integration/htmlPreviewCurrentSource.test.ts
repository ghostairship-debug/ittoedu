// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { htmlInspectionSources } from '../../src/main/workbench/observation/htmlInspectionSource'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'
import { inlineHtmlFrameSource } from '../../src/shared/html/htmlFrameAuthoring'
import { escapeHtmlAttribute } from '../../src/shared/html/htmlSourceEscaping'

async function fixture(withAgent = false) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'html-current-source-'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  const owner = { processId: 4, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    agentBundlePath: withAgent ? path.join(root, 'agent.js') : undefined,
    readDocument: id => host.registry.get(id).drain(),
    readDocumentIdentity: id => host.registry.get(id).drainIdentity(),
    readOpenedSource: filename => host.readOpenedSource(filename),
    readCapturedHtmlPreviewSources: (id, html, directory) => host.readCapturedHtmlPreviewSources(id, html, directory),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 7 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(async () => { preview.dispose(); await fs.rm(root, { recursive: true, force: true }) })
  const file = (name: string) => path.join(root, name)
  async function edit(name: string, change: (source: string) => string) {
    const { documentId, epoch, revision, model } = await host.open(file(name))
    if (model.kind !== 'text') throw new Error('Expected text')
    const source = change(model.source)
    expect((await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: name + revision, mutation: { type: 'command', command: { type: 'markdown.replace', source } } })).status).toBe('applied')
    return source
  }
  async function open() {
    const { documentId, epoch, revision, binding } = await host.open(file('index.html'))
    if (binding.kind !== 'file') throw new Error('Expected file')
    const lease = await preview.open({ type: 'html-preview.open', documentId, epoch, tabId: 'tab', expectedBindingVersion: binding.bindingVersion })
    const get = (name = '') => preview.handleProtocolRequest(new Request(new URL(name, lease.url)))
    const capture = () => host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
    return { get, capture, lease }
  }
  return { file, open, edit, host, policy, preview }
}

it('maps hit evidence to the served draft, preserves raw event spans and drops stale or ambiguous links', async () => {
  const { file, edit, open, preview } = await fixture()
  const original = '<button>磁盘</button>'
  await fs.writeFile(file('index.html'), original)
  const callback = '() => {\r\n  advance(2)\r\n}'
  const attr = 'ready &amp;&amp; show(&quot;二&quot;)'
  const source = await edit('index.html', () => [
    '<!-- 🐿️ -->', '<button id="card" onclick="' + attr + '">未保存</button>',
    '<script>', 'card.addEventListener("click", ' + callback + ')',
    'const a = () => repeat(), b = () => repeat()',
    'output.textContent = "结果"', '</script>',
  ].join('\r\n'))
  const { get, lease } = await open()
  expect((await get()).status).toBe(200)
  const current = () => preview.automationContext(lease.leaseId, lease.loadId, lease.revision)
  const context = await current()
  const step = (name: string, index: number, id = '') => ({ name, index, id, peers: 1, classes: '' })
  const probe = { path: [step('html', 0), step('body', 1), step('button', 0, 'card')],
    styles: [], rect: { x: 0, y: 0, width: 30, height: 20 }, directText: '未保存', dynamic: false }
  const generated = { ...probe, dynamic: true, directText: '结果', rawText: '结果',
    observedText: { writer: 0, field: 0, record: 0 } }
  const [hit, result] = htmlInspectionSources(context, [{ probe, handlers: [
    { type: 'click', code: callback.replaceAll('\r\n', '\n') }, { type: 'dblclick', code: '() => repeat()' },
  ] }, { probe: generated }])
  expect(hit).toMatchObject({ revision: lease.revision, dirty: true, element: { line: 2, text: expect.stringContaining('未保存') },
    linked: [{ line: 4, text: callback }, { line: 2, text: attr }] })
  for (const { from, to, text } of hit!.linked!) expect(source.slice(from, to)).toBe(text)
  expect(result?.element).toBeUndefined()
  expect(result?.linked?.map(item => item.text)).toEqual(['"结果"', 'output.textContent = "结果"'])
  expect(await fs.readFile(file('index.html'), 'utf8')).toBe(original)
  await edit('index.html', value => value.replace('advance(2)', 'advance(3)'))
  await expect(current()).rejects.toThrow('源码版本已变化')
  expect(htmlInspectionSources(context, [{ probe }])).toEqual([undefined])
})

it('invalidates only automation of a loaded local dependency after a successful file patch', async () => {
  const { file, open, host, preview } = await fixture()
  const stop = host.fileCoordinator.subscribeSourceWrites(filename => preview.sourceChanged(filename))
  onTestFinished(stop)
  await fs.writeFile(file('index.html'), '<script src="main.js?v=1"></script>')
  for (const name of ['main.js', 'other.js']) await fs.writeFile(file(name), 'let amount = 1')
  const { get, lease } = await open()
  const current = () => preview.automationContext(lease.leaseId, lease.loadId, lease.revision)
  const context = await current()
  expect(await (await get('main.js?v=1')).text()).toContain('amount = 1')
  const patch = (name: string) => host.agentFiles.execute({ runId: 'task', permission: 'workspace',
    workspaceRoot: path.dirname(file(name)), conversationHome: { kind: 'file', path: 'index.html' } },
    'file.patch', { path: file(name), oldText: 'amount = 1', newText: 'amount = 7' }, 'patch-' + name)
  await patch('other.js')
  expect(context.resourcesChanged?.()).toBe(false)
  await patch('main.js')
  expect(context.resourcesChanged?.()).toBe(true)
  expect((await current()).lease.loadId).toBe(lease.loadId)
  const fresh = await open()
  expect(await (await fresh.get('main.js?v=1')).text()).toContain('amount = 7')
})

it('refreshes a real multi-file document and exports the same unsaved CSS and iframe script without saving either', async () => {
  const { file, open, edit, host } = await fixture()
  const original = path.resolve('docs/creative-production/works/coffee-journey/design/v05')
  await fs.mkdir(file('assets'))
  const assets = (await fs.readdir(path.join(original, 'assets'))).filter(name => /\.(webp|jpg|svg)$/.test(name))
  const sources = ['index.html', 'u03.html', 'u05.html', 'u06.html', 'article.js', 'content.js', 'lab.js', 'water.js', 'water.config.js',
    'common.css', 'article.css', 'complete.css', 'labs.css', 'water.css', ...assets.map(name => 'assets/' + name)]
  await Promise.all(sources.map(name => fs.copyFile(path.join(original, name), file(name))))
  const { get, capture } = await open()
  expect(await (await get()).text()).toContain('id="journey-title"')
  const css = await edit('complete.css', source => source + '\n.first-copy h1 em{color:#2458bc}')
  const js = await edit('content.js', source => source.replace('脱去果肉，也去掉黏液。', '水洗的新标题'))
  expect((await get()).status).toBe(200)
  expect(await (await get('complete.css')).text()).toContain('color:#2458bc')
  expect(await (await get('content.js?v=1')).text()).toContain('水洗的新标题')
  expect(await (await get('u03.html')).text()).toContain('data-method="washed"')
  expect((await get('assets/cup.webp')).headers.get('content-type')).toBe('image/webp')
  const current = await capture()
  const offline = new TextDecoder().decode(await preparePortableHtml(current))
  expect(offline).toContain('color:#2458bc')
  expect(offline).toContain('水洗的新标题')
  for (const [name, text] of [['complete.css', css], ['content.js', js]]) {
    expect(await fs.readFile(file(name), 'utf8')).not.toBe(text)
    expect((await host.readOpenedSource(file(name)))?.dirty).toBe(true)
  }
})

it('uses the current nested stylesheet and module on initial load and drops drafts when the reference is removed', async () => {
  const { file, open, edit, policy, host } = await fixture()
  await fs.mkdir(file('parts'))
  await Promise.all([
    fs.writeFile(file('index.html'), '<link rel="stylesheet" href="parts/main.css"><script type="module" src="parts/main.js"></script>'),
    fs.writeFile(file('parts/main.css'), '@import "./theme.css";'),
    fs.writeFile(file('parts/theme.css'), 'body{color:red}'),
    fs.writeFile(file('parts/main.js'), 'import { run } from "./action.mjs"; run()'),
    fs.writeFile(file('parts/action.mjs'), 'export const run=()=>1'),
    fs.writeFile(file('unused.js'), 'const unused=1'),
  ])
  const remote = 'https://images.example/theme.png'
  const theme = await edit('parts/theme.css', () => `body{background-image:url(${remote})}`)
  const action = await edit('parts/action.mjs', () => 'export const run=()=>2')
  await edit('unused.js', () => 'const unused=2')
  const { get, lease } = await open()
  expect(lease.localScripts?.map(item => item.name).sort()).toEqual(['parts/action.mjs', 'parts/main.js'])
  expect(policy.allowsRequest(remote)).toBe(true)
  expect(await (await get('parts/theme.css')).text()).toBe(theme)
  expect(await (await get('parts/action.mjs')).text()).toBe(action)
  expect(await (await get('unused.js')).text()).toBe('const unused=1')
  const script = await host.open(file('parts/action.mjs'))
  const saved = await host.internalAPI.save(script.documentId)
  if (saved.binding.kind !== 'file') throw new Error('Expected file')
  expect(lease.localScripts).toContainEqual({ name: 'parts/action.mjs', path: saved.binding.path, version: saved.binding.version })
  await edit('parts/main.css', () => 'body{color:green}')
  expect((await get()).status).toBe(200)
  expect(policy.allowsRequest(remote)).toBe(false)
  expect(await (await get('parts/theme.css')).text()).toBe('body{color:red}')
})

it('tracks only referenced local data and reads its current open revision on refresh', async () => {
  const { file, open, edit, host } = await fixture()
  await fs.mkdir(file('data'))
  await fs.writeFile(file('index.html'), '<script>fetch("./data/times.csv")</script>')
  const original = 'stop,departure\nPark,09:30'
  await fs.writeFile(file('data/times.csv'), original)
  await fs.writeFile(file('times.csv'), original)
  const before = await open()
  const path = await fs.realpath(file('data/times.csv'))
  expect(before.lease.localData).toEqual([{ name: 'data/times.csv', path }])
  const source = await edit('data/times.csv', text => text.replace('09:30', '12:15'))
  const { documentId, epoch, revision } = await host.open(path)
  const after = await open()
  expect(after.lease.localData).toEqual([{ name: 'data/times.csv', path, opened: { documentId, epoch, revision, dirty: true } }])
  expect(after.lease.localScripts).toBeUndefined()
  expect(await (await after.get('data/times.csv')).text()).toBe(source)
  expect(await fs.readFile(path, 'utf8')).toBe(original)
})

it('refreshes CSV module bindings after an unsaved script switches tables and exports the same draft offline', async () => {
  const { file, open, edit } = await fixture()
  await fs.writeFile(file('index.html'), '<body><script type="module" src="./main.js"></script>')
  const script = 'import rows from "./old.csv";document.body.textContent=rows[0].name'
  await fs.writeFile(file('main.js'), script)
  await fs.writeFile(file('old.csv'), 'name\n旧表')
  await fs.writeFile(file('new.csv'), 'name\n磁盘')
  const { get, lease, capture } = await open()
  const bindings = async () => JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(await (await get()).text())![1]).imports
  expect(Object.keys(await bindings())).toEqual([new URL('old.csv', lease.url).href, new URL('/old.csv', lease.url).href])
  await edit('main.js', source => source.replace('old.csv', 'new.csv'))
  await edit('new.csv', source => source.replace('磁盘', '新稿'))
  const imports = await bindings()
  const url = new URL('new.csv', lease.url).href
  const site = new URL('/new.csv', lease.url).href
  expect(Object.keys(imports)).toEqual([url, site])
  expect(imports[site]).toBe(imports[url])
  expect(await (await get(imports[url])).text()).toContain('新稿')
  expect(await (await get('new.csv')).text()).toBe('name\n新稿')
  await fs.mkdir(file('reader'))
  const standalone = file('reader/index.html')
  await fs.writeFile(standalone, await preparePortableHtml(await capture()))
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(standalone).href)
    await page.getByText('新稿', { exact: true }).waitFor({ timeout: 3000 })
  } finally { await browser.close() }
  expect(await fs.readFile(file('main.js'), 'utf8')).toBe(script)
  expect(await fs.readFile(file('new.csv'), 'utf8')).toBe('name\n磁盘')
})

it('keeps fetch raw when two modules import the same edited table in preview', async () => {
  const { file, open, edit } = await fixture()
  await fs.mkdir(file('scripts'))
  await fs.mkdir(file('data'))
  await fs.writeFile(file('index.html'), '<script type="module" src="./scripts/entry.js"></script>')
  await fs.writeFile(file('scripts/entry.js'), `import rows from '../data/rows.csv';import './more.js';fetch('./data/rows.csv')`)
  await fs.writeFile(file('scripts/more.js'), `import rows from '../data/rows.csv'`)
  await fs.writeFile(file('data/rows.csv'), 'code,name\n01,原值')
  const csv = await edit('data/rows.csv', source => source.replace('01,原值', '02,改稿'))
  const { lease, get } = await open()
  const entry = await (await get()).text()
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(entry)![1])
  const url = new URL('data/rows.csv', lease.url).href
  const site = new URL('/data/rows.csv', lease.url).href
  expect(Object.keys(map.imports)).toEqual([url, site])
  expect(map.imports[site]).toBe(map.imports[url])
  const module = await get(map.imports[url])
  expect(module.headers.get('content-type')).toMatch(/^text\/javascript/)
  expect(await module.text()).toContain('改稿')
  const raw = await get('data/rows.csv')
  expect(raw.headers.get('content-type')).toMatch(/^text\/csv/)
  expect(await raw.text()).toBe(csv)
})

it('maps CSV module URLs in both the entry and the local frame that runs the import', async () => {
  const { file, open, edit } = await fixture()
  await fs.mkdir(file('parts'))
  const frame = '<script type="module">import rows from "./data.csv";document.body.textContent=rows[0].title</script>'
  await fs.writeFile(file('index.html'), '<iframe src="parts/chapter.html"></iframe><script type="module">import rows from "/parts/data.csv"</script>')
  await fs.writeFile(file('parts/chapter.html'), frame)
  await fs.writeFile(file('parts/data.csv'), 'title\n磁盘')
  const draft = await edit('parts/data.csv', () => 'title\n当前稿')
  const { get, lease } = await open()
  const mapped = async (page: string, specifier: string) => {
    const source = await (await get(page)).text()
    const { imports } = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(source)![1])
    const url = new URL(specifier, new URL(page, lease.url)).href
    const module = await get(imports[url])
    expect(module.headers.get('content-type')).toMatch(/^text\/javascript/)
    expect(await module.text()).toContain('当前稿')
    expect(await (await get(url)).text()).toBe(draft)
  }
  await mapped('', '/parts/data.csv')
  await mapped('parts/chapter.html', './data.csv')
  expect(await fs.readFile(file('parts/chapter.html'), 'utf8')).toBe(frame)
})

it.each([false, true])('keeps live CSV imports inside a locally edited srcdoc (agent %s)', async withAgent => {
  const { file, open, edit } = await fixture(withAgent)
  await fs.mkdir(file('parts'))
  const frame = '<h1>chapter</h1><script type="module">import rows from "./data.csv";document.title=rows[0].title</script>'
  const entry = '<iframe src="parts/chapter.html"></iframe>'
  await fs.writeFile(file('index.html'), entry)
  await fs.writeFile(file('parts/chapter.html'), frame)
  await fs.writeFile(file('parts/data.csv'), 'title\ndisk')
  const parent = new URL('https://preview.invalid/index.html')
  const local = inlineHtmlFrameSource(frame.replace('chapter', 'edited'), new URL('parts/chapter.html', parent), parent)
  const source = await edit('index.html', html => html.replace('></iframe>', ` srcdoc="${escapeHtmlAttribute(local, '"')}"></iframe>`))
  await edit('parts/data.csv', () => 'title\nlatest')
  const { get, lease, capture } = await open()
  const body = await (await get()).text()
  const child = scanHtmlSource(body).tokens.find(t => t.kind === 'start-tag' && t.name === 'iframe')!
    .attributes!.find(a => a.name === 'srcdoc')!.decodedValue!
  expect(child).toContain('<h1>edited</h1>')
  const map = /<script type="importmap">(.*?)<\/script>/.exec(child)!
  expect(map.index).toBeLessThan(child.indexOf('import rows'))
  const url = new URL('parts/data.csv', lease.url).href
  const module = await get(JSON.parse(map[1]).imports[url])
  expect(module.headers.get('content-type')).toMatch(/^text\/javascript/)
  expect(await module.text()).toContain('latest')
  expect(await (await get(url)).text()).toBe('title\nlatest')
  const captured = await capture()
  expect(captured.text).toBe(source)
  const standalone = new TextDecoder().decode(await preparePortableHtml(captured))
  expect(standalone).toContain('latest')
  expect(standalone).not.toContain(lease.url)
  expect(await fs.readFile(file('index.html'), 'utf8')).toBe(entry)
  expect(await fs.readFile(file('parts/chapter.html'), 'utf8')).toBe(frame)
})
