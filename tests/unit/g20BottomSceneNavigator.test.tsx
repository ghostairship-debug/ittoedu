import { beforeAll as prepareProgramSourceForTests } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
prepareProgramSourceForTests(async () => { await loadBuiltinComponentSource('guoling.html-program') })
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import * as locations from '../../src/renderer/course/programLocations'
import { registerRuntimeLightEditDocument } from '../../src/renderer/composition/runtime/runtimeLightEditCommands'
import { registerFlowWorkspaceDrain } from '../../src/renderer/document/flowWorkspaceRegistry'
import { BottomSceneNavigator, CourseBottomNavigation, buildBottomSceneCards } from '../../src/renderer/ui/BottomSceneNavigator'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { duplicateCourseLocationEdits } from '../../src/core/course/courseSurfaceStructure'
vi.mock('../../src/renderer/ui/SceneThumbnail', () => ({ SceneThumbnail: () => <span aria-hidden="true">缩略图</span> }))
const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().cancelTextEdit(); store().courseBridge.dispose() })
async function fixture() {
  const host = await createCourseDocumentHost()
  await store().connectCourseDocuments(host.api)
  await store().addCourseContent('scene')
  const secondSlide = store().courseView.surfaceId!
  await store().addPresentationState('反馈')
  const stateId = store().courseView.activeStateId!
  await store().addCourseContent('flow-page')
  await store().addCourseContent('spatial-page')
  const spatialId = store().courseView.surfaceId!
  await store().addSpatialCameraFrameFromSession(spatialId)
  const documentId = store().courseView.activeDocumentId!, session = host.registry.get(documentId)
  return { documentId, session, secondSlide, stateId, spatialId }
}
it('exposes a stationary global-layer entry and returns to the same Flow content after draft ACK', async () => {
  const h = await fixture(), flow = buildBottomSceneCards(store().courseView.project!).find(card => card.kind === 'flow')!
  act(() => { store().courseBridge.selectSurface(h.documentId, flow.key); store().setEditingScope('scene') })
  const before = h.session.read(), view = store().courseView
  let accept!: () => void
  const accepted = new Promise<void>(resolve => { accept = resolve })
  const pending = vi.fn(async () => { await accepted; return { ok: true } })
  const release = registerFlowWorkspaceDrain(h.documentId, pending)
  try {
    render(<CourseBottomNavigation documentId={h.documentId} />)
    const entry = screen.getByRole('button', { name: '全局层（整课）' })
    expect(entry.closest('ol')).toBeNull()
    act(() => { fireEvent.click(entry) })
    await waitFor(() => expect(pending).toHaveBeenCalledOnce())
    expect(store().editingScope).toBe('scene')
    await act(async () => { accept(); await accepted })
    await waitFor(() => expect(store().editingScope).toBe('global'))
    expect(store().courseView).toMatchObject({ rootInstanceId: view.rootInstanceId, surfaceId: view.surfaceId, editingContainerId: view.editingContainerId })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '返回当前内容' })) })
    await waitFor(() => expect(store().editingScope).toBe('scene'))
    expect(store().courseView.surfaceId).toBe(flow.key)
    expect(h.session.read()).toEqual(before)
  } finally { release() }
})
it('keeps the original scope after a rejected draft and does not retarget a late scope change after navigation', async () => {
  const h = await fixture(), flow = buildBottomSceneCards(store().courseView.project!).find(card => card.kind === 'flow')!
  act(() => { store().courseBridge.selectSurface(h.documentId, flow.key); store().setEditingScope('scene') })
  const before = h.session.read()
  const pending = vi.fn<() => Promise<{ ok: boolean; reason?: string }>>().mockResolvedValueOnce({ ok: false, reason: '正文尚未提交' })
  const release = registerFlowWorkspaceDrain(h.documentId, pending)
  try {
    render(<BottomSceneNavigator documentId={h.documentId} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全局层（整课）' })) })
    expect(store().editingScope).toBe('scene')
    expect(store().errorMessage).toContain('正文尚未提交')
    act(() => { store().setEditingScope('global') })
    pending.mockResolvedValueOnce({ ok: false, reason: '全局输入未提交' })
    await act(async () => { fireEvent.click(within(screen.getByTestId(`bottom-scene-${h.secondSlide}`)).getByRole('button', { name: /页面 / })) })
    expect(store().editingScope).toBe('global')
    expect(store().courseView.surfaceId).toBe(flow.key)
    expect(store().errorMessage).toContain('全局输入未提交')
    act(() => { store().setEditingScope('scene') })
    let accept!: () => void
    const accepted = new Promise<void>(resolve => { accept = resolve })
    pending.mockImplementation(async () => { await accepted; return { ok: true } })
    act(() => { fireEvent.click(screen.getByRole('button', { name: '全局层（整课）' })) })
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(3))
    act(() => { store().courseBridge.selectSurface(h.documentId, h.secondSlide) })
    await act(async () => { accept(); await accepted })
    expect(store().editingScope).toBe('scene')
    expect(store().courseView.surfaceId).toBe(h.secondSlide)
    expect(h.session.read()).toEqual(before)
  } finally { release(); useEditorStore.setState({ errorMessage: null }) }
})
it('keeps one collapsible page rail and navigates states and cameras without writing history', async () => {
  const h = await fixture(), before = h.session.read(), cards = buildBottomSceneCards(store().courseView.project!)
  expect(cards.map(card => card.kind)).toEqual(['slide', 'slide', 'flow', 'spatial'])
  render(<CourseBottomNavigation documentId={h.documentId} />)
  const slideCard = screen.getByTestId(`bottom-scene-${h.secondSlide}`)
  await act(async () => { fireEvent.click(within(slideCard).getByRole('button', { name: /反馈，命名状态/ })) })
  expect(store().courseView.surfaceId).toBe(h.secondSlide)
  expect(store().courseView.activeStateId).toBe(h.stateId)
  expect(within(slideCard).getByRole('button', { name: /反馈，命名状态/ })).toHaveAttribute('aria-pressed', 'true')
  const spatial = cards.find(card => card.kind === 'spatial')!, flow = cards.find(card => card.kind === 'flow')!
  const spatialCard = screen.getByTestId(`bottom-page-${spatial.key}`), flowCard = screen.getByTestId(`bottom-page-${flow.key}`)
  expect(within(spatialCard).queryByRole('group', { name: /呈现状态/ })).toBeNull()
  expect(within(flowCard).queryByRole('group', { name: /呈现状态/ })).toBeNull()
  const camera = spatial.page.children.flatMap(group => group.children)[0]
  await act(async () => { fireEvent.click(within(spatialCard).getByRole('button', { name: `镜头 · ${camera.label}` })) })
  expect(store().readSpatialView(h.spatialId).activeCameraFrameId).toBe(camera.frameId)
  store().setEditingScope('global')
  expect(within(spatialCard).queryByRole('button', { name: '世界' })).toBeNull()
  await act(async () => { fireEvent.click(within(spatialCard).getByRole('button', { name: /页面 .*世界|页面 .*无限画布/ })) })
  expect(store().readSpatialView(h.spatialId).scope).toBe('world')
  expect(store().readSpatialView(h.spatialId).activeCameraFrameId).toBeNull()
  expect(h.session.read()).toEqual(before)
  fireEvent.click(screen.getByRole('button', { name: '收起页面导航' }))
  expect(screen.getByRole('button', { name: '展开页面导航' })).toHaveAttribute('aria-expanded', 'false')
  expect(within(slideCard).queryByRole('group', { name: /呈现状态/ })).toBeNull()
  await act(async () => { fireEvent.click(within(slideCard).getByRole('button', { name: /页面 2/ })) })
  expect(store().courseView.surfaceId).toBe(h.secondSlide)
  fireEvent.click(screen.getByRole('button', { name: '展开页面导航' }))
  expect(screen.getByRole('navigation', { name: '场景与页面导航' })).toBeInTheDocument()
  expect(within(slideCard).getByRole('button', { name: /反馈，命名状态/ })).toHaveAttribute('aria-pressed', 'true')
  for (const surfaceId of [flow.key, spatial.key]) {
    act(() => { store().courseBridge.selectSurface(h.documentId, surfaceId) })
    expect(screen.getByRole('navigation', { name: '场景与页面导航' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '场景状态' })).toBeNull()
    expect(() => store().courseBridge.selectPresentationState(h.documentId, null, surfaceId)).toThrow('场景状态仅适用于演示页面')
  }
  expect(h.session.read()).toEqual(before)
})
it('moves a camera from its own menu without moving the page or switching the active camera', async () => {
  const { documentId, session, spatialId } = await fixture()
  await store().addSpatialCameraFrameFromSession(spatialId)
  const ids = () => store().courseView.project!.instances[spatialId].container!.spatial!.frames.map(frame => frame.id)
  const [first, second] = ids(), before = session.read(), roots = store().courseView.project!.rootIds
  render(<BottomSceneNavigator documentId={documentId} />)
  fireEvent.click(screen.getByRole('button', { name: '镜头操作' }))
  expect(screen.getByRole('menuitem', { name: '后移镜头' })).toHaveAttribute('aria-disabled', 'true')
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '前移镜头' })); await store().courseBridge.drain() })
  expect(ids()).toEqual([second, first])
  expect(store().readSpatialView(spatialId).activeCameraFrameId).toBe(second)
  expect(store().courseView.project!.rootIds).toEqual(roots)
  expect(session.read().undoDepth).toBe(before.undoDepth + 1)
  await act(async () => { await store().courseBridge.undo(documentId) })
  expect(ids()).toEqual([first, second])
})

