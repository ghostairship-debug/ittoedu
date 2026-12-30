// @vitest-environment node
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { applyExternal, compareExternal, followSource, operateGlxExternal } from '../../src/main/workbench/glx/GlxExternal'
import { readExternalFiles, writeExternalFiles } from '../../src/main/workbench/glx/glxExternalFiles'
import { originals, prepareExternalMerge } from '../../src/main/workbench/glx/glxExternalMerge'
import { externalSessions, installExternalSession, linkAuthorizedGlxSource } from '../../src/main/workbench/glx/glxExternalSession'
import { createGlxProjectSession, projectDataToGlxModel } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { glxOfficeSession, projectModel, roster, workbook } from '../helpers/glxOfficeSession'
import { precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import { programSession } from '../helpers/glxProgramSession'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showOpenDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: {}, net: {} }))

const page = 'index.html', path = '原件.xlsx', sheet = '原表'
const works = 'docs/creative-production/works'
const editWorkbook = (original: Uint8Array, b2: number, b3: number) => applyOfficeContent(original, {
  operation: 'edit', format: 'xlsx', edits: [{ sheet, cell: 'B2', value: b2 }, { sheet, cell: 'B3', value: b3 }],
})

it('returns a complete ZIP, resolves the changed title separately from the image and preserves both late human edits in one undo', async () => {
  const text = '<h1 id="title" style="color:red">旧标题</h1>\n<footer>旧落款</footer>'
  const h = await programSession({ [page]: text, 'unused/kept.tsx': 'export const x = 7', 'rename.js': 'let a = 1' })
  const origin = join(h.root, '交付.zip'), returned = join(h.root, '返回.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: origin })
  const sent = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'checkout', version: 'current' })
  const sessionId = sent.sessions[0]!.sessionId
  const state = externalSessions(h.owner).get(sessionId)!
  const { incoming } = await readExternalFiles(origin)
  expect(incoming['unused/kept.tsx']).toContain('7')
  expect(incoming['.guoling/manifest.json']).toBeTruthy()
  incoming[page] = text.replace('旧标题', '外改标题') + '\n<img src="banner.png">'
  incoming['banner.png'] = new Uint8Array([137, 80, 78, 71])
  incoming['moved.js'] = incoming['rename.js']!
  delete incoming['rename.js']
  await writeExternalFiles(h.owner, incoming, returned)
  await h.author(page, 'red', 'blue')
  await h.author(page, '旧标题', '手改标题')
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [returned] })
  const review = (await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'review', sessionId })).review!
  expect(review.dependencies.join()).toContain('banner.png')
  expect(review.items).toContainEqual(expect.objectContaining({ kind: 'renamed', previousPath: 'rename.js', path: 'moved.js' }))
  await h.author(page, '旧落款', '新落款')
  await expect(applyExternal(h.owner, state, h.owner.read(), review.reviewId, [])).rejects.toThrow('当前稿已变化')
  const recovered = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'recover', sessionId: state.info.sessionId })
  const row = recovered.review!.items.find(item => item.kind === 'conflict')!
  expect(row.field).toBeTruthy()
  const before = h.snapshot(), revision = h.session.revision
  await applyExternal(h.owner, state, h.owner.read(), recovered.review!.reviewId, [{ id: row.id, choice: 'returned' }])
  expect(h.session.revision).toBe(revision + 1)
  expect(h.snapshot().files[page]).toBe('<h1 id="title" style="color:blue">外改标题</h1>\n<footer>新落款</footer>\n<img src="banner.png">')
  expect(h.snapshot().files['banner.png']).toBeInstanceOf(Uint8Array)
  expect(h.snapshot().files['moved.js']).toBe('let a = 1')
  const baseline = join(h.root, '首次.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: baseline })
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'baseline', sessionId })
  expect((await readExternalFiles(baseline)).incoming[page]).toBe(text)
  expect((await h.history('undo')).files).toEqual(before.files)
})

it('keeps a separate returned copy when another file in the same return takes its default name', async () => {
  const local = '<h1>手改标题</h1>', incoming = '<h1>外改标题</h1>', extra = '<h1>讲评</h1>'
  const h = await glxOfficeSession({ [page]: local })
  const base = originals(h.snapshot())
  const state = installExternalSession(h.owner, { origin: '回件.zip', linked: false, version: 'current' }, base)
  const review = compareExternal(state, h.owner.read(), { ...base, [page]: incoming, 'index-外改.html': extra })
  const id = review.items.find(row => row.path === page)!.id
  await expect(applyExternal(h.owner, state, h.owner.read(), review.reviewId, [
    { id, choice: 'copy', path: 'INDEX-外改.html' },
  ])).rejects.toThrow('另存路径已有文件')
  await applyExternal(h.owner, state, h.owner.read(), review.reviewId, [{ id, choice: 'copy' }])
  expect((await h.save()).files).toEqual({ [page]: local, 'index-外改.html': extra, 'index-外改-2.html': incoming })
  expect((await h.history('undo')).files).toEqual({ [page]: local })
})

