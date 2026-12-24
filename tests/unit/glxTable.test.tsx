import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import type { OfficeContentInspection } from '../../src/shared/workbench/officeFiles'
import { independentTablePlacement } from '../../src/renderer/glx/glxTablePlacement'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import { changeTable, sourceTable } from '../../src/renderer/glx/glxTable'
import type { InlinePlacement } from '../../src/renderer/glx/glxInlineTarget'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { useGlxTable } from '../../src/renderer/glx/useGlxTable'
import { chartSettings } from '../../src/renderer/glx/glxDataFigure'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const path = 'page.html', pageId = 'page'
function project(source: string) {
  return { files: { [path]: source }, deck: { pages: [{ id: pageId, path, width: 1280, height: 720 }] },
    canvas: { blocks: [], states: [] }, manifest: {}, bindings: { links: [] } } as unknown as ProjectData
}
const step = (name: string, index = 0) => ({ name, index, id: '', className: '' })
const tablePath = [step('html'), step('body', 1), step('table')]

it('places a fresh HTML source in one request from the workbook selection without losing the linked option', async () => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }
  const binding = { path: '原件.xlsx', fileVersion: 'v1', bindingVersion: 1 }
  const inspection: OfficeContentInspection = { format: 'xlsx', sheets: [{ name: '场次', cells: [{ cell: 'B2', value: 42 }] }] }
  const inspect = async () => ({ binding, inspection, revision: 5 })
  const onPlace = vi.fn(async () => {})
  render(<GlxOfficeEditor path={binding.path} pageId={pageId} project={project('')} point={{ x: 0, y: 0, page: 0, cell: 'B2' }}
    revision={5} onPlace={onPlace} onClose={() => {}} inspect={inspect} edit={inspect} />)
  const button = await screen.findByRole('button', { name: '插入独立表格' })
  await waitFor(() => expect(button).toBeEnabled())
  expect(screen.getByRole('button', { name: '另放引用' })).toBeEnabled()
  fireEvent.click(button)
  await waitFor(() => expect(onPlace).toHaveBeenCalledWith(
    [expect.objectContaining({ op: 'block.place' })], [expect.any(String)], 5, pageId,
    [{ path: expect.stringMatching(/\.html$/), after: expect.stringContaining('>42</td>') }]))
})

it('copies the visible selection with formatted values and merges, leaving the workbook unrelated', () => {
  const inspection: OfficeContentInspection = { format: 'xlsx', sheets: [{ name: '登记', mergedRanges: ['A1:B1'],
    hiddenRows: [2], hiddenColumns: [{ min: 3, max: 3 }], cells: [
      { cell: 'A1', value: '<场次>' }, { cell: 'C1', value: '隐藏' }, { cell: 'A2', value: '隐藏' },
      { cell: 'B3', formula: '12/30', value: .4, display: '40%', style: { bold: true } },
    ] }] }
  const before = project('')
  const result = independentTablePlacement(before, pageId, undefined, inspection, { format: 'xlsx', sheet: '登记', range: 'A1:C3' })
  const { after, path } = result.sources[0]
  expect(result.operations[0]).toMatchObject({ op: 'block.place', block: { path, pageId } })
  expect(result.operations[0]).not.toHaveProperty('block.officeView')
  expect(after).not.toMatch(/隐藏|data-cell|data-embedded-workbook/)
  const { table } = sourceTable(after, tablePath)
  expect(table.rows).toHaveLength(2)
  expect(table.rows[0].cells[0].colSpan).toBe(2)
  expect(table.rows[0].cells[0].textContent).toBe('<场次>')
  expect(table.rows[1].cells[1].textContent).toBe('40%')
  expect(table.rows[1].cells[1].style.fontWeight).toBe('700')
  expect(before.files[path]).toBeUndefined()
})

it('round trips joined rows and columns including rich contents and respects an adjacent rowspan', () => {
  const source = '<table><tr><td rowspan="2">左</td><td>甲</td><td>乙</td></tr>' +
    '<tr><td>丙</td><td><a href="#link">丁</a></td></tr></table><p>保留外部原文</p>'
  const { table, serialize } = sourceTable(source, tablePath)
  expect(serialize()).toBe(source)
  const first = table.rows[0].cells[1]
  changeTable(table, first, '向下合并')
  changeTable(table, table.rows[0].cells[2], '向下合并')
  changeTable(table, first, '向右合并')
  expect(first.textContent).toBe('甲乙丙丁')
  expect(() => changeTable(table, first, '删除行')).toThrow('拆分')
  changeTable(table, first, '拆分单元格')
  const extra = changeTable(table, first, '下方插行')
  expect(table.rows[0].cells[0].rowSpan).toBe(3)
  const inserted = changeTable(table, extra, '左侧插列')
  changeTable(table, inserted, '删除列')
  expect(Array.from(table.rows, tr => tr.textContent)).toEqual(['左甲乙', '', '丙丁'])
  expect(serialize()).toContain('<a href="#link">丁</a>')
  expect(serialize()).toMatch(/<\/table><p>保留外部原文<\/p>$/)
})

