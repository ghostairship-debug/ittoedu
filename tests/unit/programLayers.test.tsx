import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10, createBlankProgramProject } from '@/core/course/createCourseProjectV10'
import { loadBuiltinComponentSource } from '@/core/components/source/builtinSources'
import { TEXT_DEFINITION, createTextComponentData } from '@/components/text'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '@/components/web/data'
import type { ComponentAuthorSpot } from '@/shared/contracts/component-platform/runtime'
import type { ComponentPlatformRuntime } from '@/player/components/ComponentPlatformRuntime'
import { registerRuntimeLightEditDocument } from '@/renderer/composition/runtime/runtimeLightEditCommands'
import { CourseEditorActionsContext, type ProgramOffsetTarget } from '@/renderer/documents/CourseEditorActionsContext'
import { CourseOriginalsDialog } from '@/renderer/documents/CourseOriginalsDialog'
import { interactionSelectionIdentity } from '@/renderer/documents/interactionSelection'
import { AUTHOR_FIELD_ACTION_EVENT } from '@/renderer/editing/commands/objectContextMenu'
import { useEditorStore } from '@/renderer/store/editorStore'
import { NodesTab } from '@/renderer/ui/NodesTab'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = useEditorStore.getState
let dispose = () => {}
afterEach(() => { cleanup(); dispose() })

it('finds saved drags without live hits and opens only the chosen instance and record', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances[project.rootIds[0]].childIds = ['first', 'second']
  for (const id of ['first', 'second']) project.instances[id] = {
    id, definitionId: HTML_PROGRAM_DEFINITION.id, name: '路线', locked: id === 'first',
    data: { html: '<button>入口</button><button>出口</button>' },
    frame: { width: 640, height: 360, transform: [1, 0, 0, 1, 0, 0] },
    authoring: { records: {
      pin: { kind: 'text', binding: { kind: 'dom', baseline: '入口', path: [{ tag: 'button', index: 0 }] },
        overrides: { geometry: { fractionX: id === 'first' ? .5 : .2, translateY: 8 } } },
      other: { kind: 'text', binding: { kind: 'dom', baseline: '出口', path: [{ tag: 'button', index: 1 }] },
        overrides: { geometry: { translateX: 4 } } },
    } },
  }
  const host = await createV10StoreHost(project, undefined, false), previous = state()
  await previous.connectCourseDocuments(host.api)
  const bridge = state().courseBridge
  const inspect = async () => ({ projectId: project.id, revision: host.first.read().revision, internal: [] })
  vi.stubGlobal('desktopAPI', { documents: { inspectCourseSources: inspect } })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  dispose = () => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    bridge.dispose(); host.bridge.dispose(); useEditorStore.setState(previous, true)
  }
  state().setActiveTab('layers')
  const open = vi.fn<(target?: ProgramOffsetTarget) => void>()
  render(<CourseEditorActionsContext.Provider value={{ originals: { current: open }, replaceImage() {} }}>
    <NodesTab />
  </CourseEditorActionsContext.Provider>)
  for (const panel of screen.getAllByTestId('program-layers')) {
    fireEvent.click(within(panel).getByRole('button', { name: /内部内容/ }))
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: '入口' } })
  }
  expect(screen.queryByRole('button', { name: '入口' })).toBeNull()
  expect(screen.queryByText('出口')).toBeNull()
  expect(screen.getByRole('button', { name: /入口.*50.0%/ })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: /入口.*20.0%.*纵向/ }))
  expect(open).toHaveBeenCalledWith({ instanceId: 'second', recordKey: 'pin' })
  expect(bridge.read().interactionSelection?.kind).not.toBe('author-field')
  render(<CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch}
    offsetTarget={open.mock.calls[0][0]} inspect={inspect} place={false} close={() => {}} />)
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByRole('button', { name: '取消横向位移（20.0%）' })).toBeEnabled()
  expect(dialog.getByRole('button', { name: '取消纵向位移（8.0 px）' })).toBeEnabled()
  expect(dialog.getAllByRole('button', { name: /取消.*位移/ })).toHaveLength(2)
  expect(host.first.read().undoDepth).toBe(0)
})

