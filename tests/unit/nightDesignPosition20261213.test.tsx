import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { StudioDesign } from '../../src/renderer/workbench/studio/StudioDesign'
import { newDesign, newLayer, type DesignBoard } from '../../src/renderer/workbench/studio/designBoard'
import { loadDesign, saveDesign } from '../../src/renderer/workbench/studio/designStorage'

vi.mock('../../src/renderer/workbench/studio/designStorage', () => ({ loadDesign: vi.fn(), saveDesign: vi.fn(async () => {}) }))
vi.mock('../../src/renderer/workbench/studio/designRender', () => ({ renderDesign: () => new Map() }))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: () => null }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

async function open(board: DesignBoard) {
  vi.mocked(loadDesign).mockResolvedValue({ revision: 1, desk: { active: board.id, boards: [board] } })
  const ui = render(<StudioDesign workspaceId="test" onInsert={vi.fn()}/>)
  await ui.findByLabelText('切换设计', {}, { timeout: 20000 })
  return async (name: string, shiftKey = false) => {
    const target = ui.queryByLabelText(name) ?? ui.getByText(name)
    await act(async () => { fireEvent.click(target, { shiftKey }) })
  }
}
const savedLayers = () => vi.mocked(saveDesign).mock.calls.at(-1)![2].boards[0].layers

it('cancels an unfinished canvas size on Escape without saving it when moving to the next field', async () => {
  await open({ ...newDesign(), width: 480, height: 720 })
  const width = screen.getByLabelText('画布宽'), height = screen.getByLabelText('画布高')
  width.focus()
  fireEvent.change(width, { target: { value: '48' } })
  fireEvent.keyDown(width, { key: 'Escape' })
  height.focus()
  expect(screen.getByLabelText('画布宽')).toHaveValue(480)
  expect(saveDesign).not.toHaveBeenCalled()
  fireEvent.change(height, { target: { value: '760' } })
  await act(async () => { fireEvent.keyDown(height, { key: 'Enter' }) })
  expect(saveDesign).toHaveBeenCalledTimes(1)
  expect(vi.mocked(saveDesign).mock.calls[0][2].boards[0]).toMatchObject({ width: 480, height: 760 })
})

it('edits the new text immediately when layers were collapsed, including Backspace', async () => {
  const user = userEvent.setup()
  const click = await open(newDesign())
  await click('图层')
  await click('矩形')
  expect(screen.getByLabelText('图层')).toHaveAttribute('aria-pressed', 'false')
  await click('文字')
  const text = screen.getByLabelText('图层文字')
  await waitFor(() => expect(text).toHaveFocus())
  await user.keyboard('海岸1{Backspace}')
  expect(savedLayers()).toMatchObject([{ type: 'rectangle' }, { type: 'text', text: '海岸' }])
}, 30000)

it('undoes each opacity drag separately and keeps native text, number and slider editing', async () => {
  const click = await open(newDesign())
  await click('矩形')
  const slider = screen.getByRole('slider', { name: '不透明度' })
  const drag = async (...values: number[]) => {
    fireEvent.pointerDown(slider)
    for (const value of values) await act(async () => { fireEvent.change(slider, { target: { value } }) })
    fireEvent.pointerUp(slider)
  }
  slider.focus()
  await drag(91, 43)
  await drag(56, 78)
  expect(slider).toHaveAttribute('aria-valuetext', '78%')
  const changes = vi.mocked(saveDesign).mock.calls.length
  expect(fireEvent.keyDown(slider, { key: 'ArrowLeft' })).toBe(true)
  for (const name of ['图层名称', '宽']) {
    expect(fireEvent.keyDown(screen.getByLabelText(name), { key: 'z', ctrlKey: true })).toBe(true)
  }
  expect(saveDesign).toHaveBeenCalledTimes(changes)
  await act(async () => { fireEvent.keyDown(slider, { key: 'z', ctrlKey: true }) })
  expect(savedLayers()[0].opacity).toBe(.43)
  await act(async () => { fireEvent.keyDown(slider, { key: 'y', ctrlKey: true }) })
  expect(savedLayers()[0].opacity).toBe(.78)
  await click('撤销设计')
  expect(savedLayers()[0].opacity).toBe(.43)
  await click('撤销设计')
  expect(savedLayers()[0].opacity).toBe(1)
})

it('undoes text alignment from the selector without undoing the last text input', async () => {
  const click = await open(newDesign())
  await click('文字')
  const text = screen.getByLabelText('图层文字')
  await waitFor(() => expect(text).toHaveFocus())
  await act(async () => { fireEvent.change(text, { target: { value: '湖岸观测手记' } }) })
  const align = screen.getByLabelText('文本对齐')
  align.focus()
  expect(fireEvent.keyDown(align, { key: 'ArrowDown' })).toBe(true)
  await act(async () => { fireEvent.change(align, { target: { value: 'center' } }) })
  expect(fireEvent.keyDown(align, { key: 'z', ctrlKey: true, isComposing: true })).toBe(true)
  expect(fireEvent.keyDown(text, { key: 'z', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(screen.getByLabelText('切换设计'), { key: 'z', ctrlKey: true })).toBe(true)
  await act(async () => { expect(fireEvent.keyDown(align, { key: 'z', ctrlKey: true })).toBe(false) })
  expect(savedLayers()).toMatchObject([{ text: '湖岸观测手记', align: 'left' }])
  await act(async () => { expect(fireEvent.keyDown(align, { key: 'y', ctrlKey: true })).toBe(false) })
  expect(savedLayers()).toMatchObject([{ text: '湖岸观测手记', align: 'center' }])
})

it('keeps redo available when a multi-selection already at the front is moved up', async () => {
  const layers = ['底层', '中层', '顶层'].map(name => newLayer('rectangle', { name }))
  const click = await open({ ...newDesign(), layers })
  await click('中层')
  await click('顶层', true)
  await click('下移图层')
  await click('撤销设计')
  expect(savedLayers()).toEqual(layers)
  await click('上移图层')
  expect(saveDesign).toHaveBeenCalledTimes(2)
  await click('重做设计')
  expect(savedLayers()).toEqual([layers[1], layers[2], layers[0]])
}, 30000)

it.each([1080, 32])('keeps a default rectangle copy visible on a 1920 × %i design', async height => {
  const click = await open({ ...newDesign(), width: 1920, height })
  await click('矩形')
  await click('复制图层')
  const [source, copy] = savedLayers()
  expect(copy.y).toBeGreaterThan(source.y)
  expect(copy.y + copy.height).toBeLessThanOrEqual(height)
  if (height === 1080) {
    expect(copy.x - source.x).toBeCloseTo(38)
    expect(copy.y - source.y).toBeCloseTo(38)
  }
}, 30000)
