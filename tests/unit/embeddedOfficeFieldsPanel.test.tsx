import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { readCell } from '../../src/shared/workbench/officeCellValue'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { EmbeddedOfficeRequest } from '../../src/shared/workbench/embeddedOffice'
import { editEmbeddedOffice, editOfficeField, insertEmbeddedOffice, inspectFieldWord,
  readEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import * as officePreview from '../../src/renderer/composition/officePreview'
import { EmbeddedOfficeFields, type EmbeddedOfficeFieldsContext } from '../../src/renderer/ui/properties/EmbeddedOfficeFields'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('converts an external field explicitly, binds one occurrence, changes the source and keeps manual edits on disconnect', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  const format = 'docx', text = '实报 23 人，去年 23%。'
  const doc = await applyOfficeContent(undefined, { format, operation: 'create', blocks: [{ type: 'paragraph', text }] })
  const initial = await projectEmbeddedOffice({ format, id: 'notice', bytes: doc.bytes })
  const paragraphId = initial.fieldInfo!.paragraphs[0].id
  const source = { path: '原始/报名.xlsx', sheet: '登记', cell: 'C3', mode: 'live' as const }
  const external = applyOfficeFields(initial.bytes, { type: 'bind', paragraphId, start: text.indexOf('23'), text: '23', value: '23', source })
  let current = await projectEmbeddedOffice({ format, id: 'notice', bytes: external.bytes })
  const first = current.fieldInfo!.fields[0].id
  const workbook = async (id: string): Promise<OfficeDocumentSnapshot> => ({
    bytes: new Uint8Array(), binding: { path: 'glx:' + id, fileVersion: id + '-1', bindingVersion: 1 },
    history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [
      { name: '不公开', state: 'hidden', cells: [] },
      { name: '登记', hiddenRows: [1], cells: [
        { cell: 'A1', value: '隐藏值' }, { cell: 'C3', value: id === 'a' ? 25 : '29%' }, { cell: 'B3', value: .75, display: '75%' },
      ] },
    ] },
  })
  const links: EmbeddedOfficeFieldsContext['links'] = {}
  const apply = vi.fn<EmbeddedOfficeFieldsContext['apply']>(async (change, expectedVersion, workbookVersion) => {
    if (change.type === 'convertMany' || 'target' in change) throw new Error('只需关联一个 Excel 单元格。')
    const id = change.type === 'bind' ? 'second' : change.id
    if (change.type === 'unlink') {
      current = await projectEmbeddedOffice({ id: 'notice', format, bytes: current.bytes, expectedVersion, fieldEdit: change })
      delete links[id]
      return
    }
    const book = await workbook(change.assetId)
    if (book.binding.fileVersion !== workbookVersion || book.inspection.format !== 'xlsx') throw new Error('工作簿版本不符。')
    const value = readCell(book.inspection.sheets, change)
    current = await projectEmbeddedOffice({ id: 'notice', format, bytes: current.bytes, expectedVersion,
      fieldEdit: change.type === 'relink' ? { type: 'convert', id, value }
        : { type: 'bind', id, start: change.start, text: change.text, paragraphId: change.paragraphId, value } })
    links[id] = { assetId: change.assetId, sheet: change.sheet, cell: change.cell }
  })
  const inspect = vi.fn(async () => current)
  render(<EmbeddedOfficeFields context={{ books: [{ name: '报名.xlsx', assetId: 'a' }, { name: '对照.xlsx', assetId: 'b' }],
    links, inspect, workbook, apply }} />)
  expect(inspect).not.toHaveBeenCalled()
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
  const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
  await click('关联内嵌 Excel')
  expect(await screen.findByText(/外部文件 · 原始/)).toBeVisible()
  await click('改用内嵌')
  set('内嵌工作簿', 'a')
  await screen.findByRole('option', { name: '登记' })
  expect(screen.queryByRole('option', { name: '不公开' })).toBeNull()
  set('单元格', 'A1')
  expect(screen.getByRole('button', { name: '改用内嵌工作簿' })).toBeDisabled()
  await click('从表中点选')
  fireEvent.click(screen.getByRole('gridcell', { name: 'B3 75%' }))
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Escape' })
  expect(screen.getByLabelText('单元格')).toHaveValue('A1')
  await click('从表中点选')
  fireEvent.click(screen.getByRole('gridcell', { name: 'C3 25' }))
  await click('使用选区')
  expect(screen.getByLabelText('单元格')).toHaveValue('C3')
  expect(apply).not.toHaveBeenCalled()
  const previous = current.binding.fileVersion
  await click('改用内嵌工作簿')
  expect(await screen.findByText(/工程内 · 报名.xlsx · 登记!C3/)).toBeVisible()
  expect(apply).toHaveBeenCalledWith({ type: 'relink', id: first, assetId: 'a', sheet: '登记', cell: 'C3' }, previous, 'a-1')

  const content = screen.getByLabelText('选取关联文字') as HTMLTextAreaElement
  expect(content.value).toBe('实报 25 人，去年 23%。')
  const start = content.value.lastIndexOf('23')
  content.focus()
  content.setSelectionRange(start, start + 3)
  fireEvent.select(content)
  set('单元格', '$b$3')
  expect(screen.getByText('75%', { selector: 'mark' })).toBeVisible()
  await click('关联所选文字')
  expect(await screen.findByText(/工程内 · 报名.xlsx · 登记!B3/)).toBeVisible()
  expect((screen.getByLabelText('选取关联文字') as HTMLTextAreaElement).value).toBe('实报 25 人，去年 75%。')
  fireEvent.click(screen.getAllByRole('button', { name: '更换来源' })[1])
  set('内嵌工作簿', 'b')
  await screen.findByRole('option', { name: '登记' })
  set('单元格', 'C3')
  await click('更新关联')
  expect(await screen.findByText(/工程内 · 对照.xlsx · 登记!C3/, { selector: 'small' })).toBeVisible()
  expect(screen.getByRole('dialog')).toBeVisible()
  const changed = await applyOfficeContent(current.bytes, { format, operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: '实报 25 人，去年 31%。' }] })
  current = await projectEmbeddedOffice({ id: 'notice', format, bytes: changed.bytes })
  await click('重新读取')
  const warning = await screen.findByText(/这里已手改/)
  const row = within(warning.closest<HTMLElement>('[role=group]')!)
  expect(row.queryByRole('button', { name: '更换来源' })).toBeNull()
  fireEvent.click(row.getByRole('button', { name: '断开' }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: '断开' })).toHaveLength(1))
  expect(screen.getByLabelText('选取关联文字')).toHaveValue('实报 25 人，去年 31%。')
  await click('关闭')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('offers only live, readable fields of the same external workbook and sends one opt-in conversion', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
  const format = 'docx', origin = { path: '春游/报名.xlsx', sheet: '原表', cell: 'C3', mode: 'live' as const }
  const refs = [
    origin, { ...origin, cell: 'F1' }, { ...origin, sheet: '汇总', cell: 'I1' },
    { ...origin, mode: 'manual' as const }, { ...origin, mode: 'pinned' as const, commit: 'f'.repeat(40) },
    { ...origin, path: '去年/报名.xlsx' }, { ...origin, cell: 'C2' }, { ...origin, sheet: '已移除' }, origin,
  ]
  const readings = ['23', '70%', '暂缓', '24', '25', '26', '27', '28', '29']
  const doc = await applyOfficeContent(undefined, { format, operation: 'create',
    blocks: readings.map(text => ({ type: 'paragraph' as const, text })) })
  const initial = await projectEmbeddedOffice({ id: 'word', format, bytes: doc.bytes })
  let bytes = doc.bytes
  for (const [index, source] of refs.entries()) {
    const { id: paragraphId, text } = initial.fieldInfo!.paragraphs[index]
    bytes = applyOfficeFields(bytes, { type: 'bind', paragraphId, start: 0, text, value: text, source }).bytes
  }
  const manual = await applyOfficeContent(bytes, { format, operation: 'edit', edits: [{ type: 'paragraph', index: 8, text: '31' }] })
  let current = await projectEmbeddedOffice({ format, id: 'word', bytes: manual.bytes })
  const { fields, paragraphs } = current.fieldInfo!
  expect(fields[8].conflict).toBe(true)
  const inspection = { format: 'xlsx' as const, sheets: [
    { name: '原表', hiddenRows: [2], cells: [{ cell: 'C3', value: 27 }, { cell: 'F1', value: .75, display: '75%' }, { cell: 'C2', value: 99 }] },
    { name: '汇总', cells: [{ cell: 'I1', value: '成行' }] },
  ] }
  const links: EmbeddedOfficeFieldsContext['links'] = {}
  const apply = vi.fn<EmbeddedOfficeFieldsContext['apply']>(async (change, expectedVersion) => {
    if (change.type !== 'convertMany') throw new Error('应当一次更改全部已确认的字段。')
    const values = Object.fromEntries(change.fields.map(({ id, sheet, cell }) => {
      links[id] = { assetId: change.assetId, sheet, cell }
      return [id, readCell(inspection.sheets, { sheet, cell })]
    }))
    current = await projectEmbeddedOffice({ format, id: 'word', bytes: current.bytes, expectedVersion, fieldEdit: { type: 'convertMany', values } })
  })
  render(<EmbeddedOfficeFields context={{ books: [{ name: '报名.xlsx', assetId: 'book' }], links, inspect: async () => current,
    workbook: async () => ({ bytes: new Uint8Array(), binding: { path: 'glx:book', fileVersion: 'sheet-v1', bindingVersion: 1 },
      history: { entries: [], undoDepth: 0, redoDepth: 0 }, inspection }), apply }} />)
  fireEvent.click(screen.getByRole('button', { name: '关联内嵌 Excel' }))
  fireEvent.click((await screen.findAllByRole('button', { name: '改用内嵌' }))[0])
  const together = () => screen.getByRole('checkbox', { name: /同一来源的 3 处实时关联/ })
  expect(together()).not.toBeChecked()
  fireEvent.click(together())
  const preview = screen.getByRole('region', { name: '将改用内嵌工作簿的字段' })
  expect(preview).toHaveTextContent(paragraphs[2].label)
  expect(preview).toHaveTextContent('汇总!I1')
  expect(preview).toHaveTextContent('暂缓 → 成行')
  expect(preview).toHaveTextContent('70% → 75%')
  fireEvent.change(screen.getByLabelText('单元格'), { target: { value: 'F1' } })
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByRole('button', { name: '改用内嵌工作簿' })).toBeEnabled()
  fireEvent.change(screen.getByLabelText('单元格'), { target: { value: 'C3' } })
  expect(together()).not.toBeChecked()
  fireEvent.click(together())
  const version = current.binding.fileVersion
  fireEvent.click(screen.getByRole('button', { name: '将 3 处改用内嵌' }))
  await screen.findByText(/已将 3 处实时关联改用内嵌 Excel/)
  expect(apply).toHaveBeenCalledOnce()
  expect(apply).toHaveBeenCalledWith({ type: 'convertMany', assetId: 'book',
    fields: fields.slice(0, 3).map(({ id }, i) => ({ id, sheet: refs[i].sheet, cell: refs[i].cell })) }, version, 'sheet-v1')
  expect(current.fieldInfo!.fields.filter(field => field.source)).toHaveLength(6)
  expect(current.fieldInfo!.fields[8]).toMatchObject({ conflict: true, value: '31' })
})

