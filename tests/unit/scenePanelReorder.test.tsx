import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { buildCourseTreeView, planCourseTreeReorder, ScenePanel } from '../../src/renderer/ui/ScenePanel'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import { DOCUMENT_BLOCK_DEFINITION } from '../../src/components/document-block'
import { createTextComponentData } from '../../src/components/text/data'
import { courseObjectMoveEdits } from '../../src/core/course/courseObjectEdits'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
function course(snapshot: DocumentSnapshot) { if (snapshot.model.kind !== 'course-v10') throw new Error('Expected V10'); return snapshot.model.project }

const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().cancelTextEdit(); store().courseBridge.dispose() })

it('targets the sole chapter in another parent and counts non-chapter siblings for the drop', async () => {
  const definitionId = DOCUMENT_BLOCK_DEFINITION.id
  const chapter = (id: string, childIds: string[]) => ({ id, definitionId, childIds,
    data: { type: 'section', title: { inlines: [{ type: 'text', text: id }] }, collapsedByDefault: true } })
  const heading = (id: string) => ({ id, definitionId, data: { type: 'heading', level: 2, content: { inlines: [{ type: 'text', text: id }] } } })
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'guide', revision: 0, title: '导览',
    definitions: { [definitionId]: DOCUMENT_BLOCK_DEFINITION }, global: { underlay: [], overlay: [] }, assets: {},
    surfaces: [{ id: 'flow', kind: 'flow', title: '导览', childIds: ['intro', 'end'] }],
    instances: { intro: chapter('intro', ['note', 'next']), note: chapter('note', ['detail']), detail: heading('detail'),
      next: chapter('next', []), end: chapter('end', ['before', 'only', 'after']), only: chapter('only', []),
      before: heading('before'), after: heading('after') } })
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ScenePanel />)
  expect(screen.getByLabelText('拖动“only”')).toBeEnabled()
  const { pages } = buildCourseTreeView(project)
  const plan = (active: string, over: string) => planCourseTreeReorder(project, pages, active, over)
  expect(plan('note', 'only')).toEqual({ kind: 'chapter-move', source: 'intro', destination: 'end', index: 2 })
  expect(plan('only', 'next')).toEqual({ kind: 'chapter-move', source: 'end', destination: 'intro', index: 1 })
  expect(plan('note', 'after')).toBeNull()
  expect(plan('intro', 'note')).toBeNull()
  expect(plan('note', 'next')).toMatchObject({ kind: 'chapters', sectionIds: ['next', 'note'] })
})

it('lets the sole chapter move to an unsectioned flow page and back through the directory', async () => {
  const definitionId = DOCUMENT_BLOCK_DEFINITION.id
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'visit', revision: 0, title: '参观',
    definitions: { [definitionId]: DOCUMENT_BLOCK_DEFINITION }, global: { underlay: [], overlay: [] }, assets: {},
    surfaces: [{ id: 'first', kind: 'flow', title: '准备', childIds: ['notice'] },
      { id: 'second', kind: 'flow', title: '到达', childIds: ['intro'] },
      { id: 'other', kind: 'slide', title: '现场', childIds: [] }],
    instances: {
      notice: { id: 'notice', definitionId, childIds: [], data: { type: 'section',
        title: { inlines: [{ type: 'text', text: '安全说明' }] }, collapsedByDefault: false } },
      intro: { id: 'intro', definitionId, data: { type: 'heading', level: 2, content: { inlines: [{ type: 'text', text: '集合' }] } } },
    } })
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ScenePanel />)
  const plan = (over: string) => {
    const current = store().courseView.project!
    return planCourseTreeReorder(current, buildCourseTreeView(current).pages, 'notice', over)
  }
  expect(screen.getByLabelText('拖动“安全说明”')).toBeEnabled()
  for (const id of ['first', 'intro', 'other']) expect(plan(id)).toBeNull()
  const move = async (source: string, destination: string, index: number) => {
    const drop = plan(destination)
    expect(drop).toEqual({ kind: 'chapter-move', source, destination, index })
    if (drop?.kind !== 'chapter-move') throw new Error('Missing chapter destination')
    await act(async () => { await store().courseBridge.edit(courseObjectMoveEdits(store().courseView.project!, 'notice',
      { kind: 'instance', instanceId: drop.destination }, drop.index)) })
  }
  await move('first', 'second', 1)
  expect(store().courseView.project!.instances.second.childIds).toEqual(['intro', 'notice'])
  expect(screen.getByLabelText('拖动“安全说明”')).toBeEnabled()
  await move('second', 'first', 0)
  expect(store().courseView.project!.instances.first.childIds).toEqual(['notice'])
  expect(store().courseView.project!.instances.second.childIds).toEqual(['intro'])
})