function openTable(source: string) {
  const placement = { path, source, pageId } as InlinePlacement
  const hit = { path: [...tablePath, step('tbody'), step('tr'), step('td', 1)] } as EditorHit
  const onCommit = vi.fn(async (_path: string, _source: string) => {})
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { value() { this.open = true }, configurable: true },
      close: { value() { this.open = false }, configurable: true },
    })
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    })
  }
  function Host() {
    const table = useGlxTable({ project: project(source), pageId, active: true, revision: 5, onCommit,
      onDirtyChange: () => {}, onError: message => { throw Error(message) } })
    return <><button onClick={() => table.open(placement, hit)}>打开</button>{table.overlay}</>
  }
  render(<Host />)
  fireEvent.click(screen.getByText('打开'))
  return onCommit
}

it('charts the edited independent table and keeps links to its cells when the source is edited again', async () => {
  const commit = openTable('<table><tr><td id="shop">门店</td><td>22</td></tr></table><p>保留后文</p>')
  fireEvent.change(screen.getByLabelText('单元格 B1'), { target: { value: '35' } })
  fireEvent.click(screen.getByText('在表后生成图表'))
  fireEvent.click(screen.getByText('应用图表'))
  await waitFor(() => expect(commit).toHaveBeenCalledOnce())
  const html = commit.mock.calls[0][1]
  const { table, serialize } = sourceTable(html, tablePath)
  const amount = table.rows[0].cells[1]
  expect(amount.id).toBeTruthy()
  expect(amount.textContent).toBe('35')
  amount.textContent = '54'
  const next = serialize()
  expect(chartSettings(next)?.value.grid).toEqual([['shop', amount.id]])
  expect(next).toContain('>54</td>')
  expect(next).toMatch(/<\/figure><p>保留后文<\/p>$/)
})

it('edits the hit cell, appends on last Tab, keeps a failed draft and applies once', async () => {
  const onCommit = openTable('<table><tr><td rowspan="0">甲</td><td>乙</td></tr></table>')
  onCommit.mockRejectedValueOnce(new Error('目标已变化'))
  const cell = screen.getByLabelText('单元格 B1')
  expect(cell).toHaveValue('乙')
  fireEvent.change(cell, { target: { value: '' } })
  expect(screen.getByText('此格给读者填写')).toBeEnabled()
  fireEvent.change(cell, { target: { value: '已改' } })
  expect(screen.getByText('此格给读者填写')).toBeDisabled()
  fireEvent.keyDown(cell, { key: 'Tab' })
  fireEvent.change(screen.getByLabelText('单元格 A2'), { target: { value: '下一行' } })
  fireEvent.click(screen.getByText('加粗'))
  fireEvent.click(screen.getByText('全部空格给读者填写'))
  expect(screen.getAllByText('读者填写')).toHaveLength(1)
  fireEvent.click(screen.getByText('应用表格'))
  expect(await screen.findByRole('alert')).toHaveTextContent('目标已变化')
  expect(screen.getByLabelText('单元格 A2')).toHaveValue('下一行')
  fireEvent.click(screen.getByText('应用表格'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const { table } = sourceTable(onCommit.mock.calls[1][1], tablePath)
  expect(table.rows[0].cells[0].rowSpan).toBe(1)
  expect(table.rows[1].cells).toHaveLength(2)
  expect(table.rows[0].cells[1].textContent).toBe('已改')
  expect(table.rows[1].cells[0].style.fontWeight).toBe('700')
  expect(table.rows[1].cells[1].querySelector('input')?.getAttribute('aria-label')).toBe('填写 B2')
  fireEvent.click(screen.getByText('打开'))
  fireEvent.click(screen.getByText('删除列'))
  fireEvent.click(screen.getByText('取消'))
  expect(onCommit).toHaveBeenCalledTimes(2)
})
