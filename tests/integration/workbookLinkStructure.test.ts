// @vitest-environment node
import { expect, it } from 'vitest'
import { applyLinkagePlan, planOfficeField, planProgramCell, planWorkbookUnbinding,
  type LinkageProjectSnapshot, type OfficeRenderer, WorkspaceViewConflict } from '../../src/core/office/linkage'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { buildToc } from '../../src/core/v2/guolingProject'
import { linkedTextTarget, recordReadings, textTarget } from '../../src/core/v2/guolingLinkageTargets'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { sharedPageSource } from '../../src/core/v2/sharedPageSource'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { separatePlacement } from '../../src/main/workbench/glx/GlxPlacedSource'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { duplicatePages } from '../../src/renderer/glx/glxPageOperations'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkbookStructureCommand } from '../../src/shared/workbench/workbookStructure'
import { glxOfficeSession, openReadings } from '../helpers/glxOfficeSession'
import { changeLink, linkedWorkbook, program, reading } from '../helpers/workbookLinkage'

const renderOffice: OfficeRenderer = async ({ inspection }) => inspection.format === 'docx' ? inspection.paragraphs[0].text : ''
const office = { embeddedOffice, renderOffice }
const path = '报名.xlsx', sheet = '报名', wordId = '通知.docx'
async function originals() {
  const [initial, word] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: sheet, rows: [['班级', '计划', '实报'], ['甲', 28, 21], ['乙', 32, 25]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班 25 人' }] }),
  ])
  return { initial, word }
}
async function linkedNotice() {
  const { initial, word } = await originals()
  const { model, assetId, version } = await linkedWorkbook(initial.bytes, { sheet }, ['C3'], 'A3:C3')
  const notice = await embeddedOffice({ id: wordId, format: 'docx', bytes: word.bytes })
  model.assets[wordId] = { id: wordId, path: wordId, officeVersion: notice.binding.fileVersion }
  model.bytes[wordId] = word.bytes
  model.placements.word = { id: 'word', officeView: { format: 'docx', assetId: wordId }, html: '乙班 25 人' }
  const edits = await planOfficeField(model, 'word', { type: 'bind', assetId, sheet, cell: 'C3',
    paragraphId: notice.fieldInfo!.paragraphs[0].id, start: 3, text: '25' }, notice.binding.fileVersion, version, run, office)
  return { initial, assetId, version, model: applyLinkagePlan(model, edits).snapshot }
}

it('keeps the linked notice and web reading until the author chooses the moved heading or the original address', async () => {
  const { model, assetId } = await linkedNotice()
  const book = async (value: number) => (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['班级', '实报', '计划'], ['甲', 21, 28], ['乙', value, 32]] }] })).bytes
  const refresh = (bytes: Uint8Array, confirmView?: string, base = model) => changeLink(base,
    { action: 'refresh', bytes, version: resourceContentSha256(bytes), confirmView }, office)
  const check = (base: LinkageProjectSnapshot, cell: string, value: number) => {
    expect(Object.values(base.assets[wordId].officeCells!)).toEqual([{ assetId, sheet, cell }])
    expect(base.placements.word.html).toBe('乙班 ' + value + ' 人')
    expect(reading(base).read).toEqual([cell])
    expect(JSON.parse(reading(base).values).cells).toEqual({ C3: value })
    expect(base.placements.grid.workbook?.range).toBe('A3:C3')
  }
  const swapped = await book(25), later = await book(26)
  const review = await refresh(swapped).catch((error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('换列后未指出受影响的引用')
  expect(review.message).toMatch(/C3.*实报.*B3.*计划/)
  check(model, 'C3', 25)
  await expect(refresh(later, review.version)).rejects.toThrow(WorkspaceViewConflict)
  const fixed = await refresh(swapped, 'address:' + review.version)
  check(fixed, 'C3', 32)
  expect(fixed.assets[assetId].workbookMoves).toBeUndefined()
  const moved = await refresh(swapped, review.version)
  check(moved, 'B3', 25)
  const current = { sheet, cell: 'B3', assetId }
  const fromMoved = await planProgramCell(moved, program, 'reader', current, resourceContentSha256(swapped), run)
  expect(fromMoved.reading).toEqual({ sheet, cell: 'C3' })
  expect(fromMoved.value).toBe(25)
  check(await refresh(later, undefined, moved), 'B3', 26)
})