it('reopens a scoped ZIP baseline, retains a pending return and preserves both branches without unrelated files', async () => {
  const text = '<link rel="stylesheet" href="css/style.css"><h1>原标题</h1>\n<footer>原落款</footer>\n<script type="module" src="start.js"></script>'
  const h = await programSession({ [page]: text, 'css/style.css': 'body {background:url(../wall.png)}',
    'wall.png': Uint8Array.of(137, 80, 78, 71), 'start.js': 'import "./dataset.js"', 'dataset.js': 'export default [5]',
    'unused.txt': '无关原件' })
  const origin = join(h.root, '取出.zip'), returned = join(h.root, '回件.zip'), file = join(h.root, '工程.glx')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: origin })
  const sent = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), {
    action: 'checkout', sourcePath: page, dependencies: true, version: 'current',
  })
  const { sessionId } = sent.sessions[0]!
  const { incoming } = await readExternalFiles(origin)
  expect(Object.keys(incoming).sort()).toEqual([page, 'css/style.css', 'wall.png', 'start.js', 'dataset.js'].sort())
  incoming[page] = text.replace('原标题', '外改标题')
  await writeExternalFiles(h.owner, incoming, returned)
  await h.author(page, '原落款', '手改落款')
  await h.host.saveGlx(h.documentId, file)
  const reopen = async () => {
    await closeTestDocuments(h.host)
    const snapshot = await h.host.open(file)
    return h.host.registry.get(snapshot.documentId)
  }
  const first = await reopen()
  const inspected = await operateGlxExternal(null!, h.host, first, first.read(), { action: 'inspect' })
  expect(inspected.sessions).toMatchObject([{ sessionId, bundleEntry: page, hasBaseline: true }])
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [returned] })
  const pending = await operateGlxExternal(null!, h.host, first, first.read(), { action: 'review', sessionId })
  expect(pending.review?.items).toMatchObject([{ path: page, suggested: 'merged' }])
  await writeFile(returned, '回件已变动')
  const second = await reopen()
  const recovered = await operateGlxExternal(null!, h.host, second, second.read(), { action: 'recover', sessionId })
  expect(recovered.review!.reviewId).not.toBe(pending.review!.reviewId)
  await operateGlxExternal(null!, h.host, second, second.read(), { action: 'apply', decisions: [], reviewId: recovered.review!.reviewId })
  expect(createGlxProjectSession(second, { actor: 'human' }).snapshot().files).toMatchObject({
    [page]: text.replace('原标题', '外改标题').replace('原落款', '手改落款'), 'unused.txt': '无关原件',
  })
  const baseline = join(h.root, '基稿.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: baseline })
  await operateGlxExternal(null!, h.host, second, second.read(), { action: 'baseline', sessionId })
  expect((await readExternalFiles(baseline)).incoming[page]).toBe(text)
  await operateGlxExternal(null!, h.host, second, second.read(), { action: 'unlink', sessionId })
  const third = await reopen()
  expect((await operateGlxExternal(null!, h.host, third, third.read(), { action: 'inspect' })).sessions).toEqual([])
})

it('includes only upstream originals used by a selected Office document', async () => {
  const doc = 'report.docx', book = await roster()
  const word = (await applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '人数 42' }] })).bytes
  const h = await glxOfficeSession({ [doc]: word, [path]: book, 'unrelated.xlsx': book })
  await h.bind(doc, '42', { path, sheet, cell: 'B2', mode: 'live' })
  const target = join(h.root, '文稿.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: target })
  const checkout = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'checkout', sourcePath: doc, dependencies: true })
  const { incoming } = await readExternalFiles(target)
  expect(Object.keys(incoming).sort()).toEqual([doc, path].sort())
  incoming[path] = (await editWorkbook(incoming[path] as Uint8Array, 74, 43)).bytes
  const returned = join(h.root, '表格变化.zip')
  await writeExternalFiles(h.owner, incoming, returned)
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [returned] })
  const reviewed = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(),
    { action: 'review', sessionId: checkout.sessions[0]!.sessionId })
  expect(reviewed.review!.items).toMatchObject([{ path, suggested: 'returned' }])
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'apply', decisions: [], reviewId: reviewed.review!.reviewId })
  expect(inspectOfficeContent(h.bytes(doc), 'docx')).toMatchObject({ paragraphs: [{ text: '人数 74' }] })
}, 20000)

