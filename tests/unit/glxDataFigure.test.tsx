import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { bindingsSchema, type ProjectData } from '../../src/core/v2/guolingProject'
import type { GlxOfficeData } from '../../src/shared/workbench/glxOffice'
import { GlxBindingsDialog } from '../../src/renderer/glx/GlxBindingsDialog'
import { dataFigure, figureDefaults } from '../../src/renderer/glx/glxDataFigure'
import { GlxDataFigureSettings } from '../../src/renderer/glx/GlxDataFigureDialog'
import { framePatches } from '../../src/renderer/glx/glxLiveFramePatch'

afterEach(cleanup)
const book = '成本.xlsx', other = '门店.xlsx'
const inspect = async (input: unknown): Promise<GlxOfficeData> => {
  const { path } = input as { path: string }
  return { path, revision: 1, writable: true, binding: { path, fileVersion: '1', bindingVersion: 1 },
    inspection: { format: 'xlsx', sheets: [{ name: path === book ? '预算' : '业绩', cells:
      path === book ? [{ cell: 'A1', value: 12 }, { cell: 'B1', value: 24 }]
        : [{ cell: 'C1', value: 31 }, { cell: 'D1', value: 62 }] }] } }
}

it('reconnects both readings and trials through the whole-book button', async () => {
  const sheet = '预算'
  const grant = { path: book, sheet, cells: ['A1'] }
  const trial = { path: book, sheet, id: 't', input: 'A1', outputs: ['B1'], minimum: 1, maximum: 2 }
  const untouched = { ...grant, path: other, sheet: '业绩', frozen: { A1: 31 } }
  const project = { files: { [book]: new Uint8Array(), [other]: new Uint8Array() }, canvas: { blocks: [] },
    deck: { pages: [] }, bindings: { links: [], publicCells: [
      { ...grant, frozen: { A1: 12 }, frozenReports: [], snapshot: 1 }, untouched,
    ], trials: [{ ...trial, frozen: { cells: { A1: 12 }, columns: { B1: [2, 4] } } }] } } as unknown as ProjectData
  const change = vi.fn(async (_bindings: ProjectData['bindings']) => {})
  render(<GlxBindingsDialog project={project} seed={{ mode: 'trials', index: 0, sourcePath: book, sheet }}
    inspect={inspect} onBindings={change} onEdit={vi.fn()} onClose={vi.fn()} edit={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '整本恢复跟随' }))
  await waitFor(() => expect(change).toHaveBeenCalledOnce())
  expect(bindingsSchema.parse(change.mock.calls[0][0])).toEqual({ links: [], publicCells: [grant, untouched], trials: [trial] })
})

it('locates the plotted cell and reconnects its chart and slider to the new addresses together', async () => {
  const chart = '图表.html', sheet = '预算'
  const project = { files: { [book]: new Uint8Array(), [other]: new Uint8Array(),
    [chart]: dataFigure({ ...figureDefaults([['A1','B1']], false), sheet, trial: true }) },
    canvas: { blocks: [] }, deck: { pages: [] }, bindings: { links: [],
      publicCells: [{ path: book, sheet, cells: ['A1', 'B1'], pages: [chart] }],
      trials: [{ path: book, sheet, id: 'trial', input: 'A1', outputs: ['B1'], minimum: 1, maximum: 10, pages: [chart] }],
    } } as unknown as ProjectData
  const change = vi.fn(async (_bindings: ProjectData['bindings']) => {}), locate = vi.fn()
  render(<GlxBindingsDialog project={project} seed={{ mode: 'publicCells', index: 0, sourcePath: book, sheet, range: 'B1' }}
    inspect={inspect} onLocate={locate} onBindings={change} onEdit={vi.fn()} onClose={vi.fn()} edit={vi.fn()} />)
  const target = await screen.findByTitle('预算!B1')
  fireEvent.click(target)
  expect(locate).toHaveBeenCalledWith(book, expect.objectContaining({ cell: 'B1' }))
  fireEvent.change(screen.getByLabelText('来源原件'), { target: { value: other } })
  await waitFor(() => expect(screen.getByLabelText('工作表')).toHaveValue('业绩'))
  fireEvent.change(screen.getByLabelText('公开范围'), { target: { value: 'C1:D1' } })
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }))
  await waitFor(() => expect(change).toHaveBeenCalledOnce())
  const aliases = { C1: 'A1', D1: 'B1' }
  expect(change.mock.calls[0][0]).toMatchObject({
    publicCells: [{ path: other, sheet: '业绩', sheetAlias: '预算', aliases, cells: ['C1', 'D1'] }],
    trials: [{ path: other, sheet: '业绩', aliases, input: 'C1', outputs: ['D1'] }],
  })
})