it.each([
  { definition: WEB_DEFINITION, name: '关联内容', mixed: false },
  { definition: HTML_PROGRAM_DEFINITION, name: '源程序', mixed: true },
])('keeps $name on a slide sortable and selects its live fields in both directions', async ({ definition, name, mixed }) => {
  const project = createBlankCourseProjectV10(), slideId = project.rootIds[0]
  project.definitions[definition.id] = definition
  project.instances.web = {
    id: 'web', definitionId: definition.id, name, data: { html: '<h1>一场雨去了哪里</h1><button>蒸发</button>' },
    frame: { width: 1280, height: 720, transform: [1, 0, 0, 1, 0, 0] },
  }
  project.instances[slideId].childIds = ['web']
  if (mixed) {
    project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
    project.instances.note = {
      id: 'note', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData('备注'))),
      frame: { width: 110, height: 40, transform: [1, 0, 0, 1, 0, 0] },
    }
    project.instances[slideId].childIds.push('note')
  }
  const host = await createV10StoreHost(project, undefined, false), previous = state()
  await previous.connectCourseDocuments(host.api)
  const bridge = state().courseBridge, documentId = host.first.documentId
  const fields: ComponentAuthorSpot[] = ['一场雨去了哪里', '蒸发'].map((value, index) => ({
    id: 'field' + index, instanceId: 'web', authorKey: 'k' + index, mountGeneration: 1, kind: 'text', initialValue: value,
    binding: { kind: 'dom', path: [{ tag: index ? 'button' : 'h1', index }], baseline: value, textIndex: 0 },
    localBounds: { width: 100, height: 24, transform: [1, 0, 0, 1, 0, 0] },
  }))
  const stop = registerRuntimeLightEditDocument(documentId, {
    authorSpots: () => fields, revealAuthorLocation: async () => true, subscribeAuthorSpots: () => () => {},
  } as unknown as ComponentPlatformRuntime, bridge)
  dispose = () => { stop(); bridge.dispose(); host.bridge.dispose(); useEditorStore.setState(previous, true) }
  state().setActiveTab('layers')
  render(<NodesTab />)
  const owner = screen.getByTestId('node-item-web'), panel = within(screen.getByTestId('program-layers'))
  expect(within(owner).getByRole('button', { name: /调整.*层级/ })).toBeEnabled()
  expect(within(owner).getByRole('button', { name: /复制/ })).toBeEnabled()
  const toggle = panel.getByRole('button', { name: /内部内容/ })
  expect(toggle).toHaveAttribute('aria-expanded', String(!mixed))
  if (mixed) {
    expect(screen.getByTestId('node-item-note')).toBeInTheDocument()
    fireEvent.click(toggle)
  }
  fireEvent.click(panel.getByRole('button', { name: '蒸发' }))
  await waitFor(() => expect(bridge.read().interactionSelection).toMatchObject({
    kind: 'author-field', instanceId: 'web', field: { authorKey: 'k1' },
  }))
  expect(bridge.read().surfaceId).toBe(slideId)
  expect(owner).not.toHaveClass('node-item--selected')
  expect(panel.getByRole('button', { name: '编辑文字' })).toBeEnabled()
  fireEvent.click(toggle)
  expect(panel.queryByRole('button', { name: '一场雨去了哪里' })).toBeNull()
  act(() => bridge.selectAuthorSpot(documentId, fields[0]))
  expect(panel.getByRole('button', { name: '一场雨去了哪里' })).toHaveAttribute('aria-pressed', 'true')
  expect(host.first.read().undoDepth).toBe(0)
  act(() => state().setEditingScope('global'))
  expect(screen.queryByTestId('program-layers')).toBeNull()
})

