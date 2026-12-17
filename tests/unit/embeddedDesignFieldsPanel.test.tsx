import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EmbeddedDesignFields, type EmbeddedDesignFieldsContext } from '../../src/renderer/ui/properties/EmbeddedDesignFields'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('previews and binds only a selected fragment on a visible text layer and keeps manual text when detaching', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  const headline = newLayer('text', { name: '标题', text: '满 70% 成行，去年也是 70%' })
  const locked = newLayer('text', { name: '锁定脚注', text: '2026', locked: true })
  const board = { ...newDesign(), layers: [headline, locked, newLayer('rectangle'),
    newLayer('text', { name: '隐藏', hidden: true }), newLayer('text', { name: '透明', opacity: 0 })] }
  const links: EmbeddedDesignFieldsContext['links'] = {}
  let version = 'initial'
  const inspect = vi.fn(async () => ({ board: structuredClone(board), version }))
  const apply = vi.fn<EmbeddedDesignFieldsContext['apply']>(async change => {
    if (change.type === 'unlink') { delete links[change.layerId]; return }
    const { assetId, sheet, cell, text, start } = change
    const prefix = headline.text.slice(0, start), suffix = headline.text.slice(start + text.length)
    links[change.layerId] = { assetId, sheet, cell, text: { prefix, suffix, lastValue: '75%' } }
    headline.text = prefix + '75%' + suffix
    version = 'changed'
  })
  render(<EmbeddedDesignFields context={{ books: [{ assetId: 'book', name: '报名.xlsx' }], inspect, apply, links,
    workbook: async () => ({ binding: { path: 'glx:book', fileVersion: 'book-1', bindingVersion: 1 }, bytes: new Uint8Array(),
      history: { entries: [], undoDepth: 0, redoDepth: 0 }, inspection: { format: 'xlsx', sheets: [
        { name: '原表', hiddenColumns: [{ min: 5, max: 5 }],
          cells: [{ cell: 'E1', value: 12 }, ...Array.from({ length: 100 }, (_, i) => ({ cell: 'A' + (i + 2), value: i })),
            { cell: 'F1', value: .75, display: '75%' }] },
      ] } }) }} />)
  const button = (name: string) => screen.getByRole('button', { name })
  const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(button('关联内嵌 Excel'))
  expect((await screen.findByLabelText('文字图层') as HTMLSelectElement).options).toHaveLength(2)
  change('文字图层', locked.id)
  expect(screen.queryByRole('button', { name: '关联所选文字' })).toBeNull()
  expect(screen.getByText(/此图层已锁定/)).toBeVisible()
  change('文字图层', headline.id)
  await screen.findByRole('option', { name: '原表' })
  const target = screen.getByLabelText('选取关联文字') as HTMLTextAreaElement
  target.focus()
  target.setSelectionRange(2, 5)
  fireEvent.select(target)
  change('单元格', 'E1')
  expect(button('关联所选文字')).toBeDisabled()
  expect(screen.getByLabelText<HTMLInputElement>('单元格').list?.options).toHaveLength(100)
  fireEvent.click(button('从表中点选'))
  expect(screen.queryByRole('gridcell', { name: 'E1 12' })).toBeNull()
  fireEvent.click(screen.getByRole('gridcell', { name: 'F1 75%' }))
  expect(screen.getByLabelText('单元格')).toHaveValue('E1')
  fireEvent.click(button('使用选区'))
  expect(screen.getByLabelText('单元格')).toHaveValue('F1')
  expect(apply).not.toHaveBeenCalled()
  change('单元格', '$f$1')
  expect(screen.getByLabelText('更新后')).toHaveTextContent('满 75% 成行，去年也是 70%')
  fireEvent.click(button('关联所选文字'))
  expect(await screen.findByText(/报名.xlsx · 原表!F1/)).toBeVisible()
  expect(apply).toHaveBeenCalledWith({ type: 'bind', layerId: headline.id, start: 2, text: '70%',
    assetId: 'book', sheet: '原表', cell: 'F1' }, 'initial', 'book-1')
  headline.text = '满 80% 成行，去年也是 70%'
  version = 'manual'
  fireEvent.click(button('重新读取'))
  expect(await screen.findByText(/图层文字已手改/)).toBeVisible()
  fireEvent.click(button('断开'))
  expect(await screen.findByLabelText('选取关联文字')).toHaveValue(headline.text)
  expect(apply).toHaveBeenLastCalledWith({ type: 'unlink', layerId: headline.id }, 'manual', undefined)
  fireEvent.click(button('关闭'))
  expect(screen.queryByRole('dialog')).toBeNull()
})