it('adjudicates native worksheet conflicts cell by cell and refreshes a bound field in the same undo', async () => {
  const book = (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: '备注', rows: [['说明']] }, { name: sheet, rows: [['班级', '人数'], ['甲', 42], ['乙', 43], ['总数', { formula: 'SUM(B2:B3)' }]] },
  ] })).bytes
  const h = await glxOfficeSession({ [path]: book, [page]: '<output id="total">42</output>' }, {
    links: [{ id: 'total', from: { path, sheet, field: 'B2' }, to: { path: page, field: 'total' } }],
  })
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' }, originals(h.snapshot(), path))
  await h.edit(path, [{ sheet, cell: 'B2', value: 60 }, { sheet, cell: 'B3', value: 70 }])
  const revision = h.session.revision
  const review = compareExternal(state, h.owner.read(), { [path]: (await editWorkbook(book, 80, 90)).bytes })
  expect(review.items.map(item => item.field)).toEqual(['原表!B2', '原表!B3'])
  await applyExternal(h.owner, state, h.owner.read(), review.reviewId, review.items.map(item => ({
    id: item.id, choice: item.field === '原表!B2' ? 'returned' : 'local',
  })))
  expect(h.session.revision).toBe(revision + 1)
  expect(h.snapshot().files[page]).toContain('>80<')
  expect(inspectOfficeContent(h.bytes(path), 'xlsx')).toMatchObject({ sheets: [{}, { cells: expect.arrayContaining([
    expect.objectContaining({ cell: 'B2', value: 80 }), expect.objectContaining({ cell: 'B3', value: 70 }),
    expect.objectContaining({ cell: 'B4', formula: 'SUM(B2:B3)', value: 150 }),
  ]) }] })
  expect((await h.history('undo')).files[page]).toContain('>60<')
}, 20000)

it('merges Word paragraphs and keeps the actual PPT shape when slides return reordered', async () => {
  const doc = 'word.docx', ppt = 'slides.pptx'
  const word = (await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: '第一段' }, { type: 'paragraph', text: '第二段' }] })).bytes
  const deck = (await applyOfficeContent(undefined, { operation: 'create', format: 'pptx',
    slides: [{ title: '首张' }, { title: '另一张' }] })).bytes
  const h = await glxOfficeSession({ [doc]: word, [ppt]: deck })
  const base = originals(h.snapshot())
  const wordEdit = (index: number, text: string) => applyOfficeContent(word, { operation: 'edit', format: 'docx',
    edits: [{ type: 'paragraph', index, text }] })
  const slideEdit = (text: string, reorder: boolean) => {
    const pkg = new OfficePackage(deck), part = 'ppt/slides/slide1.xml'
    descendants(pkg.xml(part), NS.drawing, 't').find(node => node.textContent === '首张')!.textContent = text
    pkg.write(part)
    if (reorder) {
      const first = descendants(pkg.xml(pkg.main()), NS.slide, 'sldId')[0]!
      first.parentNode!.appendChild(first)
      pkg.write(pkg.main())
    }
    return pkg.save()
  }
  const project = h.snapshot()
  project.files[doc] = (await wordEdit(0, '本地第一段')).bytes
  project.files[ppt] = slideEdit('本地更改', false)
  const plan = prepareExternalMerge({ project, base, sessionId: 'id', revision: 0,
    incoming: { ...base, [doc]: (await wordEdit(1, '外改第二段')).bytes, [ppt]: slideEdit('外改标题', true) } })
  const shape = plan.review.items.find(row => row.path === ppt)!
  expect(shape).toMatchObject({ base: '首张', local: '本地更改', returned: '外改标题' })
  const result = plan.apply([{ id: shape.id, choice: 'local' }]).project
  expect(inspectOfficeContent(result.files[doc] as Uint8Array, 'docx')).toMatchObject({
    paragraphs: [{ text: '本地第一段' }, { text: '外改第二段' }],
  })
  expect(inspectOfficeContent(result.files[ppt] as Uint8Array, 'pptx')).toMatchObject({ slides: [
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '另一张' })]) },
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '本地更改' })]) },
  ] })
})

it('resolves renamed workbooks and page sources after adopting changed metadata and before checking references', async () => {
  const h = await glxOfficeSession({ [path]: await roster(), [page]: '<output id="count">42</output>' }, {
    links: [{ id: 'count', from: { path, sheet, field: 'B2' }, to: { path: page, field: 'count' } }],
    publicCells: [{ path, sheet, pages: [page], cells: ['B2'] }],
    trials: [{ id: 'simulate', path, sheet, pages: [page], input: 'B2', outputs: ['B3'], minimum: 0, maximum: 10 }],
    workbookMoves: [{ path, edits: [] }],
  })
  const project = h.snapshot(), base = originals(project), renamed = 'renamed.xlsx', other = 'renamed.html'
  const incoming: typeof base = { ...base, [renamed]: base[path]!, [other]: base[page]! }
  delete incoming[path]
  delete incoming[page]
  incoming['.guoling/bindings.json'] = JSON.stringify({ ...project.bindings, publicCells: [{ path: renamed, sheet, pages: [page], cells: ['B2', 'B3'] }] })
  const plan = prepareExternalMerge({ project, base, sessionId: 'id', revision: 0, incoming })
  const result = plan.apply([]).project
  expect(result.bindings).toMatchObject({
    links: [{ from: { path: renamed }, to: { path: other } }],
    publicCells: [{ path: renamed, pages: [other], cells: ['B2', 'B3'] }],
    trials: [{ path: renamed, pages: [other] }],
    workbookMoves: [{ path: renamed }],
  })
})