async function fixture() {
  const host = await createCourseDocumentHost()
  await store().connectCourseDocuments(host.api)
  await store().addCourseContent('flow-page')
  await store().addCourseContent('spatial-page')
  store().setEditingScope('scene')
  const documentId = store().courseView.activeDocumentId!, session = host.registry.get(documentId)
  const spatialId = store().courseView.surfaceId!
  await store().addTextNode()
  await store().addSpatialCameraFrameFromSession(spatialId)
  const world = componentSurfaces(store().courseView.project!).find(surface => surface.id === spatialId)!
  return { host, documentId, session, spatialId, cameraId: world.spatial!.frames[0].id, cameraTitle: world.spatial!.frames[0].title!, textId: world.childIds[0] }
}

it('keeps page and camera tree targets separate and makes same-owner reorders one undoable operation', async () => {
  const h = await fixture(), project = store().courseView.project!, tree = buildCourseTreeView(project)
  render(<ScenePanel />)
  expect(tree.pages.map(page => page.kind)).toEqual(['slide-page', 'flow-page', 'spatial-page'])
  for (const page of tree.pages) expect(screen.getByLabelText(`拖动“${page.label}”`)).toBeInTheDocument()
  const spatial = tree.pages[2], camera = spatial.children[0].children[0]
  expect(screen.getByLabelText(`拖动“${camera.label}”`)).toBeInTheDocument()
  expect(planCourseTreeReorder(project, tree.pages, camera.id, tree.pages[0].id)).toBeNull()
  const plan = planCourseTreeReorder(project, tree.pages, spatial.id, tree.pages[0].id)
  if (plan?.kind !== 'surfaces') throw new Error('Expected a page reorder')
  const before = h.session.read()
  await act(async () => { expect((await store().reorderCourseSurfaces(plan.surfaceIds)).ok).toBe(true) })
  expect(componentSurfaces(store().courseView.project!).map(surface => surface.id)).toEqual(plan.surfaceIds)
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 1)
  await act(async () => { await store().courseBridge.undo(h.documentId) })
  expect(h.session.read().model).toMatchObject({ project: { ...course(before), revision: h.session.read().revision }, resources: before.model.resources })
  await act(async () => { fireEvent.click(screen.getByTestId(`spatial-camera-${camera.id}`)) })
  expect(store().readSpatialView(h.spatialId).activeCameraFrameId).toBe(h.cameraId)
  expect(h.session.read().undoDepth).toBe(before.undoDepth)
})

it('deletes a real page only after confirmation, restores it with one Undo, and guards the last page', async () => {
  const h = await fixture(), slide = componentSurfaces(store().courseView.project!)[0]
  render(<ScenePanel />)
  const before = h.session.read()
  fireEvent.click(screen.getByRole('button', { name: `删除页面“${slide.title}”` }))
  expect(h.session.read()).toEqual(before)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '删除页面' })); await store().courseBridge.drain() })
  expect(componentSurfaces(store().courseView.project!).some(surface => surface.id === slide.id)).toBe(false)
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 1)
  await act(async () => { await store().courseBridge.undo(h.documentId) })
  expect(h.session.read().model).toMatchObject({ project: { ...course(before), revision: h.session.read().revision }, resources: before.model.resources })
  cleanup()
  await act(async () => { await store().createCourseDocument('slide') })
  render(<ScenePanel />)
  expect(screen.getByRole('button', { name: /删除页面/ })).toBeDisabled()
})

it.each(['page', 'camera'] as const)('rejects a delayed %s delete after its author target changes', async kind => {
  const h = await fixture(), page = componentSurfaces(store().courseView.project!).find(surface => surface.id === h.spatialId)!
  render(<ScenePanel />)
  fireEvent.click(screen.getByRole('button', { name: kind === 'camera' ? `删除镜头“${h.cameraTitle}”` : `删除页面“${page.title}”` }))
  await act(async () => {
    if (kind === 'camera') await store().renameSpatialCameraFrame(h.spatialId, h.cameraId, '并发重命名')
    else await store().renameCourseSurface(h.spatialId, '并发重命名')
  })
  const before = h.session.read()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: kind === 'camera' ? '删除镜头' : '删除页面' })); await store().courseBridge.drain() })
  await waitFor(() => expect(store().errorMessage).toBeTruthy())
  expect(h.session.read()).toEqual(before)
})

it.each(['page', 'camera'] as const)('rejects the delayed %s delete when an unacknowledged content draft opens after the dialog', async kind => {
  const h = await fixture(), page = componentSurfaces(store().courseView.project!).find(surface => surface.id === h.spatialId)!
  render(<ScenePanel />)
  fireEvent.click(screen.getByRole('button', { name: kind === 'camera' ? `删除镜头“${h.cameraTitle}”` : `删除页面“${page.title}”` }))
  act(() => {
    expect(store().beginSlideDataEdit(h.textId, 'canvas')).not.toBeNull()
    store().updateSlideDataDraft(createTextComponentData('尚未提交的教师文字'), true)
  })
  const draft = store().slideContentEdit, before = h.session.read()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: kind === 'camera' ? '删除镜头' : '删除页面' })); await store().courseBridge.drain() })
  expect(h.session.read()).toEqual(before)
  expect(store().slideContentEdit).toBe(draft)
  expect(store().errorMessage).toBeTruthy()
})
