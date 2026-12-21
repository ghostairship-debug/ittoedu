// @vitest-environment node
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { strFromU8, unzipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import { compileDelivery, safeTransformOptions } from '../../../src/core/delivery'
import { applyGuolingLinkage } from '../../../src/core/v2/guolingLinkage'
import { buildToc, parseProject, serializeProjectDocuments, type ProjectData } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { projectEmbeddedOffice } from '../../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../../src/main/workbench/office/embeddedWorkbookProjection'
import { OfficePackage } from '../../../src/main/workbench/office/officePackage'
import { inspectXlsx, projectXlsxCalculation } from '../../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../../src/main/workbench/office/xlsxHeadlessCalculation'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../../src/main/workbench/workspaceEmbeddedReferences'

const workbook = {
  project: (bytes: Uint8Array) => projectXlsxCalculation(new OfficePackage(bytes)),
  calculate: calculateXlsxHeadless,
}
const book = 'originals/票房数据.xlsx', doc = 'originals/晚场简报.docx', ppt = 'originals/票房快报.pptx'
const dashboard = 'seats.html', glx = '星河剧场 · 票房联动.glx'

afterEach(({ task }) => {
  if (task.result?.errors?.some(error => error.message?.includes('spawn EPERM')))
    console.error('沙箱阻止了 esbuild 子进程，本次交付编译验证失败。请在宿主环境重跑 1e。')
})

function exampleDirectory() {
  const relative = 'docs/creative-production/works/light-boundary/production/票房联动'
  if (existsSync(join(relative, glx))) return relative
  // The production samples are untracked in linked Git worktrees.
  if (statSync('.git').isFile()) {
    const gitdir = readFileSync('.git', 'utf8').trim().replace(/^gitdir:\s*/, '')
    return resolve(gitdir, '../../..', relative)
  }
  return relative
}

type Field = { assetId: string; sheet: string; cell: string }
type LegacySample = {
  id: string; title: string; rootIds: string[]
  assets: Record<string, { filename: string; officeCells?: Record<string, Field> }>
  instances: Record<string, {
    childIds: string[]; data: { html: string }; container: { designSize: { width: number; height: number } }
    frame: { transform: number[]; width: number; height: number }
    authoring: { workbook?: { assetId: string }; officeView?: { assetId: string }; workbookProgram?: { read: string[] } }
  }>
}

async function ticketProject(dir: string) {
  const source = exampleDirectory()
  for (const name of [glx, '票房数据.xlsx', '晚场简报.docx', '票房快报.pptx'])
    copyFileSync(join(source, name), join(dir, name))
  const zip = unzipSync(readFileSync(join(dir, glx)), { filter: part => part.name === 'project.json' })
  const sample: LegacySample = JSON.parse(strFromU8(zip['project.json']))
  const root = sample.instances[sample.rootIds[0]]
  const pages = [{ id: 'tickets', title: sample.title, path: 'index.html', ...root.container.designSize }]
  const blocks = root.childIds.map((id, z) => {
    const { frame, authoring } = sample.instances[id]
    const asset = authoring.workbook ?? authoring.officeView
    const path = asset ? 'originals/' + sample.assets[asset.assetId].filename : dashboard
    return { id, path, pageId: pages[0].id, shared: true,
      frame: { x: frame.transform[4], y: frame.transform[5], w: frame.width, h: frame.height, z } }
  })
  expect(blocks.map(b => b.path)).toEqual([book, doc, ppt, dashboard])
  const program = sample.instances[blocks[3].id]
  const links: ProjectData['bindings']['links'] = []
  const files: ProjectData['files'] = {
    'index.html': '<!doctype html><title>晚场</title>',
    [dashboard]: program.data.html.replace('</body>', '<output id="revenue">10800</output></body>'),
    [book]: readFileSync(join(dir, '票房数据.xlsx')),
  }
  // Retain the actual displayed values when moving the live fields into the project.
  // The supplied Word and PPT describe 136 tickets while the XLSX starts at 135.
  for (const asset of Object.values(sample.assets)) {
    if (!asset.officeCells) continue
    const path = 'originals/' + asset.filename
    const input = { id: path, bytes: readFileSync(join(dir, asset.filename)), format: path === doc ? 'docx' as const : 'pptx' as const }
    const fields = (await projectEmbeddedOffice(input)).fieldInfo!.fields
    const values = Object.fromEntries(fields.map(f => [f.id, f.value]))
    files[path] = (await projectEmbeddedOffice({ ...input, fieldEdit: { type: 'convertMany', values } })).bytes
    for (const [field, ref] of Object.entries(asset.officeCells)) {
      expect(sample.assets[ref.assetId].filename).toBe('票房数据.xlsx')
      links.push({ id: field, from: { path: book, field: ref.cell, sheet: ref.sheet }, to: { path, field } })
    }
  }
  links.push({ id: 'income', from: { path: book, sheet: '晚场', field: 'C4' }, to: { path: dashboard, field: 'revenue' } })
  return parseProject({
    manifest: { schemaVersion: 2, projectId: sample.id, title: sample.title, entry: 'index.html', exportPolicy: 'safe' },
    deck: { pages, toc: buildToc(pages) }, canvas: { blocks, cameras: [], states: [] },
    bindings: { links, publicCells: [{ path: book, sheet: '晚场', cells: program.authoring.workbookProgram!.read }] }, files,
  })
}

function tickets(bytes: Uint8Array) {
  const cells = inspectXlsx(new OfficePackage(bytes)).sheets[0].cells
  return Object.fromEntries(cells.map(c => [c.cell, c.value]))
}

async function officeText(path: string, bytes: Uint8Array) {
  const snapshot = await projectEmbeddedOffice({ id: path, bytes, format: path === doc ? 'docx' : 'pptx' })
  return snapshot.fieldInfo!.paragraphs.map(p => p.text).join('\n')
}

const renderOffice = async (path: string, bytes: Uint8Array) => {
  const text = await officeText(path, bytes)
  return '<pre>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>'
}

it('基准 1 · 修改临时票房工作簿的一格，Word、PPT 和 HTML 同步更新并共同撤销', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guoling-tickets-'))
  try {
    const data = await ticketProject(dir)
    expect(Object.keys(serializeProjectDocuments(data)).sort()).toEqual([
      '.guoling/bindings.json', '.guoling/canvas.json', '.guoling/deck.json', '.guoling/manifest.json',
    ])
    const session = new ProjectEditSession(data)
    const blockId = data.canvas.blocks[0].id, copyPath = 'originals/副本.xlsx'
    expect(() => session.edit({ operationId: 'wrong-format', expectedRevision: 0, operations: [
      { op: 'block.duplicate', blockId, newBlockId: 'raw', copyPath: 'preview.png' },
    ] })).toThrow('copy-format-mismatch')
    session.edit({ operationId: 'copies', expectedRevision: 0, operations: [
      { op: 'block.duplicate', blockId, newBlockId: 'shared' },
      { op: 'block.move', blockId: 'shared', x: 8, y: 12 },
      { op: 'block.duplicate', blockId, newBlockId: 'copy', copyPath },
    ] })
    const calls: string[] = []
    await applyGuolingLinkage(session, {
      path: book, expectedRevision: session.revision,
      content: { format: 'xlsx', edits: [{ sheet: '晚场', cell: 'A2', value: 160 }] },
    }, {
      workbook: projectEmbeddedWorkbook,
      office: request => {
        if (request.fieldEdit?.type === 'refresh') calls.push(request.format)
        return projectEmbeddedOffice(request)
      },
    })
    expect(calls).toEqual(['docx', 'pptx'])
    const { files, canvas } = session.snapshot()
    const shared = canvas.blocks.find(b => b.id === 'shared')!
    expect(shared).toMatchObject({ shared: true, path: book, frame: { x: 8, y: 12 } })
    expect(canvas.blocks[0].frame).toEqual(data.canvas.blocks[0].frame)
    expect(canvas.blocks.find(b => b.id === 'copy')).toMatchObject({ shared: false, path: copyPath })
    expect(tickets(files[copyPath] as Uint8Array)).toMatchObject({ A2: 135, C4: 10800 })
    // Flush and reopen the three OOXML results in the private directory only.
    for (const path of [book, doc, ppt]) {
      const target = join(dir, path.slice('originals/'.length))
      writeFileSync(target, files[path])
      const updated = readFileSync(target)
      if (path === book) expect(tickets(updated)).toMatchObject({ A2: 160, C4: 12800 })
      else expect(await officeText(path, updated)).toContain('12800')
    }
    expect(files[dashboard]).toContain('<output id="revenue">12800</output>')
    expect(session.undoDepth).toBe(2)
    expect(session.undo()).toBe(true)
    const restored = session.snapshot()
    expect(tickets(restored.files[book] as Uint8Array)).toMatchObject({ A2: 135, C4: 10800 })
    for (const path of [doc, ppt]) expect(await officeText(path, restored.files[path] as Uint8Array)).toContain('10880')
    expect(restored.files[dashboard]).toContain('<output id="revenue">10800</output>')
    expect(restored.canvas.blocks).toHaveLength(6)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

it('基准 1 · 用真实票房看板和当前 Office 读数生成四块离线读者页面', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guoling-reader-'))
  try {
    const project = await ticketProject(dir)
    const { html } = await compileDelivery(project, { workbook, renderOffice })
    expect(html).not.toMatch(/A2\*C2|A2\/B2|domTextOverrides|source-guoling\.|\.guoling\/|\btrial\s*\(/)
    const { window } = new JSDOM(html, { runScripts: 'dangerously' })
    try {
      const blocks = window.document.querySelectorAll<HTMLElement>('[data-block]')
      expect(blocks).toHaveLength(4)
      const frameHtml = [...window.document.querySelectorAll('iframe')].map(frame => frame.srcdoc)
      expect(frameHtml.some(text => text.includes('晚场售票简报') && text.includes('10880'))).toBe(true)
      expect(frameHtml.some(text => text.includes('晚场票房') && text.includes('10880'))).toBe(true)
      expect(frameHtml.some(text => text.includes('晚场座位图') && text.includes('10800'))).toBe(true)
    } finally {
      window.close()
    }
    const session = new ProjectEditSession(project)
    session.edit({ expectedRevision: 0, operationId: 'standalone', operations: [{
      op: 'block.duplicate', blockId: project.canvas.blocks[0].id, newBlockId: 'original-price', copyPath: 'originals/before.xlsx',
    }] })
    await applyGuolingLinkage(session, { path: book, expectedRevision: 1, content: { format: 'xlsx', edits: [
      { sheet: '晚场', cell: 'A2', value: 160 },
    ] } }, { workbook: projectEmbeddedWorkbook, office: projectEmbeddedOffice })
    const reader = await compileDelivery(session.snapshot(), { workbook, renderOffice })
    const shell = new JSDOM(reader.html, { runScripts: 'dangerously' })
    try {
      const api = shell.window.workbook
      expect(Number(api.sheet('晚场').cell('C4'))).toBe(12800)
      expect(Number(api.sheet('晚场', 1).cell('C4'))).toBe(10800)
      const content = [...shell.window.document.querySelectorAll('iframe')].find(frame => frame.srcdoc.includes('晚场座位图'))!
      // jsdom doesn't navigate srcdoc. Load the actual compiled document with the reader's live API.
      const board = new JSDOM(content.srcdoc, { runScripts: 'dangerously', beforeParse(win) { win.workbook = api } })
      try {
        board.window.document.querySelector<HTMLButtonElement>('#income')!.click()
        expect(board.window.document.querySelector('#mainValue')?.textContent?.replaceAll(',', '')).toContain('12800')
      } finally { board.window.close() }
    } finally { shell.window.close() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

function example(files: ProjectData['files'] = {}) {
  const pages = [{ id: 'day', path: 'index.html', title: '开放日', width: 800, height: 600 }]
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'community', title: '社区开放日', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { 'index.html': '<!doctype html><title>开放日</title>', ...files },
  })
}

it('列插入后直连格和具名区域继续指向同一个读数，手改冲突回滚整批', async () => {
  const file = new ExcelJS.Workbook()
  const report = file.addWorksheet('Sales')
  report.getCell('C3').value = 12
  report.getCell('C4').value = 48
  file.definedNames.add('Sales!$C$3:$C$4', 'Revenue')
  const path = 'originals/latest.xlsx'
  const project = example({
    [path]: new Uint8Array(await file.xlsx.writeBuffer()),
    'index.html': '<output id="total">48</output>', 'data.json': '{"total":48}',
  })
  project.bindings.links = [
    { id: 'direct', from: { path, sheet: 'Sales', field: 'C4' }, to: { path: 'data.json', field: 'total' } },
    { id: 'name', from: { path, field: 'Revenue', offset: { row: 1, column: 0 } }, to: { path: 'index.html', field: 'total' } },
  ]
  project.bindings.publicCells = [{ path, sheet: 'Sales', cells: ['C4'] }]
  const session = new ProjectEditSession(project)
  const host = { workbook: projectEmbeddedWorkbook, office: projectEmbeddedOffice }
  await applyGuolingLinkage(session, { path, expectedRevision: 0, content: { format: 'xlsx', edits: [
    { type: 'insertColumns', sheet: 'Sales', index: 2, count: 1 }, { sheet: 'Sales', cell: 'D4', value: 75 },
  ] } }, host)
  const updated = session.snapshot()
  expect(updated.bindings.links.map(link => link.from.field)).toEqual(['D4', 'Revenue'])
  expect(updated.files['index.html']).toBe('<output id="total">75</output>')
  expect(JSON.parse(updated.files['data.json'] as string)).toEqual({ total: 75 })
  const [origin] = workspaceEmbeddedWorkbooks(session)
  expect(readGlxWorkbook(session, origin).workbookMoves).toEqual([{ type: 'insertColumns', sheet: 'Sales', index: 2, count: 1 }])
  const reader = new JSDOM((await compileDelivery(updated, { workbook })).html, { runScripts: 'dangerously' })
  try { expect(reader.window.workbook.sheet('Sales').cell('C4')).toBe(75) }
  finally { reader.window.close() }
  updated.files['index.html'] = '<output id="total">人工修订</output>'
  const expectedRevision = session.commit(updated, session.revision)
  await expect(applyGuolingLinkage(session, { path, expectedRevision, content: { format: 'xlsx', edits: [
    { sheet: 'Sales', cell: 'D4', value: 76 },
  ] } }, host)).rejects.toThrow('手改')
  expect(session.revision).toBe(expectedRevision)
  const retained = session.snapshot().files
  expect(retained['index.html']).toContain('人工修订')
  expect(tickets(retained[path] as Uint8Array).D4).toBe(75)
})

it('基准 1 · 开放日仅公开指定单元格和有限整数试算结果，读者在断网时查表', async () => {
  const file = new ExcelJS.Workbook()
  const sheet = file.addWorksheet('报名')
  sheet.getCell('A1').value = 2
  sheet.getCell('B1').value = { formula: 'A1*29+11', result: 99999 } // stale source cache
  sheet.getCell('C1').value = 'unpublished-cell'
  file.addWorksheet('HiddenCosts').getCell('A1').value = 'hidden-cost-data'
  const path = 'originals/day.xlsx'
  const project = example({ [path]: new Uint8Array(await file.xlsx.writeBuffer()) })
  project.bindings.publicCells = [{ path, sheet: '报名', cells: ['A1', 'B1'] }]
  project.bindings.trials = [{ id: 'fee', path, sheet: '报名', input: 'A1', minimum: 1, maximum: 3, outputs: ['B1'] }]
  const result = await compileDelivery(project, { workbook })
  expect(result.profile).toBe('safe')
  expect(result.html).not.toMatch(/A1\*29|99999|unpublished-cell|hidden-cost-data|HiddenCosts|\.xlsx|\.guoling\/|domTextOverrides|source-guoling\./)
  const { window } = new JSDOM(result.html, { runScripts: 'dangerously' })
  try {
    const published = window.workbook.sheet('报名')
    expect(published.cell('B1')).toBe(69)
    expect([1, 2, 3].map(A1 => published.trial({ A1 }).B1)).toEqual([40, 69, 98])
    for (const A1 of [0, 1.5, 4]) expect(() => published.trial({ A1 })).toThrow()
    expect(() => window.workbook.sheet('HiddenCosts')).toThrow()
    expect(() => published.cell('C1')).toThrow()
  } finally {
    window.close()
  }
}, 30000)

it('复合工程只装配需要的能力，同源块在独立的视图运行', async () => {
  const project = example({ 'map.html': '<button>入口</button>', 'end.html': '结束' })
  project.deck.pages.push({ ...project.deck.pages[0], id: 'end', title: '结束', path: 'end.html' })
  project.deck.toc = buildToc(project.deck.pages)
  project.canvas.blocks = ['north', 'south'].map((id, z) => ({
    id, shared: true, pageId: 'day', path: 'map.html', frame: { x: z * 230, y: 10, w: 200, h: 120, z },
  }))
  const basic = await compileDelivery(project)
  expect(basic.html).not.toMatch(/data-camera|data-state|\.camera\b|\.state\b|\btrial\b|\bworkbook\b|domTextOverrides|source-guoling\./)
  const view = new JSDOM(basic.html, { runScripts: 'dangerously' })
  try {
    const { document, reader } = view.window
    const frames = [...document.querySelectorAll('iframe')].filter(frame => frame.srcdoc.includes('入口'))
    expect(frames).toHaveLength(2)
    const [north, south] = frames.map(frame => frame.contentWindow)
    expect(north !== null && south !== null && north !== south).toBe(true)
    expect(reader.camera).toBeUndefined()
    expect(reader.state).toBeUndefined()
    reader.go('end')
    expect(document.querySelector<HTMLElement>('[data-page="end"]')?.hidden).toBe(false)
  } finally {
    view.window.close()
  }
  project.canvas.cameras = [{ id: 'focus', pageId: 'day', blockId: 'south', name: '南门' }]
  project.canvas.states = [{ id: 'route', pageId: 'day', name: '路线', visibleBlockIds: ['north'] }]
  project.manifest.media = ['assets/demo.mp4']
  project.files['speech.vtt'] = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n社区开放日'
  project.canvas.blocks.push({ ...project.canvas.blocks[0], id: 'film', pageId: 'end', path: 'assets/demo.mp4', captions: 'speech.vtt' })
  const full = await compileDelivery(project, { media: path => {
    expect(path).toBe('assets/demo.mp4')
    return { url: 'reader/video.mp4', mime: 'video/mp4' }
  } })
  const { window } = new JSDOM(full.html, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('video')?.getAttribute('src')).toBe('reader/video.mp4')
    expect(window.document.querySelector('video track')?.getAttribute('src')).toMatch(/^data:text\/vtt;base64,/)
    window.reader.go('end')
    window.reader.camera('focus')
    expect(window.document.querySelector<HTMLElement>('[data-page="day"]')?.hidden).toBe(false)
    window.reader.state('route')
    expect(window.document.querySelector<HTMLElement>('[data-block="south"]')?.hidden).toBe(true)
    expect(window.document.querySelector<HTMLElement>('[data-block="north"]')?.hidden).toBe(false)
  } finally {
    window.close()
  }
})

it('离线单页带齐本地 module、JSON、嵌套样式表与图像依赖', async () => {
  const project = example({
    'index.html': '<link rel="stylesheet" href="css/site.css"><p></p><script type="module" src="js/main.js"></script>',
    'js/main.js': 'import { count } from "./lib/data.js"; document.querySelector("p").textContent = count + 1',
    'js/lib/data.js': 'import data from "../../data/visits.json"; export const count = data.visits',
    'data/visits.json': '{"visits":41}',
    'css/site.css': '@import "./theme/card.css";',
    'css/theme/card.css': 'p { background-image: url("../../img/card.svg"); }',
    'img/card.svg': '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>',
  })
  const { html } = await compileDelivery(project)
  const { window } = new JSDOM(html, { runScripts: 'outside-only' })
  try {
    const module = window.document.querySelector<HTMLScriptElement>('script[type="module"]')!.src
    const style = window.document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!.href
    expect(module).toMatch(/^data:text\/javascript/)
    expect(style).toMatch(/^data:text\/css/)
    const code = decodeURIComponent(module.slice(module.indexOf(',') + 1))
    const css = decodeURIComponent(style.slice(style.indexOf(',') + 1))
    expect(code + css).not.toMatch(/visits\.json|data\.js|@import|card\.svg/)
    expect(css).toContain('data:image/svg+xml;base64,')
    // The entry has no exports. Its bundled body should run without a loader.
    window.eval(code)
    expect(window.document.querySelector('p')?.textContent).toBe('42')
  } finally {
    window.close()
  }
})

const single = `<!doctype html><html><head><!-- .guoling/manifest.json --><style>/* author-css */ p { color: red }</style></head>
<body><p id="value" data-guoling-editor="author" data-field="customerCount"></p>
<script type="application/json" data-guoling-project>{"domTextOverrides":{},"source-guoling.web":"hidden"}</script><script>
// author-js
function paint(element) {
  const longVariableName = { customerCount: 11 }
  element.textContent = longVariableName[element.dataset.field]
}
paint(document.querySelector('p'))
</script></body></html>`

it('单页 esbuild 安全档保留动态属性访问，去除注释，且不增加运行壳', async () => {
  expect(safeTransformOptions).toMatchObject({ minifyIdentifiers: true, minifyWhitespace: true, minifySyntax: true })
  expect(safeTransformOptions).not.toHaveProperty('mangleProps')
  const result = await compileDelivery(single)
  expect(result.profile).toBe('safe')
  expect(result.html).not.toMatch(/author-css|author-js|longVariableName|data-guoling-editor|\.guoling\/|domTextOverrides|source-guoling\.|\breader\b/)
  const { window } = new JSDOM(result.html, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('p')?.textContent).toBe('11')
    expect(window.document.querySelectorAll('script')).toHaveLength(1)
    expect(window.document.querySelector('iframe, [data-page], [data-block]')).toBeNull()
  } finally {
    window.close()
  }
})

it('增强档必须检查实际输出。加载或交互检查失败时回退并说明原因', async () => {
  const protection = { preventCopy: true, visibleWatermark: 'VisibleMark', invisibleWatermark: 'ShadowMark' }
  let checked = ''
  const enhanced = await compileDelivery(single, { profile: 'enhanced', protection, selfCheck: async html => {
    checked = html
    const errors: string[] = []
    const { window } = new JSDOM(html, { runScripts: 'dangerously', beforeParse(win) {
      win.addEventListener('error', event => errors.push(event.message))
    } })
    try {
      const event = new window.Event('copy', { cancelable: true, bubbles: true })
      window.document.dispatchEvent(event)
      return { errors, interactionsReady: event.defaultPrevented && window.document.querySelector('p')?.textContent === '11' }
    } finally { window.close() }
  } })
  expect(enhanced.profile).toBe('enhanced')
  expect(checked).toBe(enhanced.html)
  expect(checked).toContain('VisibleMark')
  expect(checked).toContain('ShadowMark')
  expect(checked).toContain('copy')
  for (const report of [{ errors: ['load error'], interactionsReady: true }, { errors: [], interactionsReady: false }]) {
    const result = await compileDelivery(single, { profile: 'enhanced', protection, selfCheck: async () => report })
    expect(result.profile).toBe('safe')
    expect(result.diagnostics.join('')).not.toHaveLength(0)
    expect(result.html).not.toMatch(/VisibleMark|ShadowMark|preventDefault/)
    expect(result.html).toContain('customerCount')
  }
})