it('only follows an explicit association, retains pending conflicts and keeps unknown originals separate', async () => {
  const h = await programSession({ [page]: '<h1>当前</h1>' })
  const source = join(h.root, '外部.html')
  await writeFile(source, '<h1>当前</h1>')
  const sessionId = await linkAuthorizedGlxSource(h.owner, page, source)
  const state = externalSessions(h.owner).get(sessionId)!
  const send = (action: 'pause' | 'resume' | 'refresh' | 'unlink') =>
    operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action, sessionId })
  await send('pause')
  expect(await linkAuthorizedGlxSource(h.owner, page, source)).toBe(sessionId)
  await writeFile(source, '<h1>外部</h1>')
  await followSource(h.owner, state)
  expect(h.snapshot().files[page]).toContain('当前')
  await send('resume')
  await followSource(h.owner, state)
  expect(h.snapshot().files[page]).toContain('外部')
  await h.author(page, '外部', '手改')
  await writeFile(source, '<h1>第一次回件</h1>')
  await followSource(h.owner, state)
  await writeFile(source, '<h1>新回件</h1>')
  expect(JSON.stringify((await send('refresh')).review)).toContain('第一次回件')
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true })
  const cancel = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'retarget', sessionId })
  expect(cancel.cancelled).toBe(true)
  expect(cancel.sessions).toContainEqual(expect.objectContaining({ sessionId, pending: 1, linked: true }))
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [source] })
  const second = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'review', sessionId })
  expect(second.review!.sessionId).not.toBe(sessionId)
  expect(JSON.stringify((await send('refresh')).review)).toContain('第一次回件')
  await send('unlink')
  expect(h.snapshot().files[page]).toContain('手改')
  const plan = prepareExternalMerge({ project: h.snapshot(), sourcePath: page, incoming: { [page]: '<h1>无基稿</h1>' }, sessionId, revision: 0 })
  expect(plan.review.items[0]?.suggested).toBe('defer')
  const copy = plan.apply([{ id: plan.review.items[0]!.id, choice: 'copy' }]).project
  expect(copy.files[page]).toContain('手改')
  expect(copy.files['index-外改.html']).toContain('无基稿')
})

it('pins the adopted source without undoing a local edit, then resumes from that version after reopening', async () => {
  const text = '<h1>旧标题</h1>\n<footer>原落款</footer>'
  const h = await programSession({ [page]: text })
  const source = join(h.root, '来源.html'), file = join(h.root, '工程.glx')
  await writeFile(source, text)
  await h.host.saveGlx(h.documentId, file)
  const sessionId = await linkAuthorizedGlxSource(h.owner, page, source)
  const state = externalSessions(h.owner).get(sessionId)!
  await h.author(page, '旧标题', '来源更新')
  await writeFile(source, text.replace('旧标题', '来源更新'))
  await followSource(h.owner, state)
  await h.author(page, '原落款', '手改落款')
  const review = (await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'pin', sessionId })).review!
  expect(review).toMatchObject({ pin: true, items: [{ path: page, suggested: 'merged' }] })
  expect(state.info.paused).toBe(false)
  expect(h.snapshot().files[page]).toContain('来源更新')
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'apply', reviewId: review.reviewId, decisions: [] })
  expect(state.info.paused).toBe(true)
  expect(h.snapshot().files[page]).toBe(text.replace('原落款', '手改落款'))
  await h.host.saveGlx(h.documentId)
  await closeTestDocuments(h.host)
  const owner = h.host.registry.get((await h.host.open(file)).documentId)
  const inspected = await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'inspect' })
  expect(inspected.sessions).toMatchObject([{ sessionId, paused: true }])
  await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'resume', sessionId })
  await writeFile(source, text.replace('旧标题', '新标题'))
  await followSource(owner, externalSessions(owner).get(sessionId)!)
  expect(createGlxProjectSession(owner, { actor: 'human' }).snapshot().files[page])
    .toBe(text.replace('旧标题', '新标题').replace('原落款', '手改落款'))
})