it('manages initial and thumbnail states from the page card, including a return to the master', async () => {
  const h = await fixture()
  render(<CourseBottomNavigation documentId={h.documentId} />)
  const slide = within(screen.getByTestId(`bottom-scene-${h.secondSlide}`))
  const presentation = () => store().courseView.project!.instances[h.secondSlide]!.container!.presentation
  await act(async () => { fireEvent.click(slide.getByRole('button', { name: /反馈，命名状态/ })) })
  for (const name of ['设为运行初始状态', '设为场景缩略图状态']) {
    fireEvent.click(slide.getByRole('button', { name: '状态操作' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); await store().courseBridge.drain() })
  }
  expect(presentation()).toMatchObject({ initialStateId: h.stateId, thumbnailStateId: h.stateId })
  fireEvent.contextMenu(slide.getByRole('button', { name: /母版，所有命名状态/ }))
  expect(screen.getByRole('menuitem', { name: '清除覆盖' })).toHaveAttribute('aria-disabled', 'true')
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '设为运行初始状态' })); await store().courseBridge.drain() })
  expect(presentation()?.initialStateId ?? null).toBeNull()
  expect(presentation()?.thumbnailStateId).toBe(h.stateId)
})
it('keeps rail creation and page menu copy/rename/delete on the same Session and restores deleted contents in one Undo', async () => {
  const h = await fixture(), before = h.session.read()
  render(<BottomSceneNavigator documentId={h.documentId} />)
  const rail = screen.getByRole('navigation', { name: '场景与页面导航' })
  await act(async () => { fireEvent.click(within(rail).getByRole('button', { name: '新建页面' })); await store().courseBridge.drain() })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(store().courseView.project!.instances[store().courseView.surfaceId!].childIds).toEqual([])
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 1)
  const card = screen.getByTestId(`bottom-scene-${h.secondSlide}`)
  const priorOrder = componentSurfaces(store().courseView.project!).map(surface => surface.id)
  const priorGlobal = structuredClone(store().courseView.project!.global)
  fireEvent.contextMenu(card)
  await act(async () => { fireEvent.click(within(screen.getByRole('menu', { name: '页面操作' })).getByRole('menuitem', { name: '在此页后新建空白页' })); await store().courseBridge.drain() })
  const insertedId = store().courseView.surfaceId!
  expect(componentSurfaces(store().courseView.project!)[priorOrder.indexOf(h.secondSlide) + 1]?.id).toBe(insertedId)
  expect(componentSurfaces(store().courseView.project!).find(surface => surface.id === insertedId)?.kind).toBe('slide')
  expect(store().courseView.project!.global).toEqual(priorGlobal)
  await act(async () => { await store().courseBridge.undo(h.documentId) })
  expect(componentSurfaces(store().courseView.project!).map(surface => surface.id)).toEqual(priorOrder)
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 1)
  fireEvent.contextMenu(card)
  await act(async () => { fireEvent.click(within(screen.getByRole('menu', { name: '页面操作' })).getByRole('menuitem', { name: '创建副本' })); await store().courseBridge.drain() })
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 2)
  const copyId = store().courseView.surfaceId!
  fireEvent.contextMenu(screen.getByTestId(`bottom-scene-${copyId}`))
  fireEvent.click(within(screen.getByRole('menu', { name: '页面操作' })).getByRole('menuitem', { name: '重命名' }))
  const title = screen.getByRole('textbox', { name: '页面名称' })
  fireEvent.change(title, { target: { value: '练习副本' } })
  await act(async () => { fireEvent.keyDown(title, { key: 'Enter' }); await store().courseBridge.drain() })
  const saved = h.session.read()
  expect(saved.undoDepth).toBe(before.undoDepth + 3)
  fireEvent.contextMenu(screen.getByTestId(`bottom-scene-${copyId}`))
  fireEvent.click(within(screen.getByRole('menu', { name: '页面操作' })).getByRole('menuitem', { name: '删除场景' }))
  expect(h.session.read()).toEqual(saved)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '删除整页' })); await store().courseBridge.drain() })
  expect(componentSurfaces(store().courseView.project!).some(surface => surface.id === copyId)).toBe(false)
  expect(h.session.read().undoDepth).toBe(before.undoDepth + 4)
  await act(async () => { await store().courseBridge.undo(h.documentId) })
  expect(componentSurfaces(store().courseView.project!).find(surface => surface.id === copyId)?.title).toBe('练习副本')
})