it('moves GLX readers once across saved workbook edits, even when the old sheet name and cell are reused', async () => {
  const { initial, version, model, assetId } = await linkedNotice()
  const structure: WorkbookStructureCommand[] = [
    { type: 'insertRows', sheet, index: 2, count: 1 }, { type: 'sheetRename', sheet, name: '本期' }, { type: 'sheetAdd', name: sheet },
  ]
  const { bytes } = await applyOfficeContent(initial.bytes, { operation: 'edit', format: 'xlsx', edits: [
    ...structure, { sheet: '本期', cell: 'C4', value: 27 }, { sheet, cell: 'C3', value: 99 },
  ] })
  const saved = { bytes, version: resourceContentSha256(bytes) }
  const refresh = (changes: WorkbookStructureCommand[] | null) => changeLink(model, {
    action: 'refresh', ...saved, workbookChanges: { [version]: changes },
  }, office)
  const moved = await refresh(structure)
  expect(moved.assets[assetId].workspaceLink?.version).toBe(saved.version)
  expect(moved.placements.grid.workbook).toMatchObject({ sheet: '本期', range: 'A4:C4' })
  expect(moved.placements.grid.html).toContain('data-cell="C4">27')
  const reader = reading(moved)
  expect(reader).toMatchObject({ sheet: '本期', read: ['C4'], aliases: { C4: 'C3' } })
  expect(JSON.parse(reader.values)).toEqual({ name: '本期', originalName: sheet, cells: { C3: 27 } })
  expect(Object.values(moved.assets[wordId].officeCells!)).toEqual([{ assetId, sheet: '本期', cell: 'C4' }])
  expect(moved.placements.word.html).toBe('乙班 27 人')
  expect(model.assets[assetId].workspaceLink?.version).toBe(version)
  expect(model.placements.grid.workbook?.range).toBe('A3:C3')
  expect(model.placements.word.html).toBe('乙班 25 人')
  expect(JSON.parse(reading(model).values).cells).toEqual({ C3: 25 })
  await expect(refresh(null)).rejects.toThrow('结构修改记录不完整')
  await expect(refresh([{ type: 'sheetDelete', sheet }, { type: 'sheetAdd', name: sheet }])).rejects.toThrow('C3')
  await expect(refresh([{ type: 'deleteRows', sheet, index: 3, count: 1 }])).rejects.toThrow('C3')
})

it('keeps capacity with its named row even when the old addresses happen to keep both numbers', async () => {
  const sheet = '场次'
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['入口', '容量', '实报', '同行人数'], ...rows] }] })
  const old = await book([['东', 19, 17, 2], ['西', 16, 13]])
  const incoming = await book([['西', 19, 15, 2], ['东', 16, 15]])
  const { model } = await linkedWorkbook(old.bytes, { sheet }, ['B2', 'B3', 'D2'], 'A1:D3')
  const refresh = (confirmView?: string) => changeLink(model,
    { action: 'refresh', bytes: incoming.bytes, version: resourceContentSha256(incoming.bytes), confirmView })
  const review = await refresh().then(() => undefined, (error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('缺少调序确认')
  const reader = async (choice: string) => reading(await refresh(choice))
  const moved = await reader(review.version)
  expect(moved.read).toEqual(['B3', 'B2', 'D2'])
  expect(JSON.parse(moved.values).cells).toEqual({ B2: 16, B3: 19, D2: 2 })
  expect(JSON.parse((await reader('address:' + review.version)).values).cells).toEqual({ B2: 19, B3: 16, D2: 2 })
})