it('remembers the selected upstream project after both files reopen, respecting pause and unlink', async () => {
  const book = await roster(), chosen = 'chosen.xlsx'
  const h = await glxOfficeSession({ [path]: book })
  const up = join(h.root, '上游.glx'), down = join(h.root, '下游.glx')
  const { documentId, epoch } = await h.host.createGlx(projectModel({ [chosen]: book }))
  await h.host.saveGlx(documentId, up)
  await h.host.saveGlx(h.documentId, down)
  const linked = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(),
    { action: 'link', sourcePath: path, version: 'saved', upstream: { documentId, epoch, sourcePath: chosen } })
  const sessionId = linked.sessions[0]!.sessionId
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'pause', sessionId })
  await closeTestDocuments(h.host)
  const target = h.host.registry.get((await h.host.open(down)).documentId)
  const first = await operateGlxExternal(null!, h.host, target, target.read(), { action: 'inspect' })
  expect(first.sessions).toMatchObject([{ sessionId, paused: true, linked: true }])
  const downstream = createGlxProjectSession(target, { actor: 'human' })
  const id = (await h.host.open(up)).documentId
  const source = createGlxProjectSession(h.host.registry.get(id), { actor: 'human' })
  async function publish(n: number) {
    const current = source.snapshot()
    current.files[chosen] = (await editWorkbook(book, n, 43)).bytes
    await source.commit(current, source.revision)
    await h.host.saveGlx(id)
  }
  const before = downstream.revision
  await publish(60)
  expect(downstream.revision).toBe(before)
  await operateGlxExternal(null!, h.host, target, target.read(), { action: 'resume', sessionId })
  await publish(61)
  expect(inspectOfficeContent(downstream.snapshot().files[path] as Uint8Array, 'xlsx')).toMatchObject({
    sheets: [{}, { cells: expect.arrayContaining([expect.objectContaining({ cell: 'B2', value: 61 })]) }],
  })
  const changed = source.snapshot()
  delete changed.files[chosen]
  changed.files[chosen.toUpperCase()] = (await editWorkbook(book, 62, 43)).bytes
  await source.commit(changed, source.revision)
  await h.host.saveGlx(id)
  expect(inspectOfficeContent(downstream.snapshot().files[path] as Uint8Array, 'xlsx')).toMatchObject({
    sheets: [{}, { cells: expect.arrayContaining([expect.objectContaining({ cell: 'B2', value: 62 })]) }],
  })
  const refreshed = await operateGlxExternal(null!, h.host, target, target.read(), { action: 'refresh', sessionId })
  expect(refreshed.review?.items).toEqual([])
  await operateGlxExternal(null!, h.host, target, target.read(), { action: 'unlink', sessionId })
  await h.host.saveGlx(target.documentId)
  await closeTestDocuments(h.host)
  const saved = h.host.registry.get((await h.host.open(down)).documentId)
  expect((await operateGlxExternal(null!, h.host, saved, saved.read(), { action: 'inspect' })).sessions).toEqual([])
}, 20000)

it('星河剧场 selects an intermediate accepted version after closing and follows later sheet updates again', async () => {
  const original = await readFile(join(works, 'light-boundary/production/票房联动/票房数据.xlsx'))
  const h = await glxOfficeSession({ [path]: original, [page]: '<output id="sold">135</output>' }, {
    links: [{ id: 'sold', from: { path, sheet: '晚场', field: 'A2' }, to: { path: page, field: 'sold' } }],
    publicCells: [{ path, sheet: '晚场', pages: [page], cells: ['A2'] }],
  })
  const file = join(h.root, '售票.glx'), source = join(h.root, '票房.xlsx')
  await h.host.saveGlx(h.documentId, file)
  await writeFile(source, original)
  const sessionId = await linkAuthorizedGlxSource(h.owner, path, source)
  async function publish(owner: typeof h.owner, value: number) {
    const edit = await applyOfficeContent(original, { operation: 'edit', format: 'xlsx', edits: [{ sheet: '晚场', cell: 'A2', value }] })
    await writeFile(source, edit.bytes)
    await followSource(owner, externalSessions(owner).get(sessionId)!)
    expect(createGlxProjectSession(owner, { actor: 'human' }).snapshot().files[page]).toContain('>' + value + '<')
  }
  for (const sold of [141, 149, 164]) await publish(h.owner, sold)
  await h.host.saveGlx(h.documentId)
  await closeTestDocuments(h.host)
  await rename(source, join(h.root, '移走的票房.xlsx'))
  const owner = h.host.registry.get((await h.host.open(file)).documentId)
  const inspect = await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'inspect' })
  const versions = inspect.sessions[0]!.versions!
  expect(versions).toHaveLength(2)
  const pin = await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'pin', sessionId, versionId: versions[0]!.id })
  const active = createGlxProjectSession(owner, { actor: 'human' })
  expect(active.snapshot().files[page]).toContain('>164<')
  await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'apply', reviewId: pin.review!.reviewId, decisions: [] })
  expect(active.snapshot().files[page]).toContain('>149<')
  const published = await precomputeWorkbook(active.snapshot(), workbook, page)
  expect(published.pages?.get(page)?.get(path)?.[0]?.cells).toEqual({ A2: 149 })
  expect(workbookScript(published, page)).toContain('149')
  expect(workbookScript(published)).toBe('')
  await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'resume', sessionId })
  await publish(owner, 178)
}, 20000)