it('finds live program fields, follows the canvas selection and keeps native layers independent', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('观察'), itemId = project.rootIds[0]
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const id of ['native', 'overlay']) project.instances[id] = {
    id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData(id))),
    frame: { width: 110, height: 40, transform: [1, 0, 0, 1, 0, 0] },
  }
  project.instances[itemId].childIds = ['native']
  project.global.overlay = ['overlay']
  const host = await createV10StoreHost(project, undefined, false), previous = state()
  await previous.connectCourseDocuments(host.api)
  const bridge = state().courseBridge, documentId = host.first.documentId
  const area = { tag: 'section', index: 0, attributes: { 'aria-label': '原画' } }
  const control = { tag: 'button', index: 1, attributes: { 'aria-label': '观察客船' } }
  const spot = (key: string, value: string, index: number): ComponentAuthorSpot => ({
    id: key, instanceId: itemId, authorKey: key, mountGeneration: 1, kind: 'text', initialValue: value,
    binding: { kind: 'dom', path: [area, control, { tag: 'span', index }], baseline: value, textIndex: 0 },
    localBounds: { width: 100, height: 24, transform: [1, 0, 0, 1, 0, 0] },
  })
  const image: ComponentAuthorSpot = { ...spot('art', 'art.png', 0), kind: 'image', displayText: '雾港',
    binding: { kind: 'dom', path: [area, { tag: 'img', index: 0 }], baseline: 'art.png' } }
  const label = { ...spot('ship', '客船', 1), displayText: '末班车七点到', readingState: 'selected' as const }
  const fields = [label, image, spot('number', '2', 0), { ...spot('unknown', '未绑定', 2), bindingStatus: 'unresolved' as const },
    { ...spot('hidden', '隐藏提示', 3), authorKey: undefined, readingState: 'hidden' as const, dataPath: ['html'], initialValue: '', displayText: '隐藏提示' }]
  const reveal = vi.fn(async () => true)
  let changed = () => {}
  const stop = registerRuntimeLightEditDocument(documentId, {
    authorSpots: () => fields, revealAuthorLocation: reveal,
    subscribeAuthorSpots(listener: () => void) { changed = listener; return () => {} },
  } as unknown as ComponentPlatformRuntime, bridge)
  dispose = () => { stop(); bridge.dispose(); host.bridge.dispose(); useEditorStore.setState(previous, true) }
  state().setActiveTab('layers')
  render(<NodesTab />)
  const panel = within(screen.getByTestId('program-layers'))
  expect(panel.queryByText('未绑定')).toBeNull()
  expect(panel.queryByText('隐藏提示')).toBeNull()
  expect(panel.queryByRole('button', { name: /删除|复制/ })).toBeNull()
  expect(screen.getByTestId('node-item-native')).toBeInTheDocument()
  expect(screen.getByTestId('node-item-overlay')).toBeInTheDocument()
  const search = panel.getByRole('searchbox')
  fireEvent.change(search, { target: { value: '七点' } })
  const group = panel.getByRole('group', { name: '观察客船' })
  expect(within(group).getByText('试运行已选')).toBeVisible()
  expect(within(group).getAllByRole('button').map(button => button.textContent)).toEqual(['2', '末班车七点到'])
  expect(panel.queryByText('雾港')).toBeNull()
  fireEvent.click(panel.getByRole('button', { name: '末班车七点到' }))
  await waitFor(() => expect(bridge.read().interactionSelection).toMatchObject({ kind: 'author-field', field: { authorKey: 'ship' } }))
  expect(reveal).toHaveBeenCalledWith(itemId, expect.objectContaining({ authorKey: 'ship' }))
  const edit = vi.fn((event: Event) => event.preventDefault())
  window.addEventListener(AUTHOR_FIELD_ACTION_EVENT, edit, { once: true })
  fireEvent.click(panel.getByRole('button', { name: '编辑文字' }))
  expect((edit.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
    action: 'edit', documentId, selectionIdentity: interactionSelectionIdentity(bridge.read().interactionSelection),
  })
  act(() => { fields[0] = { ...label, displayText: '末班车八点到' }; changed() })
  fireEvent.change(search, { target: { value: '八点' } })
  act(() => bridge.selectAuthorSpot(documentId, image))
  expect(search).toHaveValue('')
  expect(panel.getByRole('button', { name: '雾港' })).toHaveAttribute('aria-pressed', 'true')
  expect(panel.getByRole('button', { name: '替换图片' })).toBeEnabled()
  expect(panel.getByRole('button', { name: '末班车八点到' })).toBeInTheDocument()
  expect(host.first.read().undoDepth).toBe(0)
  act(() => state().setEditingScope('global'))
  expect(screen.queryByTestId('program-layers')).toBeNull()
  expect(screen.getByTestId('node-item-overlay')).toBeInTheDocument()
})