it('keeps Source roots in the same directory and navigates between program and native cards without author writes', async () => {
  const host = await createCourseDocumentHost()
  await store().connectCourseDocuments(host.api)
  const documentId = store().courseView.activeDocumentId!, slideId = store().courseView.rootInstanceId!
  const program = createBlankProgramProject('互动程序'), programId = program.rootIds[0]
  program.instances[programId].data = { html: '<button>原程序</button>', css: '' }
  await store().courseBridge.edit([
    ...Object.values(program.definitions).map(definition => ({ type: 'definition.set' as const, definition })),
    { type: 'instance.insert', container: { kind: 'project' }, index: 1, rootIds: [programId], instances: Object.values(program.instances) },
    { type: 'project.entry.set', entry: { rootInstanceId: programId } },
  ])
  const session = host.registry.get(documentId), before = session.read()
  const cards = buildBottomSceneCards(store().courseView.project!)
  expect(cards.map(card => [card.kind, card.key, card.number])).toEqual([['slide', slideId, 1], ['program', programId, 2]])
  expect(cards[1]).not.toHaveProperty('surface')
  render(<BottomSceneNavigator documentId={documentId} />)
  const programCard = screen.getByTestId(`bottom-program-${programId}`)
  await act(async () => { fireEvent.click(within(programCard).getByRole('button', { name: '程序 2：互动程序' })) })
  expect(store().courseView.rootInstanceId).toBe(programId)
  expect(store().courseView.surfaceId).toBeNull()
  expect(programCard).toHaveAttribute('data-current-card', 'true')
  await act(async () => { fireEvent.click(within(screen.getByTestId(`bottom-scene-${slideId}`)).getByRole('button', { name: /页面 1：/ })) })
  expect(store().courseView.rootInstanceId).toBe(slideId)
  expect(store().courseView.surfaceId).toBe(slideId)
  expect(session.read()).toEqual(before)
  fireEvent.contextMenu(programCard)
  await act(async () => { fireEvent.click(within(screen.getByRole('menu', { name: '程序操作' })).getByRole('menuitem', { name: '前移' })); await store().courseBridge.drain() })
  expect(store().courseView.project!.rootIds).toEqual([programId, slideId])
  expect(buildBottomSceneCards(store().courseView.project!).map(card => card.number)).toEqual([1, 2])
  expect(store().courseView.project!.instances[programId].data).toEqual(program.instances[programId].data)
  fireEvent.contextMenu(programCard)
  fireEvent.click(within(screen.getByRole('menu', { name: '程序操作' })).getByRole('menuitem', { name: '重命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '程序名称' }), { target: { value: '保留程序' } })
  await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: '程序名称' }), { key: 'Enter' }); await store().courseBridge.drain() })
  expect(store().courseView.project!.instances[programId].name).toBe('保留程序')
  fireEvent.contextMenu(programCard)
  fireEvent.click(within(screen.getByRole('menu', { name: '程序操作' })).getByRole('menuitem', { name: '删除程序' }))
  await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog', { name: '删除整个程序？' })).getByRole('button', { name: '删除程序' })); await store().courseBridge.drain() })
  expect(store().courseView.project!.rootIds).toEqual([slideId])
  expect(store().courseView.project!.entry).toEqual({ rootInstanceId: slideId })
  await act(async () => { await store().courseBridge.undo(documentId) })
  expect(store().courseView.project!.rootIds).toEqual([programId, slideId])
  expect(store().courseView.project!.entry).toEqual({ rootInstanceId: programId })
  expect(store().courseView.project!.instances[programId].data).toEqual(program.instances[programId].data)
  await act(async () => { await store().deleteCourseSurface(slideId) })
  expect(store().courseView.project!.rootIds).toEqual([programId])
  const onlyProgram = screen.getByTestId(`bottom-program-${programId}`)
  expect(within(onlyProgram).getByRole('button', { name: '程序 1：保留程序' })).toBeInTheDocument()
  fireEvent.contextMenu(onlyProgram)
  const programMenu = within(screen.getByRole('menu', { name: '程序操作' }))
  expect(programMenu.getByRole('menuitem', { name: '删除程序' })).toHaveAttribute('aria-disabled', 'true')
  const depth = session.read().undoDepth
  await act(async () => { fireEvent.click(programMenu.getByRole('menuitem', { name: '创建副本' })); await store().courseBridge.drain() })
  const copied = store().courseView.project!, copyId = copied.rootIds[1]
  expect(copied.rootIds).toEqual([programId, copyId])
  expect(store().courseView.rootInstanceId).toBe(copyId)
  expect(copied.instances[copyId].data).toEqual(program.instances[programId].data)
  expect(session.read().undoDepth).toBe(depth + 1)
  await act(async () => { await store().courseBridge.undo(documentId) })
  expect(store().courseView.project!.rootIds).toEqual([programId])
})

