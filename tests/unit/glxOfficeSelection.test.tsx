// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContentOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import { OfficeSelectionHost, OfficeSelectionTools } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('requires a shared write choice even for an unlocked Office card and honors an explicit placement override', async () => {
  onTestFinished(() => { cleanup(); vi.restoreAllMocks() })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, 100, 360, 220))
  const open = vi.spyOn(elementCards, 'openOffice')
  const path = '登记.xlsx', binding = { path, fileVersion: 'original', bindingVersion: 1 }
  const choose = vi.fn(async (): Promise<'one' | 'all' | undefined> => undefined)
  const prepare = vi.fn(async () => ({ documentId: 'deck', epoch: 'epoch', revision: 4, binding }))
  render(<OfficeSelectionHost.Provider value={{ path, prepare: async () => true,
    project: { binding, choose, prepare, blockId: 'table', usage: 2 } }}>
    <div id="shared-office" />
    <OfficeSelectionTools active selectionKey="B2" viewport={() => document.getElementById('shared-office')}
      measure={() => new DOMRect(110, 120, 90, 30)} selection={{ scope: 'range', label: '原表!B2',
        focus: { sheet: '原表', range: 'B2' }, editScope: { format: 'xlsx', sheet: '原表', range: 'B2' } }} />
  </OfficeSelectionHost.Provider>)
  fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
  const capture = open.mock.calls[0]![1]
  await expect(capture(false)).rejects.toThrow('请选择修改范围')
  expect(prepare).not.toHaveBeenCalled()
  choose.mockResolvedValue('all')
  expect((await capture(false)).fileContext.officeCard?.separateBlockId).toBeUndefined()
  fireEvent.change(screen.getByLabelText('原件修改范围'), { target: { value: 'one' } })
  expect((await capture(false)).fileContext.officeCard).toMatchObject({ separateBlockId: 'table', restrictToSelection: false })
  expect(choose).toHaveBeenCalledTimes(2)
})

it('opens the exact slide part and inserts the requested order into the page rail, leaving the original placement alone', async () => {
  const browserArray = globalThis.Uint8Array
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  onTestFinished(() => { cleanup(); globalThis.Uint8Array = browserArray })
  const path = '活动.pptx'
  const { bytes } = await applyOfficeContentOffThread(undefined, { operation: 'create', format: 'pptx',
    slides: [{ title: '首页' }, { title: '时间' }, { title: '地点' }] })
  const h = await glxOfficeSession({ [path]: bytes })
  const data = await h.read(path)
  if (data.inspection?.format !== 'pptx') throw new Error('需要演示文稿')
  const slides = data.inspection.slides
  const project = h.snapshot(), pageId = project.deck.pages[0].id
  const block = { id: 'detail', pageId, path, shared: true, frame: { x: 20, y: 30, w: 480, h: 270, z: 2 },
    officeView: { format: 'pptx' as const, slidePart: slides[1].part } }
  project.canvas.blocks.push(block)
  const onPlace = vi.fn(async () => {})
  render(<GlxOfficeEditor path={path} project={project} pageId={pageId} placement={block} point={{ x: 0, y: 0, page: 0 }}
    onClose={() => {}} onPlace={onPlace} revision={h.session.revision}
    inspect={async () => ({ ...data, bytes: undefined })} edit={async () => { throw new Error('没有原件改动') }} />)
  expect(await screen.findByLabelText('幻灯片文字')).toHaveValue('时间')
  fireEvent.click(screen.getByText('分页说明与各页编辑范围'))
  expect(await screen.findByText(/第 2 张 · 可改文字 1 处/)).toHaveTextContent('可调位置')
  expect(screen.getByText(/跨幻灯片跳转和换页效果/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('要放置的幻灯片页码'), { target: { value: '3、1' } })
  fireEvent.click(screen.getByRole('button', { name: '逐张插入为新页' }))
  await waitFor(() => expect(onPlace).toHaveBeenCalledWith([
    expect.objectContaining({ op: 'page.add', index: 1 }),
    expect.objectContaining({ op: 'block.place', block: expect.objectContaining({ path, officeView: { format: 'pptx', slidePart: slides[2].part } }) }),
    expect.objectContaining({ op: 'page.add', index: 2 }),
    expect.objectContaining({ op: 'block.place', block: expect.objectContaining({ path, officeView: { format: 'pptx', slidePart: slides[0].part } }) }),
    expect.objectContaining({ op: 'page.update', navigation: 'linear' }),
  ], [expect.any(String)], h.session.revision, expect.any(String), [expect.any(Object), expect.any(Object)]))
}, 15000)

it('opens the original cell, seeds bindings and places the current selection only after applying the pending value', async () => {
  const browserArray = globalThis.Uint8Array
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  onTestFinished(() => { cleanup(); globalThis.Uint8Array = browserArray; vi.restoreAllMocks() })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }

  const path = '班级.xlsx', sheet = '原表'
  const { bytes } = await applyOfficeContentOffThread(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '备注', rows: [['说明']] }, { name: sheet, rows: [['班级', '人数'], ['甲', 42]] }] })
  const h = await glxOfficeSession({ [path]: bytes })
  const project = h.snapshot(), pageId = project.deck.pages[0].id
  const frame = { x: 15, y: 15, w: 300, h: 150, z: 1 }
  const block = { id: 'table', pageId, path, shared: true, frame }
  project.canvas.blocks.push(block)
  const onPlace = vi.fn(async () => {}), onBindings = vi.fn(), revision = h.session.revision
  const editor = (page: number) => <GlxOfficeEditor path={path} project={project} pageId={pageId} placement={block}
    point={{ x: 0, y: 0, page, cell: 'B2' }} onClose={() => {}} onPlace={onPlace} onBindings={onBindings}
    bytes={h.bytes(path)} revision={revision} inspect={async () => h.read(path)}
    edit={async (input, expectedRevision) => (await executeGlxOffice(h.session, 'office.edit', input, { expectedRevision })).data} />
  const { rerender } = render(editor(2))
  await screen.findByText(/已隐藏或移除/, {}, { timeout: 5000 })
  expect(screen.queryByLabelText('备注!B2')).toBeNull()
  rerender(editor(1))
  const field = await screen.findByLabelText('原表!B2')
  expect(field).toHaveValue('42')
  fireEvent.click(screen.getByRole('button', { name: '联动与使用处' }))
  expect(onBindings).toHaveBeenCalledWith({ sourcePath: path, sheet, range: 'B2', mode: 'links' })
  fireEvent.doubleClick(field)
  field.focus()
  fireEvent.change(field, { target: { value: '58' } })
  fireEvent.click(screen.getByRole('button', { name: '仅显示所选' }))
  await waitFor(() => expect(onPlace).toHaveBeenCalledWith([{ op: 'block.update', blockId: 'table',
    patch: { officeView: { format: 'xlsx', sheet, range: 'B2' } } }], ['table'], revision + 1, pageId), { timeout: 5000 })
  const { inspection } = await h.read(path)
  expect(inspection?.format === 'xlsx' && inspection.sheets[1].cells.find(c => c.cell === 'B2')?.value).toBe(58)
}, 20000)