it('checks row identity on the other sheet read by a program, keeping the primary sheet independent', async () => {
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '概况', rows: [['票价', 20]] }, { name: '分场', rows }] })
  const old = await book([['早场', 18], ['晚场', 12]])
  const incoming = await book([['晚场', 13], ['早场', 19]])
  const { model } = await linkedWorkbook(old.bytes, { sheet: '概况' }, ['B1', '分场!B1'], 'A1:B1')
  const link = (confirmView?: string) => changeLink(model,
    { action: 'link', path: '场次.xlsx', mode: 'live', bytes: incoming.bytes, confirmView })
  const review = await link().then(() => undefined, (error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('跨表读取未识别分场换行')
  const moved = reading(await link(review.version))
  expect(moved.read).toEqual(['B1', '分场!B2'])
  expect(JSON.parse(moved.values)).toMatchObject({ cells: { B1: 20 }, additional: [{ name: '分场', cells: { B1: 19 } }] })
})

it('keeps the linked version on a newly ambiguous record unless this exact revision is read by address', async () => {
  const sheet = '入口'
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows }] })
  const old = await book([['东门', 19], ['西门', 16]])
  const back = await book([['西门', 16], ['西门', 19]])
  const changed = await book([['西门', 15], ['西门', 19]])
  const { model, assetId } = await linkedWorkbook(old.bytes, { sheet }, ['B1'], 'A1:B2')
  const refresh = (bytes: Uint8Array, confirmView?: string, base = model) => changeLink(base,
    { action: 'refresh', bytes, version: resourceContentSha256(bytes), confirmView })
  // A plain table is intentionally positional.
  const plain = { ...model, placements: { grid: model.placements.grid } }
  const updated = await refresh(back.bytes, undefined, plain)
  expect(updated.assets[assetId].workbookVersion).toBe(resourceContentSha256(back.bytes))
  const capacity = (draft: LinkageProjectSnapshot) => JSON.parse(reading(draft).values).cells.B1
  const oneLeft = await book([['西门', 16]])
  await expect(refresh(oneLeft.bytes)).rejects.toThrow(/东门.*B1.*换行/)
  const renameOnly = await book([['西门', 19], ['西门', 16]])
  await expect(refresh(renameOnly.bytes)).rejects.toThrow(/东门.*B1.*重名/)
  const renamedMove = await book([['西门', 16], ['东门新址', 19]])
  await expect(refresh(renamedMove.bytes)).rejects.toThrow(/东门.*B1.*换行/)
  const review = await refresh(back.bytes).catch((error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('应当保留原稿并指出重名读数')
  expect(review.message).toContain('东门')
  expect(review.message).toContain('B1')
  expect(review.version).toMatch(/^address:rows:/)
  expect(capacity(model)).toBe(19)
  await expect(refresh(changed.bytes, review.version)).rejects.toThrow(WorkspaceViewConflict)
  expect(capacity(await refresh(back.bytes, review.version))).toBe(16)
})

it('keeps live workbook fields on copied pages, private layers and a later detached layer after saving and reopening', async () => {
  const { initial } = await originals()
  const html = (value: number) => '<output id="count">实报 ' + value + ' 人</output><p>上期 25 人</p>'
  const files = ['index.html', 'private.html', 'shared.html']
  const scope = await glxOfficeSession({ ...Object.fromEntries(files.map(file => [file, html(25)])), [path]: initial.bytes }, {
    links: files.map(file => ({ id: file, from: { path, sheet, field: 'C3' },
      to: { path: file, field: 'count', prefix: '实报 ', suffix: ' 人' } })),
    publicCells: [{ path, sheet, cells: ['C3'], pages: ['index.html'], aliases: { C3: 'B2' }, sheetAlias: '原报名' }],
  })
  const draft = scope.snapshot()
  for (const id of ['private', 'shared']) draft.canvas.blocks.push({ id, pageId: 'start', path: id + '.html',
    shared: id === 'shared', frame: { x: 0, y: 0, w: 120, h: 40, z: 1 } })
  await scope.session.commit(draft, scope.session.revision)
  const { operations, copies: [pageId] } = duplicatePages(scope.snapshot(), ['start'])
  await applyProjectEditToSession(scope.owner, { operationId: 'copy', expectedRevision: scope.session.revision, operations }, { actor: 'human' })
  await scope.edit(path, [{ sheet, cell: 'C3', value: 27 }])
  const next = scope.snapshot()
  const copy = next.deck.pages.find(page => page.id === pageId)!
  expect(next.files[copy.path]).toBe(html(27))
  expect(next.bindings.publicCells).toMatchObject([{ pages: ['index.html', copy.path], aliases: { C3: 'B2' }, sheetAlias: '原报名' }])
  separatePlacement(next, 'shared.html', pageId + ':shared', pageId)
  await scope.session.commit(next, scope.session.revision)
  const cold = new ProjectEditSession(await scope.save())
  await executeGlxOffice(cold, 'office.edit', { path, content: { format: 'xlsx', edits: [{ sheet, cell: 'C3', value: 31 }] } },
    { expectedRevision: cold.revision })
  const final = cold.snapshot()
  expect(final.bindings.links).toHaveLength(6)
  for (const item of [...final.deck.pages, ...final.canvas.blocks]) expect(final.files[item.path]).toBe(html(31))
}, 30000)