it('opens program destinations on demand and follows the shared route without turning steps into page commands', async () => {
  const project = createBlankProgramProject('雨天')
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const documentId = store().courseView.activeDocumentId!, before = host.first.read()
  const activate = vi.fn(async (_id: string) => {})
  const shared: ReturnType<typeof locations.useProgramLocations> = {
    busy: false, activate, currentId: 'start', marks: [], setMarks: vi.fn(), sharedPlaces: () => [],
    places: [
      { id: 'start', title: '开场', kind: 'scene', texts: [] },
      { id: 'window', title: '敲值班窗', kind: 'scene', parentId: 'start', texts: [] },
      { id: 'end', title: '灯下的回信', kind: 'scene', parentId: 'window', texts: [] },
    ],
  }
  const hook = vi.spyOn(locations, 'useProgramLocations').mockReturnValue(shared)
  try {
    const view = render(<BottomSceneNavigator documentId={documentId} />)
    expect(hook).toHaveBeenCalledWith(documentId, project.rootIds[0], undefined, project.rootIds[0])
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.queryByText(/灯下的回信/)).toBeNull()
    const picker = screen.getByRole('button', { name: '展开程序位置' })
    fireEvent.click(picker)
    const menu = within(screen.getByRole('menu', { name: '程序位置' }))
    fireEvent.click(menu.getByRole('menuitem', { name: '开场 → 敲值班窗 → 灯下的回信' }))
    expect(activate).toHaveBeenCalledWith('end')
    expect(screen.getByRole('button', { name: '开场' })).toHaveAttribute('aria-current', 'location')
    hook.mockReturnValue({ ...shared, currentId: 'end' })
    view.rerender(<BottomSceneNavigator documentId={documentId} />)
    const ending = screen.getByRole('button', { name: '灯下的回信' })
    expect(ending).toHaveAttribute('aria-current', 'location')
    expect(ending.closest('[draggable=true]')).toBeNull()
    fireEvent.contextMenu(ending)
    expect(screen.queryByRole('menu', { name: '程序操作' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '敲值班窗' }))
    expect(activate).toHaveBeenLastCalledWith('window')
    fireEvent.click(screen.getByRole('button', { name: '收起页面导航' }))
    expect(picker).not.toBeInTheDocument()
    expect(host.first.read()).toEqual(before)
  } finally { hook.mockRestore() }
})

