// @vitest-environment node
import { dialog, type BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import type { GlxAction } from '../../src/shared/workbench/glxDesktop'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block } from '../helpers/glxProgramSession'

vi.mock('electron', () => ({ app: {}, dialog: { showOpenDialog: vi.fn() } }))

const files = { 'A.html': '<p>原来</p>', 'B.html': '<p>原来</p>', 'style.css': '' }
const edit = { path: 'A.html', before: files['A.html'], after: '<p>现在</p>' }
const insert = { path: 'files/标题.html', after: '<h1>标题</h1>' }

async function openProject() {
  const h = await glxOfficeSession(files)
  const change = (batch: Omit<Extract<GlxAction, { type: 'sources' }>, 'type'>, baseRevision = h.session.revision) =>
    operateGlx(h.host, {} as BrowserWindow, {
      type: 'sources', documentId: h.documentId, epoch: h.epoch, baseRevision, ...batch,
    })
  return { ...h, change }
}

it('distinguishes a missing project from an existing file with an invalid GLX header', async () => {
  const h = await openProject()
  const path = join(h.root, '湖岸观察.glx')
  const open = () => operateGlx(h.host, {} as BrowserWindow, { type: 'open', path })
  await expect(open()).rejects.toMatchObject({ message: expect.stringContaining('原位置找不到'), suggestion: expect.stringContaining('打开文件') })
  await writeFile(path, '损坏的工程')
  await expect(open()).rejects.toThrow('不是可识别的 GLX')
})

it('honors the desktop choice to insert independent sections as one page', async () => {
  const h = await openProject()
  const input = join(h.root, '笔记.html')
  const html = '<section><h1>山</h1></section><section><h1>河</h1></section>'
  await writeFile(input, html)
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [input] })
  const pageId = h.snapshot().deck.pages[0].id
  await operateGlx(h.host, {} as BrowserWindow, {
    type: 'add-page', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    pageId, importFile: true, keepTogether: true,
  })
  const { deck, files } = h.snapshot()
  expect(deck.pages).toHaveLength(2)
  expect(files[deck.pages[1].path]).toContain(html)
})

it('edits several originals and places a new HTML file in one undoable desktop change', async () => {
  const h = await openProject()
  const before = h.snapshot()
  const changes = [edit, { ...edit, path: 'B.html' }, { path: 'style.css', before: '', after: 'p{color:red}' }, insert]
  const result = await h.change({ changes, operations: [{ op: 'block.place', block: block('title', insert.path) }] })
  expect(result).toMatchObject({ undoDepth: 1, revision: h.initial.revision + 1 })
  const after = h.snapshot()
  for (const { path, after: expected } of changes) expect(after.files[path]).toBe(expected)
  expect(after.canvas.blocks).toMatchObject([{ id: 'title', path: insert.path }])
  await expect(h.change({ changes: [insert] }, h.initial.revision)).rejects.toThrow('工程已更新')
  expect(await h.history('undo')).toEqual(before)
  expect(await h.history('redo')).toEqual(after)
  expect(await h.save()).toEqual(after)
})

it('discards the whole batch on a mismatched source, overwrite, invalid file or missing placement', async () => {
  const h = await openProject()
  const before = h.snapshot()
  await expect(h.change({ changes: [edit, { path: 'B.html', before: '旧值', after: '' }] })).rejects.toThrow('B.html')
  await expect(h.change({ changes: [edit, { path: 'style.css', after: 'p{}' }] })).rejects.toThrow('同名原件')
  await expect(h.change({ changes: [edit, { path: 'files/照片.png', after: '' }] })).rejects.toThrow('文本形式')
  await expect(h.change({ changes: [edit, insert], operations: [
    { op: 'block.place', block: block('title', insert.path, 'missing') },
  ] })).rejects.toThrow('missing')
  expect(h.snapshot()).toEqual(before)
  expect(h.owner.read()).toMatchObject({ revision: h.initial.revision, undoDepth: 0 })
})
