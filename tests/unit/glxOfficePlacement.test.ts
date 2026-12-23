// @vitest-environment node
import { expect, it } from 'vitest'
import { prepareProjectEdit, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { renderOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { officePlacement, selectedSlides, type OfficeRange } from '../../src/renderer/glx/glxOfficePlacement'
import { glxOfficeSession, roster } from '../helpers/glxOfficeSession'

it.each([true, false])('adds the range on the invoking page, leaving the existing placement intact (shared=%s)', async shared => {
  const path = '名单.xlsx'
  const h = await glxOfficeSession({ [path]: await roster(), 'other.html': '<p>参会名单</p>' })
  const pageId = h.snapshot().deck.pages[0].id
  const apply = async (operations: ProjectEditInput['operations']) => {
    const expectedRevision = h.session.revision
    const { next } = prepareProjectEdit(h.snapshot(), expectedRevision, { operations, expectedRevision, operationId: crypto.randomUUID() })
    await h.session.commit(next, expectedRevision)
  }
  await apply([
    { op: 'page.add', page: { id: 'other', title: '简报', path: 'other.html', width: 1280, height: 720 } },
    { op: 'block.place', block: { id: 'full', path, pageId, shared, frame: { x: 10, y: 20, w: 400, h: 300, z: 1 } } },
  ])
  const [original] = h.snapshot().canvas.blocks
  const view: OfficeRange = { format: 'xlsx', sheet: '原表', range: 'B2:B3' }
  const add = officePlacement(h.snapshot(), path, 'other', undefined, original, [view], 'add')
  expect(add.pageId).toBe('other')
  await apply(add.operations)
  const [whole, placed] = h.snapshot().canvas.blocks
  expect(whole).toEqual(original)
  expect(placed).toMatchObject({ id: add.ids[0], pageId: 'other', shared, officeView: view })
  expect(placed.path === path).toBe(shared)
  expect((await h.history('undo')).canvas.blocks).toEqual([original])
  const replace = officePlacement(h.snapshot(), path, 'other', undefined, original, [view], 'replace')
  expect(replace.pageId).toBe(pageId)
  await apply(replace.operations)
  expect(h.snapshot().canvas.blocks).toEqual([{ ...original, officeView: view }])
})

it('places two cropped views of one workbook and restores the full view in place without changing its frame', async () => {
  const path = '名单.xlsx', bytes = await roster()
  const h = await glxOfficeSession({ [path]: bytes })
  const pageId = h.snapshot().deck.pages[0].id
  const ranges: OfficeRange[] = ['A1:A2', 'B2:B3'].map(range => ({ format: 'xlsx', sheet: '原表', range }))
  function apply(operations: ProjectEditInput['operations']) {
    const expectedRevision = h.session.revision
    const { next } = prepareProjectEdit(h.snapshot(), expectedRevision, { operations, expectedRevision, operationId: crypto.randomUUID() })
    return h.session.commit(next, expectedRevision)
  }
  await apply(officePlacement(h.snapshot(), path, pageId, undefined, undefined, ranges, 'add').operations)
  const [first, second] = h.snapshot().canvas.blocks
  expect(first).toMatchObject({ path, shared: true, officeView: ranges[0] })
  expect(second).toMatchObject({ path, shared: true, officeView: ranges[1] })
  const html = await renderOffice(path, bytes, undefined, second.officeView)
  expect(html).toContain('<meta name="glx-office-index" content="1">')
  expect(html).toContain('data-cell="B2">42')
  expect(html).toContain('data-cell="B3">43')
  expect(html).not.toMatch(/说明|甲|乙|人数/)
  await apply(officePlacement(h.snapshot(), path, pageId, undefined, first, [], 'whole').operations)
  const whole = h.snapshot().canvas.blocks[0]
  expect(whole).toMatchObject({ id: first.id, frame: first.frame })
  expect(whole.officeView).toBeUndefined()
  expect(await renderOffice(path, bytes, undefined, whole.officeView)).toContain('data-office-index="1"')
  expect((await h.history('undo')).canvas.blocks).toEqual([first, second])
  expect((await h.save()).canvas.blocks).toEqual([first, second])
})

it('keeps a Word excerpt on the same paragraph through an insertion, undo and redo', async () => {
  const path = '消息.docx'
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: '周五' }, { type: 'paragraph', text: '社区义卖' }] })
  const h = await glxOfficeSession({ [path]: doc.bytes })
  const project = h.snapshot(), pageId = project.deck.pages[0].id
  const view: OfficeRange = { format: 'docx', firstParagraph: 1, lastParagraph: 1 }
  const { operations } = officePlacement(project, path, pageId, undefined, undefined, [view], 'add')
  const expectedRevision = h.session.revision
  const { next } = prepareProjectEdit(project, expectedRevision, { operations, expectedRevision, operationId: crypto.randomUUID() })
  await h.session.commit(next, expectedRevision)
  await h.edit(path, [{ type: 'insertParagraph', after: 0, text: '午后两点' }])
  const moved = h.snapshot().canvas.blocks[0].officeView
  expect(moved).toEqual({ format: 'docx', firstParagraph: 2, lastParagraph: 2 })
  const scope = await renderOffice(path, h.bytes(path), async (_, range) => JSON.stringify(range), moved)
  expect(JSON.parse(scope)).toMatchObject({ start: 3, end: 3 })
  expect((await h.history('undo')).canvas.blocks[0].officeView).toEqual(view)
  expect((await h.history('redo')).canvas.blocks[0].officeView).toEqual(moved)
})

it('retains original slide identity, author order and the absolute index of an isolated slide', async () => {
  const path = '简报.pptx'
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '报名' }, { title: '行程安排' }] })
  const h = await glxOfficeSession({ [path]: bytes })
  const { inspection } = await h.read(path)
  if (inspection?.format !== 'pptx') throw new Error('缺少演示文稿')
  const selected = selectedSlides('2、1-2', inspection.slides)
  expect(selected.map(v => v.format === 'pptx' && v.slidePart)).toEqual([inspection.slides[1].part, inspection.slides[0].part])
  const html = await renderOffice(path, bytes, async (_, view) => JSON.stringify(view), selected[0])
  expect(html).toContain('name="glx-office-index" content="1"')
  expect(html).toContain(inspection.slides[1].part)
  expect(html).not.toContain(inspection.slides[0].part)
  expect(() => selectedSlides('9999', inspection.slides)).toThrow('请选择存在的幻灯片')
})