it('binds just the selected phrase in ordinary HTML and retains its prefix and unit', async () => {
  const path = '简报.html', source = '<p id="cost">合计 10 元</p>'
  const project = { files: { [book]: new Uint8Array(), [path]: source }, canvas: { blocks: [] },
    deck: { pages: [] }, bindings: { links: [] } } as unknown as ProjectData
  const onBindings = vi.fn()
  render(<GlxBindingsDialog project={project} seed={{ targetPath: path, targetField: 'cost', sheet: '预算', range: 'A1' }}
    inspect={inspect} onBindings={onBindings} onEdit={vi.fn()} onClose={vi.fn()} edit={vi.fn()} />)
  await waitFor(() => expect(screen.getByLabelText('工作表')).toHaveValue('预算'))
  const target = screen.getByLabelText('在原文中选取要联动的部分') as HTMLTextAreaElement
  target.focus()
  target.setSelectionRange(3, 5)
  fireEvent.select(target)
  fireEvent.click(screen.getByRole('button', { name: '建立联动' }))
  await waitFor(() => expect(onBindings).toHaveBeenCalledOnce())
  expect(onBindings.mock.calls[0][0].links[0].to).toEqual({ path, field: 'cost', prefix: '合计 ', suffix: ' 元' })
  expect(onBindings.mock.calls[0][1].after).toBe('<p id="cost">合计 12 元</p>')
})

const morning = dataFigure(figureDefaults([['east', 'count']], false))
const evening = dataFigure(figureDefaults([['north', 'birds']], false))

it('edits only the chosen figure on a page with two untitled charts and discards a cancelled title', async () => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    })
  }
  const source = morning + '<p>保留表间说明</p>' + evening
  const apply = vi.fn()
  const panel = render(<GlxDataFigureSettings source={source} disabled={false} onApply={apply} />)
  const edit = screen.getByRole('button', { name: '编辑图表与读数' })
  expect(edit).toBeDisabled()
  fireEvent.change(screen.getByLabelText('选择图表与读数'), { target: { value: '1' } })
  fireEvent.click(edit)
  expect(screen.getByText('仅修改第 2 张图表')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '临时标题' } })
  fireEvent.click(screen.getByText('取消'))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(edit)
  expect(screen.getByLabelText('标题')).toHaveValue('')
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '傍晚观察' } })
  fireEvent.click(screen.getByText('应用图表'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const next = apply.mock.calls[0][0]
  const doc = new DOMParser().parseFromString(next, 'text/html')
  expect(doc.querySelector('p')?.textContent).toBe('保留表间说明')
  expect(Array.from(doc.querySelectorAll('.chart-settings'), node => JSON.parse(node.textContent!))).toMatchObject([
    { title: '', grid: [['east', 'count']] }, { title: '傍晚观察', grid: [['north', 'birds']] },
  ])
  panel.rerender(<GlxDataFigureSettings source={next} disabled={false} onApply={apply} />)
  expect(screen.getByRole('option', { name: '第 2 张 · 傍晚观察' })).toBeTruthy()
  panel.rerender(<GlxDataFigureSettings source={morning} disabled={false} onApply={apply} />)
  expect(screen.queryByLabelText('选择图表与读数')).toBeNull()
  expect(edit).toBeEnabled()
})

it('rebuilds only for changed chart readings in a second table and keeps ordinary cells and styles live', () => {
  const source = morning + '<table><tr><td id="north"><b>北堤</b></td><td id="birds">24</td><td id="memo">备注</td></tr></table>' + evening
  const patches = (from: string, to: string) => framePatches(source, source.replace(from, to), {} as ProjectData, 'page.html')
  expect(patches('北堤', '北岸浅滩')).toBeUndefined()
  expect(patches('>24<', '>37<')).toBeUndefined()
  expect(patches('备注', '补充说明')).toMatchObject([{ kind: 'text' }])
  expect(patches('id="birds"', 'id="birds" style="color:red"')).toMatchObject([{ kind: 'style' }])
})
