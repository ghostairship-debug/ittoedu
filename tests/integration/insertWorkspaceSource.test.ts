// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { packDesign, unpackDesign } from '../../src/renderer/workbench/studio/designArchive'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

it('embeds each authorized Office original in one centered, undoable step and edits only its project copy', async () => {
  const [workbook, doc, slides] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[41]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '周五' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '出发' }] }),
  ])
  const h = await glxOfficeSession({})
  const place = () => ({ pageId: 'start', epoch: h.epoch, baseRevision: h.session.revision })
  for (const { format, bytes } of [workbook, doc, slides]) {
    const name = '行程.' + format, filename = join(h.root, name)
    await writeFile(filename, bytes)
    const before = h.owner.read(), stale = place()
    const authorize = vi.fn(async (file: string) => file)
    await insertGlxOriginal(h.host, h.owner, { path: filename }, place(), authorize)
    expect(authorize).toHaveBeenCalledWith(filename)
    const project = h.snapshot(), page = project.deck.pages[0]
    const { frame, path } = project.canvas.blocks.at(-1)!
    expect(frame.x + frame.w / 2).toBe(page.width / 2)
    expect(frame.y + frame.h / 2).toBe(page.height / 2)
    expect(path.endsWith('/' + name)).toBe(true)
    expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
    expect(h.bytes(path)).toEqual(new Uint8Array(bytes))
    expect((await h.history('undo')).files[path]).toBeUndefined()
    await h.history('redo')
    const { inspection, binding } = await h.read(path)
    if (!inspection) throw Error('原件未返回可编辑内容')
    if (inspection.format === 'xlsx') await h.edit(path, [{ sheet: '报名', cell: 'A1', value: 42 }])
    else if (inspection.format === 'docx') await h.edit(path, [{ type: 'paragraph', index: 0, text: '周六' }])
    else {
      const shape = inspection.slides[0].shapes.find(s => s.text === '出发')!
      await h.edit(path, [{ slide: 0, shapeId: shape.shapeId, text: '集合' }])
    }
    expect((await h.read(path)).binding.fileVersion).not.toBe(binding.fileVersion)
    expect(await readFile(filename)).toEqual(Buffer.from(bytes))
    const depth = h.owner.read().undoDepth
    await expect(insertGlxOriginal(h.host, h.owner, { path: filename }, stale, authorize)).rejects.toThrow(/已改变/)
    await expect(insertGlxOriginal(h.host, h.owner, { path: filename }, place(),
      async () => { throw new Error('未授权') })).rejects.toThrow('未授权')
    expect(h.owner.read().undoDepth).toBe(depth)
  }
  const saved = await h.save()
  for (const { path } of saved.canvas.blocks) {
    const data = inspectOfficeContent(saved.files[path] as Uint8Array, path.split('.').at(-1) as 'docx' | 'xlsx' | 'pptx')
    if (data.format === 'docx') expect(data.paragraphs[0].text).toBe('周六')
    if (data.format === 'xlsx') expect(data.sheets[0].cells.find(c => c.cell === 'A1')?.value).toBe(42)
    if (data.format === 'pptx') expect(data.slides[0].shapes.some(s => s.text === '集合')).toBe(true)
  }
}, 20000)

it('preserves layer identities when reopening a design and assigns fresh ones to ordinary copies', async () => {
  const board = { ...newDesign(), layers: [newLayer('text', { text: '集合' })] }
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }, null, 2))
  const file = new Blob([bytes])
  const reopened = await unpackDesign(file, { preserveIds: true })
  expect(reopened.layers[0].id).toBe(board.layers[0].id)
  expect(reopened.layers[0].text).toBe('集合')
  const first = await unpackDesign(file)
  const second = await unpackDesign(new Blob([await packDesign(reopened)]))
  expect(new Set([first, second, reopened].map(doc => doc.layers[0].id)).size).toBe(3)
})
