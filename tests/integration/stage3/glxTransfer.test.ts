// @vitest-environment node
import { copyFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { projectDelivery } from '../../../src/core/v2/glxDeliveryScope'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { importGlxMedia } from '../../../src/main/workbench/glx/GlxInsert'
import { operateGlxExternal } from '../../../src/main/workbench/glx/GlxExternal'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { GlxExternalCommand } from '../../../src/shared/workbench/glxExternal'
import { transferGlx } from '../../../src/main/workbench/glx/GlxTransfer'
import { desktopGlxMedia } from '../../../src/main/workbench/media/GlxMediaRangeProtocol'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { glxOfficeSession, projectModel, roster, workbook } from '../../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

type Draft = Awaited<ReturnType<typeof glxOfficeSession>>
const scope = (draft: Draft) => ({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.session.revision })
const block = (id: string, path: string, x: number) => ({
  id, path, name: id, pageId: 'start', shared: true, groupId: 'scene', frame: { x, y: 10, w: 100, h: 70, z: x },
})

it('transfers the group, drop target, program dependencies and streamed WebM in one history entry that survives source close', async () => {
  const card = 'parts/card.html'
  const source = await glxOfficeSession({
    'page.html': '<p>不复制本页</p>',
    [card]: '<img src="../assets/pic.svg"><script type="module" src="./draw.js"></script>',
    'parts/draw.js': 'import { title } from "./labels.js";document.title = title',
    'parts/labels.js': 'export const title = "播放说明"',
    'assets/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/>',
    'assets/unrelated.js': 'alert("未选择")',
    'tracks/sub.vtt': 'WEBVTT\n\n00:00:00.300 --> 00:00:00.700\n演示字幕\n',
  })
  const destination = await glxOfficeSession({ 'index.html': '<p>目标</p>', [card]: '<p>目标原有同名文件</p>' })
  const local = join(source.root, 'motion.webm')
  await copyFile(resolve('tests/fixtures/r18CommonTasks/materials/motion.webm'), local)
  await importGlxMedia(source.owner, local, { ...scope(source), pageId: 'start' })
  const staged = source.snapshot(), video = staged.canvas.blocks[0]
  Object.assign(video, { groupId: 'scene', captions: 'tracks/sub.vtt', name: 'video', clip: { start: .2, end: 1 } })
  staged.canvas.blocks.push(block('card', card, 5),
    { ...block('grip', 'assets/pic.svg', 55), anchorId: 'card',
      onClick: { trigger: 'drop', dropBlockId: 'box', pageId: 'start' } },
    block('box', 'assets/pic.svg', 235))
  await source.session.commit(staged, source.session.revision)
  const original = source.snapshot(), before = destination.snapshot()
  const snapshot = await transferGlx(source.owner, destination.owner, scope(destination), {
    source: { ...scope(source), pageId: 'start', blockIds: [video.id, 'card', 'grip'] },
    pageId: 'start', point: { x: 25, y: 45 }, redirects: { start: 'start' },
  })
  expect(snapshot.undoDepth).toBe(1)
  expect(source.snapshot()).toEqual(original)
  await closeTestDocuments(source.host)
  await unlink(local)
  expect(await destination.history('undo')).toEqual(before)
  const restored = await destination.history('redo')
  const importedVideo = restored.canvas.blocks.find(b => b.name === 'video')!
  expect(importedVideo.path).not.toBe(video.path)
  expect(restored.manifest.media).toEqual([importedVideo.path])
  expect(restored.files[importedVideo.path]).toBeUndefined()

  const file = join(destination.root, '独立副本.glx')
  await destination.host.saveGlx(destination.documentId, file)
  await closeTestDocuments(destination.host)
  const reopened = await destination.host.open(file)
  const cold = modelToProjectData(reopened.model)
  const { blocks } = cold.canvas
  expect(blocks).toHaveLength(4)
  expect(new Set(blocks.map(b => b.groupId)).size).toBe(1)
  expect(blocks[0].groupId).toBeTruthy()
  const get = (name: string) => blocks.find(b => b.name === name)!
  const program = get('card')
  expect(program.frame).toMatchObject({ x: 25, y: 45 })
  expect(get('grip')).toMatchObject({ anchorId: program.id,
    onClick: { trigger: 'drop', dropBlockId: get('box').id, pageId: 'start' } })
  expect(get('box').id).not.toBe('box')
  const folder = program.path.slice(0, -card.length)
  expect(cold.files[card]).toContain('目标原有同名文件')
  expect(cold.files[program.path]).toContain('../assets/pic.svg')
  expect(cold.files[folder + 'parts/labels.js']).toContain('播放说明')
  expect(cold.files[folder + 'assets/unrelated.js']).toBeUndefined()
  expect(cold.files[get('video').captions!]).toContain('演示字幕')
  expect(get('video').clip).toEqual({ start: .2, end: 1 })
  const reader = destination.host.registry.get(reopened.documentId)
  const url = desktopGlxMedia.previewUrl(reader, get('video').path)
  const response = await desktopGlxMedia.handle(new Request(url, { headers: { Range: 'bytes=20-99' } }))
  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Type')).toBe('video/webm')
  expect((await response.arrayBuffer()).byteLength).toBe(80)
  const offline = await compileDelivery(cold, { media: () => ({ url: 'movie.webm', mime: 'video/webm' }) })
  expect(offline.html).toContain('movie.webm')
  expect(offline.html).toContain('data:text/vtt')
  expect(offline.html).not.toContain('目标原有同名文件')
}, 20000)

it('lets a copied HTML reading follow only the copied workbook while a value-only transfer stays independent', async () => {
  const card = 'card.html', path = 'roster.xlsx', sheet = '原表'
  const source = await glxOfficeSession({
    'index.html': '<p>作者</p>', [path]: await roster(),
    [card]: '<output></output><script>document.querySelector("output").textContent=window.workbook.sheet("原表").cell("B2")</script>',
  }, { links: [], publicCells: [{ path, sheet, cells: ['B2'], pages: [card] }] })
  const data = source.snapshot()
  data.canvas.blocks.push(block('card', card, 10))
  await source.session.commit(data, source.session.revision)
  const destination = await glxOfficeSession({ 'index.html': '<p>目标</p>' })
  const copy = (includeBooks: boolean) => transferGlx(source.owner, destination.owner, scope(destination), {
    source: { ...scope(source), pageId: 'start', blockIds: ['card'] }, pageId: 'start', includeBooks,
  })
  await copy(false)
  expect(Object.keys(destination.snapshot().files).some(f => f.endsWith('.xlsx'))).toBe(false)
  await copy(true)
  await closeTestDocuments(source.host)
  const paths = Object.keys(destination.snapshot().files).filter(f => f.endsWith('.xlsx'))
  expect(paths).toHaveLength(1)
  await destination.edit(paths[0], [{ sheet, cell: 'B2', value: 73 }])
  const cold = await destination.save()
  const values: string[] = []
  for (const { path: programPath } of cold.canvas.blocks) {
    const single = projectDelivery(cold, { programPath })
    const { html } = await compileDelivery(single, { workbook })
    const { window } = new JSDOM(html, { runScripts: 'dangerously' })
    try {
      values.push(window.document.querySelector('output')!.textContent!)
      expect(() => window.workbook.sheet(sheet).cell('B3')).toThrow()
    } finally { window.close() }
  }
  expect(values).toEqual(['42', '73'])
}, 20000)

it('copies an unplaced Word and its workbook only on request and keeps the imported slide linked', async () => {
  const word = await applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '待定人' }] })
  const slide = await applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '待填' }] })
  const source = await glxOfficeSession({ '原件.xlsx': await roster(), '通知.docx': word.bytes, '投影.pptx': slide.bytes })
  const count = await source.bind('通知.docx', '待定', { path: '原件.xlsx', sheet: '原表', cell: 'B2', mode: 'live' })
  await source.bind('投影.pptx', '待填', { kind: 'docx', path: '通知.docx', target: { kind: 'field', id: count.id }, mode: 'live' })
  const current = source.snapshot()
  current.canvas.blocks.push(block('slide', '投影.pptx', 10))
  await source.session.commit(current, source.session.revision)
  const destination = await glxOfficeSession({ 'index.html': '<p>目标</p>' })
  const copy = (includeBooks: boolean) => transferGlx(source.owner, destination.owner, scope(destination), {
    source: { ...scope(source), pageId: 'start', blockIds: ['slide'] }, pageId: 'start', includeBooks,
  })
  await copy(false)
  expect(Object.keys(destination.snapshot().files).filter(path => /\.(xlsx|docx)$/.test(path))).toEqual([])
  await copy(true)
  await closeTestDocuments(source.host)
  const book = Object.keys(destination.snapshot().files).find(path => path.endsWith('原件.xlsx'))!
  await destination.edit(book, [{ sheet: '原表', cell: 'B2', value: 73 }])
  const saved = await destination.save()
  expect(saved.canvas.blocks.map(({ path }) => {
    const deck = inspectOfficeContent(saved.files[path] as Uint8Array, 'pptx')
    if (deck.format !== 'pptx') throw new Error('需要 PPT 视图')
    return deck.slides[0].shapes.find(shape => shape.text)?.text
  })).toEqual(['42人', '73人'])
}, 30000)