it('keeps A–B–A as three visits even when both programs have the same heading and anchor', async () => {
  const project = createBlankProgramProject('导览'), id = project.rootIds[0], root = project.instances[id]
  root.data = { html: '<h1 id="intro">说明</h1>' }
  project.instances.card = { ...root, id: 'card', frame: { width: 400, height: 280, transform: [1,0,0,1,100,80] } }
  root.childIds = ['card']
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const doc = host.first.documentId
  const reveal = vi.fn(async () => true)
  const release = registerRuntimeLightEditDocument(doc, {
    revealAuthorLocation: reveal, authorSpots: () => [], subscribeAuthorSpots: () => () => {},
  } as unknown as Parameters<typeof registerRuntimeLightEditDocument>[1], store().courseBridge)
  try {
    render(<BottomSceneNavigator documentId={doc} />)
    const open = () => screen.getAllByLabelText('展开程序位置')
    for (const i of [0,1,0]) {
      fireEvent.click(open()[i])
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '说明' })) })
      fireEvent.click(open()[i])
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '加入讲解路线' }))
        await store().courseBridge.drain()
      })
    }
    const mark = { id: 'id:intro', title: '说明' }
    const instances = host.model().project.instances
    expect(instances[id].authoring?.programBookmarks).toEqual([mark, { ...mark, instanceId: 'card' }, mark])
    expect(instances.card.authoring?.programBookmarks).toBeUndefined()
    const copy = duplicateCourseLocationEdits(host.model().project, id)
    const insertion = copy.edits.find(edit => edit.type === 'instance.insert')
    expect(insertion?.instances.find(item => item.id === copy.ids.get(id))?.authoring?.programBookmarks)
      .toEqual([mark, { ...mark, instanceId: copy.ids.get('card') }, mark])
    for (const [step, dest, cursor] of [['上', 'card', '2/3'], ['上', id, '1/3'], ['下', 'card', '2/3'], ['下', id, '3/3']]) {
      await act(async () => { fireEvent.click(screen.getByLabelText(step + '一个讲解位置')) })
      expect(reveal).toHaveBeenLastCalledWith(dest, expect.objectContaining({ elementId: 'intro' }))
      expect(screen.getByLabelText('展开讲解路线')).toHaveTextContent(cursor)
    }
    expect(host.first.read().undoDepth).toBe(3)
  } finally { release() }
})