it('地出 keeps a locally adapted dynamic media tree and can reproduce checked-out media after removal and reopen', async () => {
  const root = join(works, 'earthrise'), src = (name: string) => readFile(join(root, 'roll', name), 'utf8')
  const image = await readFile(join(root, 'media/recon-window5-3541.jpg'))
  const h = await programSession({
    [page]: await src('index.html'), 'style.css': await src('style.css'), 'paper.js': await src('paper.js'),
    'experience.js': await src('experience.js'), 'frames/frame-3541.jpg': image, 'archive/frame-3541.jpg': image,
    'frames/readme.txt': '手动补充说明', 'frames/private.txt': '未选中的文件', 'data/windows.json': '["3","4","5"]',
  })
  await h.author('experience.js', 'shot.src = src(next.asset);',
    'const dir = "./frames/"; shot.src = dir + "frame-" + next.asset.slice(1) + ".jpg"; fetch("./data/" + (location.hash.slice(1) || "windows") + ".json");')
  const video = join(root, 'media/recon-window4-4164-4284.mp4')
  const file = join(h.root, '地出.glx')
  await h.host.saveGlx(h.documentId, file)
  const added = await importGlxMedia(h.owner, video, { epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' })
  const media = Object.keys(added.model.resources.glx!.media)[0]!
  const zip = join(h.root, '取出.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: zip })
  const checked = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'checkout', sourcePath: page,
    dependencies: true, additionalFiles: ['frames/readme.txt', media] })
  const files = (await readExternalFiles(zip)).incoming
  expect(Object.keys(files).sort()).toEqual([page, 'experience.js', 'style.css', 'paper.js', 'frames/frame-3541.jpg',
    'data/windows.json', 'frames/readme.txt', media].sort())
  expect(files['experience.js']).toContain('frame-')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: join(h.root, '完整副本.zip') })
  const second = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'checkout' })
  const duplicate = second.sessions.find(item => item.sessionId !== checked.sessions[0]!.sessionId)!
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'unlink', sessionId: duplicate.sessionId })
  await h.history('undo')
  await h.host.saveGlx(h.documentId)
  await closeTestDocuments(h.host)
  const owner = h.host.registry.get((await h.host.open(file)).documentId)
  expect(owner.read().model.resources.glx!.media[media]).toBeUndefined()
  const baseline = join(h.root, '媒体基稿.zip')
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: baseline })
  await operateGlxExternal(null!, h.host, owner, owner.read(), { action: 'baseline', sessionId: checked.sessions[0]!.sessionId })
  const restored = (await readExternalFiles(baseline)).incoming
  expect(Buffer.from(restored[media] as Uint8Array).equals(files[media] as Uint8Array)).toBe(true)
  expect(restored['experience.js']).toContain('frame-')
}, 20000)

it('票房快报 allows selecting separate returned PPT objects even without local conflicts', async () => {
  const file = '票房快报.pptx', part = 'ppt/slides/slide1.xml'
  const bytes = await readFile(join(works, 'light-boundary/production/票房联动', file))
  const h = await glxOfficeSession({ [file]: bytes })
  const incoming = new OfficePackage(bytes)
  const texts = (pkg: OfficePackage) => descendants(pkg.xml(part), NS.drawing, 't')
  texts(incoming).find(t => t.textContent === '晚场票房')!.textContent = '调整后的标题'
  texts(incoming).find(t => t.textContent === '售票中')!.textContent = '暂停售票'
  incoming.write(part)
  const plan = prepareExternalMerge({ sessionId: 'ppt', revision: h.session.revision, project: h.snapshot(),
    base: originals(h.snapshot(), file), sourcePath: file, incoming: { [file]: incoming.save() } })
  expect(plan.review.items.map(row => row.field)).toEqual([expect.stringContaining('#28'), expect.stringContaining('#31')])
  const selected = plan.apply([{ id: plan.review.items[0]!.id, choice: 'local' }])
  const result = texts(new OfficePackage(selected.project.files[file] as Uint8Array)).map(t => t.textContent)
  expect(result).toEqual(expect.arrayContaining(['晚场票房', '暂停售票']))
})