it('reviews a copied original on request, preserving local edits and adapting new relative dependencies', async () => {
  const h = await glxOfficeSession({ 'index.html': '<p>目标</p>' })
  const text = '<h1>甲</h1>\n<p style="color:red">文字</p>'
  const init = await h.host.createGlx(projectModel({ 'page.html': '<p>来源</p>', 'card.html': text }))
  const owner = h.host.registry.get(init.documentId)
  const upstream = createGlxProjectSession(owner, { actor: 'human' })
  const before = upstream.snapshot()
  before.canvas.blocks.push(block('card', 'card.html', 5))
  await upstream.commit(before, upstream.revision)
  await transferGlx(owner, h.owner, scope(h), {
    source: { documentId: init.documentId, epoch: init.epoch, baseRevision: upstream.revision, pageId: 'start', blockIds: ['card'] },
    pageId: 'start',
  })
  const send = (command: GlxExternalCommand) => operateGlxExternal(null!, h.host, h.owner, h.owner.read(), command)
  const sessionId = (await send({ action: 'inspect' })).sessions.find(s => s.material)!.sessionId
  const data = h.snapshot(), path = data.canvas.blocks[0].path
  data.files[path] = text.replace('red', 'blue')
  await h.session.commit(data, h.session.revision)
  const changed = upstream.snapshot()
  changed.files['card.html'] = text.replace('甲', '更新后的标题') + '\n<img src="banner.svg">'
  changed.files['banner.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"/>'
  await upstream.commit(changed, upstream.revision)
  const r = await send({ action: 'refresh', sessionId })
  expect(r.review!.items.map(i => i.path)).toContain(path)
  expect(h.snapshot().files[path]).toBe(data.files[path])
  await send({ action: 'apply', reviewId: r.review!.reviewId, decisions: [] })
  expect(h.snapshot().files[path]).toBe(changed.files['card.html'].replace('red', 'blue'))
  expect(h.snapshot().files[path.replace('card.html', 'banner.svg')]).toBe(changed.files['banner.svg'])
  expect((await send({ action: 'refresh', sessionId })).review).toBeUndefined()
  expect(await h.history('undo')).toEqual(data)
})

