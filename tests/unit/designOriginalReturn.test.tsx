import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { loadDesign, saveDesign } from '../../src/renderer/workbench/studio/designStorage'
import { StudioDesign } from '../../src/renderer/workbench/studio/StudioDesign'
import { planDesignLink } from '../../src/core/course/embeddedDesign'
import { WorkspaceViewConflict } from '../../src/core/course/embeddedSourceLink'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'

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

it('asks before losing a jump and scopes adoption to the reviewed source and placements', async () => {
  const project = createBlankCourseProjectV10()
  const layer = board.layers[0].id
  project.assets.file = { id: 'file', path: 'designs/file.design.json', designVersion: 'old' }
  const layerJumps = { [layer]: 'garden' }
  project.instances.map = { id: 'map', definitionId: 'map', data: { html: '' }, authoring: { designView: { assetId: 'file', layerJumps } } }
  const bytes = new TextEncoder().encode(archive())
  const model = { project, resources: { assets: { file: bytes }, components: {} } }
  const replace = (data: typeof board, confirmView?: string) => planDesignLink(model, 'map', {
    action: 'link', mode: 'manual', path: 'other.design.json', bytes: new TextEncoder().encode(archive(data)), confirmView,
  }, async (bytes, version) => ({ bytes, version, width: data.width, height: data.height, html: '<body></body>' }))
  const incoming = { ...board, id: 'another' }
  const conflict = await replace(incoming).catch(e => e)
  expect(conflict).toBeInstanceOf(WorkspaceViewConflict)
  expect(conflict.message).toContain('1 处图层跳转')
  const edits = await replace(incoming, conflict.version)
  expect(edits).toContainEqual({ type: 'authoring.set', instanceId: 'map', path: ['designView'], value: { assetId: 'file' } })
  await expect(replace({ ...board, layers: [] }, conflict.version)).rejects.toBeInstanceOf(WorkspaceViewConflict)
  layerJumps[layer] = 'park'
  await expect(replace(incoming, conflict.version)).rejects.toBeInstanceOf(WorkspaceViewConflict)
})
