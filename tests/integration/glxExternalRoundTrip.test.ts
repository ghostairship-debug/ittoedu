// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { applyExternal, compareExternal, followSource, operateGlxExternal } from '../../src/main/workbench/glx/GlxExternal'
import { readExternalFiles, writeExternalFiles } from '../../src/main/workbench/glx/glxExternalFiles'
import { originals, prepareExternalMerge } from '../../src/main/workbench/glx/glxExternalMerge'
import { externalSessions, installExternalSession, linkAuthorizedGlxSource } from '../../src/main/workbench/glx/glxExternalSession'
import { createGlxProjectSession, projectDataToGlxModel } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { glxOfficeSession, projectModel, roster } from '../helpers/glxOfficeSession'
import { programSession } from '../helpers/glxProgramSession'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showOpenDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: {}, net: {} }))

const page = 'index.html', path = '原件.xlsx', sheet = '原表'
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
  const sessionId = linkAuthorizedGlxSource(h.owner, page, source)
  const state = externalSessions(h.owner).get(sessionId)!
  const send = (action: 'pause' | 'resume' | 'refresh' | 'unlink') =>
    operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action, sessionId })
  await send('pause')
  expect(linkAuthorizedGlxSource(h.owner, page, source)).toBe(sessionId)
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
