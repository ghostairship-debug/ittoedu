import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { WorkspaceImagePicker } from '../../src/renderer/editing/image/WorkspaceImagePicker'
import { StudioDesign } from '../../src/renderer/workbench/studio/StudioDesign'
import { designContext, newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { loadDesign, saveDesign } from '../../src/renderer/workbench/studio/designStorage'

vi.mock('../../src/renderer/workbench/studio/designStorage', () => ({ loadDesign: vi.fn(), saveDesign: vi.fn(async () => {}) }))
vi.mock('../../src/renderer/workbench/studio/designRender', () => ({ renderDesign: () => new Map(), decodeDesignImage: async () => ({}) }))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: () => null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function offerImage() {
  const bytes = Uint8Array.from(await readFile('tests/fixtures/g20M17/local-media.png'))
  const item = { kind: 'agent', ref: { kind: 'workspace', workspaceId: 'ws', resourceId: 'original' },
    source: { kind: 'agent-result', title: '春游.png' }, width: 1, height: 1 }
  vi.stubGlobal('URL', class extends URL { static createObjectURL = () => 'blob:preview'; static revokeObjectURL = vi.fn() })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('desktopAPI', { execution: { workspace: async () => ({ workspace: { workspaceId: 'ws' } }) },
    imageResults: { choices: async () => [item], readChoice: async (_: unknown, small: boolean) => ({
      bytes: small ? Uint8Array.of(1) : bytes, mimeType: 'image/png',
    }) } })
  return bytes
}

it('passes the selected original image, its dimensions and source to the active editor', async () => {
  const bytes = await offerImage(), apply = vi.fn()
  const ui = render(<WorkspaceImagePicker workspaceId="ws" label="从图片成果选择" apply={apply}/>)
  fireEvent.click(ui.getByText('从图片成果选择'))
  fireEvent.click(await ui.findByRole('button', { name: /使用原生 Agent 图片/ }))
  await waitFor(() => expect(apply).toHaveBeenCalledOnce())
  expect(apply.mock.calls[0][0]).toMatchObject({
    bytes, meta: { mimeType: 'image/png', width: 1, height: 1, source: { kind: 'agent-result', title: '春游.png' } },
  })
})

it('replaces only the selected design layer image, preserving its name, position and undo history', async () => {
  const bytes = await offerImage()
  const layer = newLayer('image', { name: '地图', x: 32, y: 43, rotation: 12, image: new Blob(['old']) })
  const board = { ...newDesign(), layers: [layer] }
  vi.mocked(loadDesign).mockResolvedValue({ revision: 1, desk: { active: board.id, boards: [board] } })
  const ui = render(<StudioDesign workspaceId="ws" onInsert={vi.fn()}/>)
  fireEvent.click(await ui.findByText('地图'))
  fireEvent.click(await ui.findByText('从图片成果替换此图层'))
  fireEvent.click(await ui.findByRole('button', { name: /使用原生 Agent 图片/ }))
  await waitFor(() => expect(saveDesign).toHaveBeenCalledTimes(1))
  const saved = () => vi.mocked(saveDesign).mock.calls.at(-1)![2].boards[0]!.layers[0]!
  expect(saved()).toEqual({ ...layer, image: expect.any(Blob), source: { kind: 'agent-result', title: '春游.png' } })
  expect(saved().image!.size).toBe(bytes.length)
  fireEvent.click(ui.getByText('图片来源'))
  expect(ui.getByText(/标题：春游.png/)).toBeVisible()
  expect(designContext({ ...board, layers: [saved()] }, [layer.id])).not.toContain('春游.png')
  fireEvent.click(ui.getByLabelText('撤销设计'))
  expect(saved().image).toBe(layer.image)
  expect(saved().source).toBeUndefined()
})