it.each(['slide', 'program'])('keeps direct fields on a copied %s in one HTML file after removing the original', async kind => {
  const { initial } = await originals()
  const html = '<main><section class="slide active"><h2>乙班</h2><output id="count">实报 25 人</output></section>' +
    '<section class="slide"><h2>甲班</h2><output id="count-copy">21</output></section></main>' +
    (kind === 'slide' ? '' : '<script>const nodes=document.querySelectorAll(".slide");let current=0;' +
      'function go(n){nodes[current].classList.remove("active");current=n;nodes[current].classList.add("active")}' +
      'function advance(){go(current+1)}</script>')
  const page = 'index.html'
  const pages = sharedPageImport({ id: 'start', path: page, title: '报名', width: 800, height: 600 }, html)!
  expect(pages[0].view?.kind).toBe(kind)
  const scope = await glxOfficeSession({ [path]: initial.bytes, [page]: html,
    '.guoling/deck.json': JSON.stringify({ pages, toc: buildToc(pages) }) }, { links: [
      { id: 'b', from: { path, sheet, field: 'C3' }, to: { path: page, field: 'count', prefix: '实报 ', suffix: ' 人' } },
      { id: 'a', from: { path, sheet, field: 'C2' }, to: { path: page, field: 'count-copy' } },
    ] })
  const { operations } = duplicatePages(scope.snapshot(), ['start'])
  await applyProjectEditToSession(scope.owner, { operationId: 'copy', expectedRevision: scope.session.revision, operations }, { actor: 'human' })
  await scope.edit(path, [{ sheet, cell: 'C3', value: 27 }])
  expect(scope.snapshot().files[page]).toContain('<output id="count-copy-2">实报 27 人</output>')
  await applyProjectEditToSession(scope.owner, { operationId: 'remove', expectedRevision: scope.session.revision,
    operations: [{ op: 'page.remove', pageId: 'start' }] }, { actor: 'human' })
  const cold = new ProjectEditSession(await scope.save())
  await executeGlxOffice(cold, 'office.edit', { path, content: { format: 'xlsx', edits: [
    { sheet, cell: 'C3', value: 31 }, { sheet, cell: 'C2', value: 22 },
  ] } }, { expectedRevision: cold.revision })
  const final = cold.snapshot()
  expect(final.bindings.links).toHaveLength(2)
  expect(final.files[page]).toContain('<output id="count-copy-2">实报 31 人</output>')
  expect(final.files[page]).toContain('<output id="count-copy">22</output>')
}, 30000)