it('inserts and reorders repeated shots in the current talk without editing the cameras', async () => {
  const project = createBlankProgramProject('导览'), id = project.rootIds[0], root = project.instances[id]
  const heading = { id: 'heading:开场', title: '开场' }, recap = { ...heading, title: '返回' }
  const camera = { kind: 'follow' as const, id: 'close-up', title: '跟随近景', zoom: 2, authorKey: 'title' }
  root.data = { html: '<h1>开场</h1>' }
  root.authoring = { programCameras: [camera], programBookmarks: [heading, recap] }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const doc = host.first.documentId, reveal = vi.fn(async () => true)
  const release = registerRuntimeLightEditDocument(doc, {
    revealAuthorLocation: reveal, authorSpots: () => [], subscribeAuthorSpots: () => () => {},
  } as unknown as Parameters<typeof registerRuntimeLightEditDocument>[1], store().courseBridge)
  const author = () => host.model().project.instances[id].authoring!
  const open = () => fireEvent.click(screen.getByLabelText('展开讲解路线'))
  const choose = async (name: string) => {
    open()
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name }))
      await store().courseBridge.drain()
    })
  }
  try {
    render(<BottomSceneNavigator documentId={doc} />)
    await choose('1 · 开场')
    await choose('插入镜头 · 1 跟随近景')
    const shot = { id: camera.id, kind: 'camera', title: camera.title }
    expect(author().programBookmarks).toEqual([heading, shot, recap])
    expect(screen.getByLabelText('展开讲解路线')).toHaveTextContent('2/3')
    expect(host.first.read().undoDepth).toBe(1)
    await choose('插入镜头 · 1 跟随近景')
    await choose('重命名讲解位置')
    const input = screen.getByLabelText('讲解位置名称')
    fireEvent.change(input, { target: { value: '再看' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); await store().courseBridge.drain() })
    const second = { ...shot, title: '再看', customTitle: true }
    await choose('前移讲解位置')
    expect(author().programBookmarks).toEqual([heading, second, shot, recap])
    expect(author().programCameras).toEqual([camera])
    expect(reveal).toHaveBeenCalledTimes(1)
    await act(async () => { await store().courseBridge.undo(doc) })
    expect(author().programBookmarks).toEqual([heading, shot, second, recap])
    const replace = async (frames: typeof camera[]) => act(async () => {
      await store().courseBridge.edit([{ type: 'authoring.set', instanceId: id, path: ['programCameras'], value: frames }])
    })
    await replace([{ ...camera, title: '新镜头名' }])
    expect(screen.getByLabelText('展开讲解路线')).toHaveAttribute('title', '新镜头名')
    await choose('3 · 镜头 · 再看')
    expect(screen.getByLabelText('展开讲解路线')).toHaveAttribute('title', '再看')
    await replace([{ ...camera, id: 'different' }])
    open()
    expect(screen.getByRole('menuitem', { name: /^2 · 镜头 · 跟随近景/ })).toHaveAttribute('aria-disabled', 'true')
    expect(author().programBookmarks).toEqual([heading, shot, second, recap])
    expect(store().canvasMode).toBe('edit')
  } finally { release() }
})

