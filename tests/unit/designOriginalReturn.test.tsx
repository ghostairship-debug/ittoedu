import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { loadDesign, saveDesign } from '../../src/renderer/workbench/studio/designStorage'
import { StudioDesign } from '../../src/renderer/workbench/studio/StudioDesign'

vi.mock('../../src/renderer/workbench/studio/designStorage', () => ({ loadDesign: vi.fn(), saveDesign: vi.fn(async () => {}) }))
vi.mock('../../src/renderer/workbench/studio/designRender', () => ({ renderDesign: () => new Map() }))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: () => null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const board = { ...newDesign(), layers: [newLayer('text', { name: '入口' })] }
const archive = (data = board) => JSON.stringify({ format: 'guoling.design', version: 1, assets: [], board: data })

it('opens a design as its original or an independent copy without duplicating local board IDs', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const local = newDesign()
  vi.mocked(loadDesign).mockResolvedValue({ revision: 1, desk: { active: local.id, boards: [local] } })
  const ui = render(<StudioDesign workspaceId="ws" onInsert={vi.fn()}/>)
  const file = { size: archive().length, text: async () => archive() }
  const original = await ui.findByLabelText('选择设计原件')
  const saved = () => vi.mocked(saveDesign).mock.calls.at(-1)![2]
  fireEvent.change(original, { target: { files: [file] } })
  await waitFor(() => expect(saveDesign).toHaveBeenCalledTimes(1))
  expect(saved().boards[1]).toEqual(board)
  vi.stubGlobal('confirm', vi.fn(() => true))
  fireEvent.change(original, { target: { files: [file] } })
  await waitFor(() => expect(saveDesign).toHaveBeenCalledTimes(2))
  expect(window.confirm).toHaveBeenCalledOnce()
  expect(saved().boards).toHaveLength(2)
  fireEvent.change(ui.getByLabelText('打开设计文件'), { target: { files: [file] } })
  await waitFor(() => expect(saveDesign).toHaveBeenCalledTimes(3))
  expect(saved().boards[2].id).not.toBe(board.id)
  expect(saved().boards[2].layers[0].id).not.toBe(board.layers[0].id)
})
