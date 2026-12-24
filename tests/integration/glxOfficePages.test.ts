// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { renderOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { officeSlidePages, selectedSlides } from '../../src/renderer/glx/glxOfficePlacement'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

it('creates independent editable blank Office documents directly in a GLX without a workspace save dialog', async () => {
  const h = await glxOfficeSession({})
  for (const format of ['docx', 'xlsx', 'pptx', 'xlsx'] as const) {
    await operateGlx(h.host, undefined!, { type: 'insert', documentId: h.documentId, epoch: h.epoch,
      baseRevision: h.session.revision, pageId: 'start', source: { blankOffice: format } })
    const block = h.snapshot().canvas.blocks.at(-1)!
    expect((await h.read(block.path)).inspection?.format).toBe(format)
  }
  const [word, book, slides, second] = h.snapshot().canvas.blocks
  expect(second.path).not.toBe(book.path)
  expect((await h.history('undo')).canvas.blocks).toHaveLength(3)
  await h.edit(word.path, [{ type: 'paragraph', index: 0, text: '活动安排' }])
  await h.edit(book.path, [{ sheet: 'Sheet1', cell: 'A1', value: 42 }])
  const saved = await h.save()
  expect(inspectOfficeContent(saved.files[word.path] as Uint8Array, 'docx')).toMatchObject({ paragraphs: [{ text: '活动安排' }] })
  expect(inspectOfficeContent(saved.files[book.path] as Uint8Array, 'xlsx')).toMatchObject({ sheets: [{ cells: [{ value: 42 }] }] })
  expect(inspectOfficeContent(saved.files[slides.path] as Uint8Array, 'pptx')).toMatchObject({ slides: [{ index: 0 }] })
}, 30000)

it('expands one deck into live slide views, mixes in an HTML page and keeps edits linked through save and reopen', async () => {
  const file = '说明.pptx'
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '通知' }, { title: '周四报名' }, { title: '地点' }] })
  const h = await glxOfficeSession({ [file]: bytes })
  const scope = () => ({ documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision })
  await operateGlx(h.host, undefined!, { type: 'project', ...scope(), operations: [{ op: 'block.place', block: {
    id: 'all', pageId: 'start', path: file, frame: { x: 0, y: 0, w: 1280, h: 720, z: 1 } } }] })
  const { inspection } = await h.read(file)
  if (inspection?.format !== 'pptx') throw new Error('缺少演示文稿')
  const project = h.snapshot()
  const result = officeSlidePages(project, file, 'start', inspection, selectedSlides('1-3', inspection.slides), project.canvas.blocks[0])
  await operateGlx(h.host, undefined!, { type: 'sources', ...scope(), changes: result.sources, operations: result.operations })
  expect(h.snapshot().deck.pages).toHaveLength(3)
  expect(h.snapshot().deck.navigation).toBe('linear')
  const undone = await h.history('undo')
  expect(undone.deck.pages).toHaveLength(1)
  expect(undone.canvas.blocks[0].officeView).toBeUndefined()
  expect(undone.files[result.sources[0].path]).toBeUndefined()
  const expanded = await h.history('redo')
  const slideId = expanded.deck.pages[1].id
  await operateGlx(h.host, undefined!, { type: 'sources', ...scope(), changes: [{ path: 'web.html', after: '<p>报名表</p>' }],
    operations: [{ op: 'page.add', index: 2, page: { id: 'form', title: '网页', path: 'web.html', width: 1280, height: 720 } },
      { op: 'page.move', pageId: slideId, index: 3 }] })
  const slide = inspection.slides[1]
  await h.edit(file, [{ slide: slide.index, part: slide.part, partVersion: slide.partVersion,
    shapeId: slide.shapes.find(s => s.text === '周四报名')!.shapeId, text: '周五报名' }])
  const saved = await h.save()
  expect(saved.deck.pages.map(page => page.id)).toEqual(['start', 'form', expanded.deck.pages[2].id, slideId])
  expect(Object.keys(saved.files).filter(path => path.endsWith('.pptx'))).toEqual([file])
  expect(saved.canvas.blocks.every(b => b.path === file && b.shared)).toBe(true)
  const page = saved.canvas.blocks.find(b => b.pageId === slideId)!
  const data = saved.files[file] as Uint8Array
  const inspectionAfter = inspectOfficeContent(data, 'pptx')
  if (inspectionAfter.format !== 'pptx') throw new Error('缺少演示文稿')
  expect(inspectionAfter.slides[1].shapes.some(s => s.text === '周五报名')).toBe(true)
  expect(page.officeView).toEqual({ format: 'pptx', slidePart: slide.part })
  const view = await renderOffice(file, data, async (_, range) => JSON.stringify(range), page.officeView)
  expect(view).toContain(slide.part)
  expect(view).not.toContain(inspection.slides[0].part)
}, 30000)