it.each(['program', 'slide', 'split heading'])('edits one occurrence of a repeated talk destination on a %s and never rebinds a missing one by title', async kind => {
  const open = { id: 'id:start', title: '开场' }
  const missing = kind === 'split heading' ? { id: 'heading:同名', title: '开场', unresolved: true as const } : { id: 'id:lost', title: '开场' }
  const program = createBlankProgramProject('复习'), rootId = program.rootIds[0]
  const project = kind === 'slide' ? createBlankCourseProjectV10() : program
  if (kind === 'slide') {
    Object.assign(project.definitions, program.definitions)
    project.instances[rootId] = { ...program.instances[rootId], frame: { width: 800, height: 600, transform: [1, 0, 0, 1, 0, 0] } }
    project.instances[project.rootIds[0]].childIds = [rootId]
  }
  project.instances[rootId].data = { html: '<h2 id="start">开场</h2><h2>临时</h2><h2>临时</h2><h2>同名</h2>', css: '' }
  project.instances[rootId].authoring = { programBookmarks: [open, missing] }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const documentId = store().courseView.activeDocumentId!
  const marks = () => host.model().project.instances[rootId].authoring?.programBookmarks
  const useLocations = locations.useProgramLocations
  let current = 0
  const activate = vi.fn(async (_id: string) => {})
  const hook = vi.spyOn(locations, 'useProgramLocations').mockImplementation((...args) => {
    const result = useLocations(...args)
    return { ...result, activate, currentId: result.places[current]?.id ?? null }
  })
  try {
    const view = render(<BottomSceneNavigator documentId={documentId} />)
    const choose = async (name: string, picker = '讲解路线') => {
      fireEvent.click(screen.getByRole('button', { name: '展开' + picker }))
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); await store().courseBridge.drain() })
    }
    await choose('加入讲解路线', '程序位置')
    expect(marks()).toEqual([open, missing, open])
    if (kind === 'slide') {
      expect(screen.getByRole('button', { name: /母版，所有命名状态/ })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: '新建场景状态' })).toBeEnabled()
      expect(host.model().project.rootIds).toEqual(project.rootIds)
    }
    await choose('重命名讲解位置')
    const input = screen.getByRole('textbox', { name: '讲解位置名称' })
    fireEvent.change(input, { target: { value: '回顾' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); await store().courseBridge.drain() })
    const recap = { ...open, title: '回顾', customTitle: true }
    expect(marks()).toEqual([open, missing, recap])
    await choose('前移讲解位置')
    expect(marks()).toEqual([open, recap, missing])
    await choose('3 · 开场')
    expect(activate).not.toHaveBeenCalled()
    expect(screen.getByText('原位置已无法定位')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '移除失效位置 3 · 开场' })); await store().courseBridge.drain() })
    expect(marks()).toEqual([open, recap])
    await choose('1 · 开场')
    expect(activate).toHaveBeenCalledWith('id:start')
    const next = screen.getByRole('button', { name: '下一个讲解位置' })
    expect(next).toHaveAttribute('title', '下一个讲解位置 · 回顾')
    fireEvent.click(next)
    expect(next).toBeDisabled()
    expect(screen.getByRole('button', { name: '展开讲解路线' })).toHaveTextContent('2/2')
    fireEvent.click(screen.getByRole('button', { name: '上一个讲解位置' }))
    expect(marks()).toEqual([open, recap])
    await choose('移出讲解路线')
    expect(marks()).toEqual([recap])
    await act(async () => { await store().courseBridge.undo(documentId) })
    expect(marks()).toEqual([open, recap])
    current = 1
    view.rerender(<BottomSceneNavigator documentId={documentId} />)
    fireEvent.click(screen.getByRole('button', { name: '展开程序位置' }))
    expect(screen.getByRole('menuitem', { name: '加入讲解路线' })).toHaveAttribute('aria-disabled', 'true')
  } finally { hook.mockRestore() }
})