it('雾港夜报 resolves native shape, table and picture conflicts by owner after the return reorders slides', async () => {
  const file = '报道.pptx', bytes = await readFile('docs/creative-production/editions/2026-12-13/雾港夜报·少了17班准点船.pptx')
  const h = await glxOfficeSession({ [file]: bytes })
  const slide = (number: number) => 'ppt/slides/slide' + number + '.xml'
  const object = (p: OfficePackage, number: number, id: string) =>
    descendants(p.xml(slide(number)), NS.slide, 'cNvPr').find(n => n.getAttribute('id') === id)!.parentNode!.parentNode! as Element
  const attribute = (p: OfficePackage, number: number, id: string, tag: string) => descendants(object(p, number, id), NS.drawing, tag)[0]!
  function edit(local: boolean) {
    const p = new OfficePackage(bytes)
    attribute(p, 1, '2', 't').textContent = local ? '本地报头' : '回件报头'
    attribute(p, 1, '7', 'off').setAttribute('x', local ? '100000' : '200000')
    if (local) attribute(p, 1, '7', 'off').setAttribute('y', '300000')
    attribute(p, 1, '8', 'srgbClr').setAttribute('val', local ? '112233' : '334455')
    attribute(p, 2, '21', 't').textContent = local ? '本地表头' : '回件表头'
    attribute(p, 11, '17', 'xfrm').setAttribute('rot', local ? '300000' : '600000')
    if (local) attribute(p, 1, '4', 't').textContent = '本地保留'
    else {
      const removed = object(p, 1, '4')
      removed.parentNode!.removeChild(removed)
      const first = descendants(p.xml(p.main()), NS.slide, 'sldId')[0]!
      first.parentNode!.appendChild(first)
      p.write(p.main())
    }
    for (const i of [1, 2, 11]) p.write(slide(i))
    return p.save()
  }
  const base = originals(h.snapshot(), file), project = h.snapshot()
  project.files[file] = edit(true)
  await h.session.commit(project, h.session.revision)
  const state = installExternalSession(h.owner, { sourcePath: file, origin: file, linked: false, version: 'current' }, base)
  const review = compareExternal(state, h.owner.read(), { [file]: edit(false) })
  expect(review.items.map(item => item.field ?? item.reason)).toEqual(expect.arrayContaining([
    expect.stringContaining('第 11 页'), expect.stringContaining('横坐标'), expect.stringContaining('保留或删除'),
    expect.stringContaining('颜色'), expect.stringContaining('全港合计校样'), expect.stringContaining('旋转'),
  ]))
  expect(review.items).toHaveLength(6)
  await applyExternal(h.owner, state, h.owner.read(), review.reviewId, review.items.map(item => ({ id: item.id,
    choice: /保留或删除|颜色|全港合计校样/.test(item.field!) ? 'local' : 'returned' })))
  const saved = await h.save()
  const result = new OfficePackage(saved.files[file] as Uint8Array)
  expect(attribute(result, 1, '2', 't').textContent).toBe('回件报头')
  expect(attribute(result, 1, '4', 't').textContent).toBe('本地保留')
  expect(attribute(result, 1, '7', 'off').getAttribute('x')).toBe('200000')
  expect(attribute(result, 1, '7', 'off').getAttribute('y')).toBe('300000')
  expect(attribute(result, 1, '8', 'srgbClr').getAttribute('val')).toBe('112233')
  expect(attribute(result, 2, '21', 't').textContent).toBe('本地表头')
  expect(attribute(result, 11, '17', 'xfrm').getAttribute('rot')).toBe('600000')
}, 20000)

it('links only the selected workbook in another open GLX and follows publication without absorbing its unsaved changes', async () => {
  const book = await roster(), chosen = 'chosen.xlsx'
  const h = await glxOfficeSession({ [path]: book, [page]: '<output id="count">42</output>' }, {
    links: [{ id: 'count', from: { path, sheet, field: 'B2' }, to: { path: page, field: 'count' } }],
  })
  const { documentId, epoch } = await h.host.createGlx(projectModel({ 'other.xlsx': (await editWorkbook(book, 53, 43)).bytes, [chosen]: book }))
  const upstream = { documentId, epoch, sourcePath: chosen }
  const source = createGlxProjectSession(h.host.registry.get(documentId), { actor: 'human' })
  await h.host.saveGlx(documentId, join(h.root, '上游.glx'))
  const project = source.snapshot()
  project.files[chosen] = (await editWorkbook(book, 57, 43)).bytes
  await source.commit(project, source.revision)
  const link = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'link', version: 'saved', sourcePath: path, upstream })
  expect(link.review?.items).toEqual([])
  expect(link.sessions[0]?.hasBaseline).toBe(true)
  expect(h.snapshot().files[page]).toContain('>42<')
  await h.host.saveGlx(documentId)
  expect(h.snapshot().files[page]).toContain('>57<')
  const before = h.session.revision
  await h.host.saveGlx(documentId)
  expect(h.session.revision).toBe(before)
  const current = source.snapshot()
  current.files[chosen] = (await editWorkbook(book, 61, 43)).bytes
  await source.commit(current, source.revision)
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'unlink', sessionId: link.sessions[0]!.sessionId })
  const compare = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'link', version: 'current', sourcePath: path, upstream })
  expect(compare.review?.items[0]?.suggested).toBe('defer')
  const applied = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'apply',
    reviewId: compare.review!.reviewId, decisions: [{ id: compare.review!.items[0]!.id, choice: 'returned' }] })
  expect(applied.sessions[0]?.hasBaseline).toBe(true)
  expect(h.snapshot().files[page]).toContain('>61<')
  const state = externalSessions(h.owner).get(applied.sessions[0]!.sessionId)!
  const published = h.host.registry.get(documentId).read()
  const changes = await Promise.all([62, 63, 64].map(async count => {
    const project = source.snapshot()
    project.files[chosen] = (await editWorkbook(book, count, 43)).bytes
    return { ...published, model: projectDataToGlxModel(project, published.model) }
  }))
  const revision = h.session.revision
  await Promise.all(changes.map(saved => followSource(h.owner, state, saved)))
  expect(h.session.revision).toBe(revision + 3)
  expect(h.snapshot().files[page]).toContain('>64<')
  expect(state.following).toBeUndefined()
}, 20000)