it.each([
  ['hidden', '', ''],
  ['style="display:none"', '<script>let pos=0;function show(n){pos=n;document.querySelectorAll("section").forEach((p,i)=>{' +
    'p.style.display=i===pos?"grid":"none"})}function advance(){show(pos+1)}</script>', ''],
  ['', '', '<style>.slide:not(.active){display:none}</style>'],
])('updates a linked slide and its inactive copy (%s) before and after reopening', async (inactive, script, style) => {
  const { initial } = await originals()
  const page = 'index.html'
  const html = style + '<main><section class="slide active"><h2>甲</h2><output id="count">25</output></section>' +
    '<section class="slide" ' + inactive + '><h2>乙</h2></section></main>' + script
  const pages = sharedPageImport({ id: 'start', path: page, title: '报名', width: 800, height: 600 }, html)!
  expect(pages[0].view?.kind).toBe(script ? 'program' : 'slide')
  const scope = await glxOfficeSession({ [path]: initial.bytes, [page]: html,
    '.guoling/deck.json': JSON.stringify({ pages, toc: buildToc(pages) }) }, { links: [
      { id: 'b', from: { path, sheet, field: 'C3' }, to: { path: page, field: 'count' } },
    ] })
  const { operations } = duplicatePages(scope.snapshot(), ['start'])
  await applyProjectEditToSession(scope.owner, { operationId: 'copy', expectedRevision: scope.session.revision, operations }, { actor: 'human' })
  await scope.edit(path, [{ sheet, cell: 'C3', value: 27 }])
  const cold = new ProjectEditSession(await scope.save())
  expect(cold.snapshot().files[page]).toContain('<output id="count-copy">27</output>')
  await executeGlxOffice(cold, 'office.edit', { path, content: { format: 'xlsx', edits: [
    { sheet, cell: 'C3', value: 31 },
  ] } }, { expectedRevision: cold.revision })
  const final = cold.snapshot().files[page] as string
  expect(final).toContain('<output id="count">31</output>')
  expect(final).toMatch(/<section class="slide"[^>]*><h2>甲<\/h2><output id="count-copy">31<\/output>/)
  if (inactive) expect(final).toMatch(/<section [^>]*(?:hidden|display:\s*none)[^>]*><h2>甲<\/h2>/)
  const concealed = final.replace('<output id="count-copy"', '<output hidden id="count-copy"')
  expect(() => textTarget(page, 'count-copy', concealed)).toThrow('无法唯一定位')
  expect(() => textTarget(page, 'count-copy', '<style>#count-copy{display:none}</style>' + final)).toThrow('无法唯一定位')
}, 30000)

it.each([
  { rule: '.slide:not(.active) .card{display:none}', hidden: false },
  { rule: '.slide.active:nth-child(2) .card{display:none}', hidden: true },
  { rule: '.slide:not(.active){opacity:0}', hidden: false },
  { rule: '.slide:nth-child(2){opacity:0}', hidden: true },
  { rule: '.slide.active + .slide .card{display:none}', hidden: false },
  { rule: '.slide:not(.active) .card{opacity:0}', hidden: true, setter: 'p.hidden=i!==pos' },
  { rule: '.slide[aria-hidden=true] .card{display:none}', hidden: false,
    setter: 'p.hidden=i!==pos;p.classList.toggle("active",i===pos);p.setAttribute("aria-hidden",String(i!==pos))' },
])('checks the linked card when the duplicate is active ($rule)', async ({ rule, hidden, setter }) => {
  const { initial } = await originals()
  const page = 'index.html'
  const html = '<style>' + (setter ? '' : '.slide:not(.active){display:none}') + rule + '</style>' +
    '<main><section class="slide active"><h2>甲</h2><div class="card"><output id="count">25</output></div></section>' +
    '<section class="slide"' + (setter ? ' hidden aria-hidden="true"' : '') + '><h2>乙</h2></section></main>' +
    '<script>let pos=0;function show(n){pos=n;document.querySelectorAll("section").forEach((p,i)=>{' +
    (setter ?? 'p.classList.toggle("active",i===pos)') +
    '})}function advance(){show(pos+1)}</script><button onclick="advance()">下一页</button>'
  const pages = sharedPageImport({ id: 'start', path: page, title: '报名', width: 800, height: 600 }, html)!
  expect(pages[0].view?.kind).toBe('program')
  const scope = await glxOfficeSession({ [path]: initial.bytes, [page]: html,
    '.guoling/deck.json': JSON.stringify({ pages, toc: buildToc(pages) }) }, { links: [
      { id: 'b', from: { path, sheet, field: 'C3' }, to: { path: page, field: 'count' } },
    ] })
  const { operations } = duplicatePages(scope.snapshot(), ['start'])
  await applyProjectEditToSession(scope.owner, { operationId: 'copy', expectedRevision: scope.session.revision, operations }, { actor: 'human' })
  const revision = scope.session.revision
  const write = scope.edit(path, [{ sheet, cell: 'C3', value: 27 }])
  if (hidden) {
    await expect(write).rejects.toThrow('无法唯一定位数据字段 index.html · count-copy')
    expect(scope.session.revision).toBe(revision)
  } else await write
  const saved = new ProjectEditSession(await scope.save()).snapshot().files[page]
  for (const key of ['count', 'count-copy']) expect(saved).toContain('<output id="' + key + '">' + (hidden ? 25 : 27) + '</output>')
}, 30000)

