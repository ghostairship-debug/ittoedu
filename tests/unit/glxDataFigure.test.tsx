import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import type { GlxOfficeData } from '../../src/shared/workbench/glxOffice'
import { GlxBindingsDialog } from '../../src/renderer/glx/GlxBindingsDialog'
import { dataFigure, figureDefaults } from '../../src/renderer/glx/glxDataFigure'

afterEach(cleanup)
const book = '成本.xlsx', other = '门店.xlsx'
const inspect = async (input: unknown): Promise<GlxOfficeData> => {
  const { path } = input as { path: string }
  return { path, revision: 1, writable: true, binding: { path, fileVersion: '1', bindingVersion: 1 },
    inspection: { format: 'xlsx', sheets: [{ name: path === book ? '预算' : '业绩', cells:
      path === book ? [{ cell: 'A1', value: 12 }, { cell: 'B1', value: 24 }]
        : [{ cell: 'C1', value: 31 }, { cell: 'D1', value: 62 }] }] } }
}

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
