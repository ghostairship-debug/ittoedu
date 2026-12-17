import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { NativeSelectionContext } from '../../src/renderer/workbench/NativeSelectionContext'
import { CourseEditorChromeContext } from '../../src/renderer/documents/CourseEditorChromeContext'
import { authorFieldIdentity } from '../../src/renderer/documents/interactionSelection'
import { requestImageEdit } from '../../src/renderer/editing/commands/objectContextMenu'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'
import { StudioDesign } from '../../src/renderer/workbench/studio/StudioDesign'
import { designContext, newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { loadDesign, saveDesign } from '../../src/renderer/workbench/studio/designStorage'

vi.mock('../../src/renderer/workbench/studio/designStorage', () => ({ loadDesign: vi.fn(), saveDesign: vi.fn(async () => {}) }))
vi.mock('../../src/renderer/workbench/studio/designRender', () => ({ renderDesign: () => new Map(), decodeDesignImage: async () => ({}) }))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: () => null }))
afterEach(() => { cleanup(); useEditorStore.getState().courseBridge.dispose(); vi.unstubAllGlobals() })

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

it('uses an Agent original at the selected HTML spot and keeps its asset in the reopened GLX', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const bytes = await offerImage()
  const host = await createCourseDocumentHost(), state = () => useEditorStore.getState()
  await state().connectCourseDocuments(host.api)
  const project = createBlankProgramProject('春游'), instanceId = project.rootIds[0]!
  const html = '<img src="old.png"><button>试算</button>'
  project.instances[instanceId]!.data = { html }
  const { documentId, epoch } = await host.api.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '春游.glx')
  await state().courseBridge.activate(documentId)
  const spot: ComponentAuthorSpot = { id: 'photo', instanceId, mountGeneration: 1, kind: 'image', initialValue: 'old.png',
    sourceRegion: { kind: 'data', path: ['html'], start: html.indexOf('old.png'), end: html.indexOf('old.png') + 7, encoding: 'html-attribute' },
    localBounds: { width: 80, height: 50, transform: [1, 0, 0, 1, 0, 0] } }
  state().courseBridge.selectAuthorSpot(documentId, spot, instanceId)
  const ui = render(<CourseEditorChromeContext.Provider value={{ documentId }}><main>
    <NativeSelectionContext documentId={documentId} revision={0} surfaceId={instanceId} itemIds={[instanceId]} enabled
      authorSpot={spot} authorBounds={() => ({ left: 100, top: 100, width: 80, height: 50 })} />
  </main></CourseEditorChromeContext.Provider>)
  requestImageEdit({ documentId, epoch, itemId: instanceId, selectionIdentity: authorFieldIdentity(instanceId, spot) })
  fireEvent.click(await ui.findByText('从图片成果选择'))
  fireEvent.click(await ui.findByRole('button', { name: /使用原生 Agent 图片/ }))
  const session = host.registry.get(documentId)
  await waitFor(() => expect(session.read().undoDepth).toBe(1))
  const reopened = await host.driver.load(await host.driver.serialize(session.read().model))
  if (reopened.kind !== 'course-v10') throw new Error('GLX expected')
  const image = Object.values(reopened.project.assets)[0]!
  expect(image.source?.kind).toBe('agent-result')
  expect(reopened.resources.assets[image.id]).toEqual(bytes)
  expect(reopened.project.instances[instanceId]!.data).toMatchObject({ html: expect.stringMatching(/cw-resource:spot-.*试算/) })
  await act(() => state().courseBridge.undo(documentId))
  expect(state().courseView.project?.instances[instanceId]?.data).toEqual({ html })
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