it('protects a linked field written by the page script while allowing other fields', async () => {
  const { initial } = await originals()
  const page = 'index.html'
  const html = '<output id="count">25</output><output id="other">25</output><script src="app.js"></script>'
  const files = { [page]: html, 'app.js': 'document.getElementById("count").textContent="25"' }
  expect(() => linkedTextTarget(page, 'count', html, files)).toThrow('网页程序更新')
  expect(linkedTextTarget(page, 'other', html, files).current).toBe('25')
  const scope = await glxOfficeSession({ ...files, [path]: initial.bytes }, { links: [
    { id: 'b', from: { path, sheet, field: 'C3' }, to: { path: page, field: 'count' } },
  ] })
  const revision = scope.session.revision
  await expect(scope.edit(path, [{ sheet, cell: 'C3', value: 27 }])).rejects.toThrow('网页程序更新')
  expect(scope.session.revision).toBe(revision)
  expect(scope.snapshot().files[page]).toBe(html)
})

it.each([
  '.slide:nth-child(2){display:none}',
  '.slide:not(.active){display:none}.slide:not(.active) output{display:none}',
  '.slide:not(.active){display:none}.slide:nth-of-type(2){opacity:0}',
  '.slide:not(.active){display:none}.slide.active:nth-child(2){visibility:hidden}',
  '.slide:not(.active){display:none;opacity:0}',
])('rejects a field still hidden when the static slide is shown (%s)', style => {
  const html = '<style>' + style + '</style><main><section class="slide active">甲</section>' +
    '<section class="slide">乙<output id="count">25</output></section><section class="slide">丙</section></main>'
  expect(() => textTarget('index.html', 'count', html)).toThrow('无法唯一定位')
})

it('keeps the linked record on a copied program page without disturbing another list with the same key', async () => {
  const { initial } = await originals()
  const page = 'index.html'
  const html = '<script>const other=[{id:"x",count:18},{id:"y",count:21}];' +
    'const stops=[{id:"x",title:"Sea",count:21},{id:"y",title:"Sky",count:25},{id:"z",title:"Sun",count:29}];' +
    'let pos=0;function show(i){pos=i}function next(){show(pos+1)}function direct(){show(1)}' +
    'function render(){return stops[pos].title+stops[pos].count}</script>'
  const pages = sharedPageImport({ id: 'start', path: page, title: '报名', width: 800, height: 600 }, html)!
  const field = (list: string, key: string) => '记录 · ' + list + ' · id:"' + key + '" · count'
  const scope = await glxOfficeSession({ [path]: initial.bytes, [page]: html,
    '.guoling/deck.json': JSON.stringify({ pages, toc: buildToc(pages) }) }, { links: [
      { id: 'b', from: { path, sheet, field: 'C3' }, to: { path: page, field: field('stops', 'y') } },
      { id: 'a', from: { path, sheet, field: 'C2' }, to: { path: page, field: field('other', 'y') } },
    ] })
  const pageId = pages[1].id, jump = sharedPageSource(html)!.fixed[0].key
  const { operations, copies } = duplicatePages(scope.snapshot(), [pageId])
  operations.push({ op: 'page.remove', pageId, redirect: { [jump]: copies[0] } })
  await applyProjectEditToSession(scope.owner, { operationId: 'replace', expectedRevision: scope.session.revision, operations }, { actor: 'human' })
  await scope.edit(path, [{ sheet, cell: 'C3', value: 31 }, { sheet, cell: 'C2', value: 22 }])
  const saved = await scope.save()
  const values = new Map(recordReadings(page, saved.files[page] as string).map(item => [item.key, item.current]))
  expect(values.get(field('stops', 'y-copy'))).toBe(31)
  expect(values.get(field('other', 'y'))).toBe(22)
}, 30000)