it('clears a dismissed pin preview on unpin so automatic upstream following stays active', async () => {
  const book = await roster()
  const h = await glxOfficeSession({ [path]: book, [page]: '<output id="count">42</output>' }, {
    links: [{ id: 'count', from: { path, sheet, field: 'B2' }, to: { path: page, field: 'count' } }],
  })
  const { documentId, epoch } = await h.host.createGlx(projectModel({ [path]: book }))
  const source = createGlxProjectSession(h.host.registry.get(documentId), { actor: 'human' })
  await h.host.saveGlx(documentId, join(h.root, '上游固定.glx'))
  const link = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), {
    action: 'link', version: 'saved', sourcePath: path, upstream: { documentId, epoch, sourcePath: path },
  })
  const sessionId = link.sessions[0]!.sessionId
  const edit = async (value: number) => {
    const project = source.snapshot()
    project.files[path] = (await editWorkbook(book, value, 43)).bytes
    await source.commit(project, source.revision)
    await h.host.saveGlx(documentId)
  }
  await edit(50)
  expect(h.snapshot().files[page]).toContain('>50<')
  const pinPreview = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'pin', sessionId })
  expect(pinPreview.review?.pin).toBe(true)
  // Stale reviewId must not clear the active pin preview.
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'unpin', sessionId, reviewId: 'wrong-id' })
  expect(externalSessions(h.owner).get(sessionId)?.pin).toBeTruthy()
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'unpin', sessionId, reviewId: pinPreview.review!.reviewId })
  expect(externalSessions(h.owner).get(sessionId)?.pin).toBeUndefined()
  await edit(63)
  expect(h.snapshot().files[page]).toContain('>63<')

  // CR-02a: upstream save while a pin preview is open is replayed when unpin cancels the preview.
  const pinPreview2 = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'pin', sessionId })
  expect(pinPreview2.review?.pin).toBe(true)
  await edit(77)
  expect(h.snapshot().files[page]).toContain('>63<')
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'unpin', sessionId, reviewId: pinPreview2.review!.reviewId })
  expect(h.snapshot().files[page]).toContain('>77<')
}, 20000)

it('remaps renamed schedule group members without keeping obsolete paths across workbook refresh', async () => {
  const scheduleBook = async (capacity: number) => (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: '排期', rows: [['场次', '日期', '容量', '已报', '余位'], ['A', '2026-05-16', capacity, 10, capacity - 10]] },
  ] })).bytes
  const book = await scheduleBook(42)
  const member = 'poster.html', renamed = 'new-poster.html'
  const h = await glxOfficeSession({
    [path]: book,
    [member]: '<output id="count">42</output>',
  }, {
    links: [{ id: 'count', from: { path, sheet: '排期', field: 'C2', keyColumn: '场次', keyValue: 'A', valueColumn: '容量' },
      to: { path: member, field: 'count' } }],
    scheduleGroups: [{ sourceId: 'sched-1', path, sheet: '排期', keyColumn: '场次', keyValue: 'A',
      members: [{ path: member, field: 'count', column: '容量' }] }],
  })
  const state = installExternalSession(h.owner, { sourcePath: undefined, origin: 'rename.zip', linked: false, version: 'current' },
    originals(h.snapshot()))
  const incoming = originals(h.snapshot())
  incoming[renamed] = incoming[member]!
  delete incoming[member]
  const review = compareExternal(state, h.owner.read(), incoming)
  expect(review.items).toContainEqual(expect.objectContaining({ kind: 'renamed', previousPath: member, path: renamed }))
  await applyExternal(h.owner, state, h.owner.read(), review.reviewId, [])
  const afterRename = h.snapshot()
  expect(afterRename.bindings.scheduleGroups?.[0]?.members).toEqual([{ path: renamed, field: 'count', column: '容量' }])
  expect(afterRename.bindings.links[0]?.to.path).toBe(renamed)

  const refreshState = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(h.snapshot(), path))
  const updated = originals(h.snapshot(), path)
  updated[path] = await scheduleBook(88)
  const refreshReview = compareExternal(refreshState, h.owner.read(), updated)
  await applyExternal(h.owner, refreshState, h.owner.read(), refreshReview.reviewId, [])
  expect(h.snapshot().files[renamed]).toContain('>88<')
}, 20000)
