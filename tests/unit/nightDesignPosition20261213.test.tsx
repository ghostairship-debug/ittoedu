import { act, cleanup, fireEvent, render } from '@testing-library/react'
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