it('keeps a chosen caption separate from the program, a script and a second identical value', async () => {
  const { initial } = await originals()
  const html = (value: number | string) =>
    '<p>乙班实报 <span id="current">' + value + '</span> 人</p><p>上期实报 25 人</p><script>const copy=25</script>'
  const scope = await glxOfficeSession({ [path]: initial.bytes, 'index.html': html(25) }, {
    links: [{ id: 'count', from: { path, sheet, field: 'C3' }, to: { path: 'index.html', field: 'current' } }],
  })
  const update = (value: number) => scope.edit(path, [{ sheet, cell: 'C3', value }])
  await update(27)
  expect((await scope.save()).files['index.html']).toBe(html(27))
  const manual = scope.snapshot()
  manual.files['index.html'] = html('人工填报 31')
  await scope.session.commit(manual, scope.session.revision)
  const revision = scope.session.revision
  await expect(update(28)).rejects.toThrow('已手改')
  expect(scope.session.revision).toBe(revision)
  const detached = scope.snapshot()
  expect(detached.files['index.html']).toBe(html('人工填报 31'))
  detached.bindings.links = []
  await scope.session.commit(detached, revision)
  await update(29)
  expect(scope.snapshot().files['index.html']).toBe(html('人工填报 31'))
}, 30000)

it('adds one reading without replacing other live cells or a frozen sheet with the same name', async () => {
  const { model, assetId, version } = await linkedNotice()
  const cell = { sheet, cell: 'B3', assetId }
  await expect(planProgramCell(model, program, 'reader', cell, 'stale', run)).rejects.toThrow('工作簿已改变')
  const extra = await planProgramCell(model, program, 'reader', cell, version, run)
  const live = reading(applyLinkagePlan(model, extra.edits).snapshot)
  expect(live.read).toEqual(['C3', 'B3'])
  expect(JSON.parse(live.values).cells).toEqual({ C3: 25, B3: 32 })
  const frozen = applyLinkagePlan(model, planWorkbookUnbinding(model, program, 'grid', 'reader')).snapshot
  expect(JSON.parse(frozen.placements.reader.workbookSnapshot!).cells).toEqual({ C3: 25 })
  await expect(planProgramCell(frozen, program, 'reader', cell, version, run)).rejects.toThrow(/快照/)
})

it('saves a partially filled batch, distinguishes a linked number from a nullable API read, and resumes at zero', async () => {
  const { initial, word } = await originals()
  const html = '<script>show(window.workbook.sheet("报名").cell("C3") ?? "待核")</script>'
  const scope = await glxOfficeSession({ [path]: initial.bytes, [wordId]: word.bytes, 'index.html': html },
    { links: [], publicCells: [{ path, sheet, cells: ['C3'] }] })
  await scope.bind(wordId, '25', { path, sheet, cell: 'C3', mode: 'live' })
  const update = (value: number | null) => scope.edit(path, [{ sheet, cell: 'C2', value: 22 }, { sheet, cell: 'C3', value }])
  await update(null)
  const check = async (value: number | null) => {
    const project = await scope.save()
    const doc = await embeddedOffice({ id: wordId, bytes: project.files[wordId] as Uint8Array, format: 'docx' })
    expect(doc.fieldInfo!.paragraphs[0].text).toBe('乙班 ' + (value ?? '待填') + ' 人')
    const saved = await run({ id: path, bytes: project.files[path] as Uint8Array })
    expect(saved.snapshot.inspection.sheets[0].cells.find(item => item.cell === 'C2')?.value).toBe(22)
    expect(project.files['index.html']).toBe(html)
    expect((await openReadings(project)).sheet(sheet).cell('C3')).toBe(value)
  }
  await check(null)
  await update(0)
  await check(0)
}, 30000)