it('shows a PPT reference to a Word title without guessing an Excel address', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
  const format = 'pptx', text = '春游安排'
  const ppt = await applyOfficeContent(undefined, { format, operation: 'create', slides: [{ title: text }] })
  const initial = await projectEmbeddedOffice({ format, id: 'slides', bytes: ppt.bytes })
  const paragraphId = initial.fieldInfo!.paragraphs.find(p => p.text === text)!.id
  const external = applyOfficeFields(initial.bytes, { type: 'bind', paragraphId, start: 0, text, value: text,
    source: { kind: 'docx', path: '说明.docx', mode: 'live', target: { kind: 'title' } } })
  const snapshot = await projectEmbeddedOffice({ format, id: 'slides', bytes: external.bytes })
  render(<EmbeddedOfficeFields context={{ books: [{ name: '报名.xlsx', assetId: 'a' }], links: {}, inspect: async () => snapshot,
    workbook: async () => ({ bytes: new Uint8Array(), binding: { path: 'glx:book', fileVersion: 'v1', bindingVersion: 1 },
      history: { entries: [], undoDepth: 0, redoDepth: 0 }, inspection: { format: 'xlsx', sheets: [
        { name: '原表', cells: [{ cell: 'C3', value: '春游安排' }] },
      ] } }), apply: vi.fn() }} />)
  fireEvent.click(screen.getByRole('button', { name: '关联内嵌 Excel' }))
  expect(await screen.findByText(/说明.docx · 文档主标题/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '改用内嵌' }))
  expect(screen.getByLabelText('单元格')).toHaveValue('')
  expect(screen.getByRole('button', { name: '改用内嵌工作簿' })).toBeDisabled()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('previews a Word title and a whole linked paragraph in PPT, then keeps a manual change when detached', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
  vi.stubGlobal('desktopAPI', { embeddedOffice: (input: EmbeddedOfficeRequest) =>
    projectEmbeddedOffice({ ...input, bytes: input.bytes && Uint8Array.from(input.bytes) }) })
  const preview = vi.spyOn(officePreview, 'buildEmbeddedOfficeHtml').mockResolvedValue('<p>预览</p>')
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel } = h
  try {
    const title = '旧通知 · 待填 · 待填'
    const [doc, deck] = await Promise.all([
      applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
        { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '本周暂缓。' },
      ] }),
      applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '封面' }, { title }] }),
    ])
    const word = await projectEmbeddedOffice({ id: 'word', format: 'docx', bytes: doc.bytes,
      fieldEdit: { type: 'bind', id: 'decision', start: 2, text: '暂缓', value: '暂缓', paragraphId: 'p1' } })
    const ppt = await projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: deck.bytes })
    if (ppt.inspection.format !== 'pptx') throw new Error('需要 PPT')
    const slidePart = ppt.inspection.slides[1].part
    const paragraphId = ppt.fieldInfo!.paragraphs.find(p => p.text === title)!.id
    const external = applyOfficeFields(deck.bytes, { type: 'bind', paragraphId, start: 0, text: '旧通知', value: '旧通知',
      source: { kind: 'docx', path: '原始/旧通知.docx', mode: 'live', target: { kind: 'title' } } })
    const wordId = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx', bytes: word.bytes })
    const pptId = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'pptx', bytes: external.bytes,
      range: { format: 'pptx', slidePart } })
    const asset = (id: string) => h.model().project.assets[h.model().project.instances[id].authoring!.officeView!.assetId]
    const assetId = asset(wordId).id, inspect = () => readEmbeddedOffice(kernel, pptId)
    const apply = vi.fn<EmbeddedOfficeFieldsContext['apply']>((change, expected, source) =>
      editOfficeField(kernel, kernel.captureTarget(), pptId, change, expected, source))
    const workbook = vi.fn()
    render(<EmbeddedOfficeFields context={{
      books: [{ assetId: 'a', name: '甲.xlsx' }, { assetId: 'b', name: '乙.xlsx' }],
      workbook, inspect, apply, slidePart, get links() { return asset(pptId).officeCells ?? {} },
      word: { documents: [{ assetId, name: '本周.docx' }], inspect: id => inspectFieldWord(kernel.captureTarget(), id) },
    }} />)
    const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
    await click('关联内嵌 Excel 或 Word')
    expect(await screen.findByLabelText('选取关联文字')).toHaveValue(title)
    expect(screen.getByRole('button', { name: 'Excel 单元格' })).toHaveAttribute('aria-pressed', 'true')
    await click('改用内嵌')
    expect(screen.getByRole('button', { name: 'Word 文字' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText('春游通知', { selector: 'mark' })).toBeVisible()
    expect(screen.getByText('旧通知', { selector: 'mark' })).toBeVisible()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(apply).not.toHaveBeenCalled()
    await click('改用内嵌 Word')
    await screen.findByText('工程内 · 本周.docx · 文档主标题')
    expect(apply).toHaveBeenCalledWith({ type: 'relinkWord', id: external.inspection.fields[0].id, assetId,
      target: { kind: 'title' } }, expect.any(String), word.binding.fileVersion)
    const paragraph = screen.getByLabelText('选取关联文字') as HTMLTextAreaElement
    expect(paragraph.value).toBe('春游通知 · 待填 · 待填')
    const start = paragraph.value.lastIndexOf('待填')
    paragraph.focus()
    paragraph.setSelectionRange(start, start + 2)
    fireEvent.select(paragraph)
    await click('Excel 单元格')
    expect(screen.getByRole('button', { name: '关联所选文字' })).toBeDisabled()
    await click('Word 文字')
    await screen.findByRole('option', { name: /内嵌 Excel 字段所在段/ })
    fireEvent.change(screen.getByLabelText('来源文字'), { target: { value: 'field:decision' } })
    expect(screen.getByText('本周暂缓。', { selector: 'mark' })).toBeVisible()
    await click('关联所选文字')
    await screen.findByText('工程内 · 本周.docx · 关联字段所在段落')
    expect(screen.getByLabelText('选取关联文字')).toHaveValue('春游通知 · 待填 · 本周暂缓。')
    expect(apply).toHaveBeenLastCalledWith({ type: 'bindWord', paragraphId, start, text: '待填', assetId,
      target: { kind: 'field', id: 'decision' } }, expect.any(String), word.binding.fileVersion)
    expect(workbook).not.toHaveBeenCalled()
    const edited = '春游通知 · 待填 · 另行通知。'
    await editEmbeddedOffice(kernel, pptId, (await inspect()).binding,
      { format: 'pptx', edits: [{ type: 'text', slide: 1, shape: 'title', text: edited }] })
    await click('重新读取')
    const conflict = within((await screen.findByText(/这里已手改/)).closest<HTMLElement>('[role=group]')!)
    expect(conflict.queryByRole('button', { name: '更换来源' })).toBeNull()
    fireEvent.click(conflict.getByRole('button', { name: '断开' }))
    await screen.findByText('已断开，保留当前文字。')
    expect(screen.getByLabelText('选取关联文字')).toHaveValue(edited)
    expect(Object.values(asset(pptId).officeCells!)).toEqual([{ assetId, target: { kind: 'title' } }])
  } finally { preview.mockRestore(); vi.unstubAllGlobals(); h.bridge.dispose() }
})
