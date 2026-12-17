// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { insertEmbeddedOffice, readEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import { insertEmbeddedDesign, readEmbeddedDesign } from '../../src/renderer/composition/embeddedDesign'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import * as draw from '../../src/renderer/workbench/studio/designRender'
import { useEmbeddedOfficeEditor } from '../../src/renderer/ui/workspaces/EmbeddedOfficeEditor'
import { flushPropertiesDrafts, hasPropertiesDrafts, preservePropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import * as sources from '../../src/renderer/composition/XlsxCourseTables'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = useEditorStore.getState
afterEach(() => {
  cleanup()
  state().courseBridge.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reports the locked reader of a shared original before accepting any draft', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice })
  const kernel = state().courseKernel
  const id = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx' })
  const assetId = host.model().project.instances[id].authoring!.officeView!.assetId
  const other = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx', assetId })
  await state().courseBridge.edit([{ type: 'instance.patch', instanceId: other, patch: { name: '已锁定的副视图', locked: true } }])
  function Placement() {
    const { open, editor } = useEmbeddedOfficeEditor(() => screen.getByTestId('placement'), host.first.documentId)
    return <div data-testid="placement" onDoubleClick={() => open(host.model().project.instances[id])}>{editor}</div>
  }
  render(<Placement />)
  fireEvent.doubleClick(screen.getByTestId('placement'))
  expect(state().statusMessage).toContain('已锁定的副视图')
  expect(screen.queryByTestId('embedded-docx')).toBeNull()
  expect(hasPropertiesDrafts(host.first.documentId)).toBe(false)
})

it('drains the latest design layer text and focused number, then undoes through GLX', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(draw, 'renderDesign').mockReturnValue(new Map())
  vi.spyOn(draw, 'designPng').mockImplementation(async board => new File([JSON.stringify(board)], 'design.png', { type: 'image/png' }))
  const kernel = state().courseKernel, owner = host.first.documentId
  const layer = newLayer('text', { text: '上周', width: 100, height: 80, x: 50, y: 60, rotation: 30 })
  const id = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { board: { ...newDesign(), width: 400, height: 200, layers: [layer] } })
  const before = host.first.read().undoDepth
  function Placement() {
    const { open, editor } = useEmbeddedOfficeEditor(() => screen.getByTestId('design-placement'), owner)
    return <div className="canvas-viewport"><div data-testid="design-placement"
      onDoubleClick={() => open(host.model().project.instances[id], { x: 100, y: 150 })} />{editor}</div>
  }
  render(<Placement />)
  const placement = screen.getByTestId('design-placement')
  Object.defineProperties(placement, { offsetWidth: { value: 400 }, offsetHeight: { value: 300 } })
  vi.spyOn(placement, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300))
  vi.spyOn(placement.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 720))
  fireEvent.doubleClick(placement)
  const text = await screen.findByLabelText('图层文字', {}, { timeout: 4000 })
  expect(text).toHaveValue('上周')
  fireEvent.change(text, { target: { value: '本' } })
  fireEvent.change(text, { target: { value: '本周' } })
  fireEvent.change(text, { target: { value: '本周主题' } })
  expect(hasPropertiesDrafts(owner)).toBe(true)
  const x = screen.getByLabelText('X')
  x.focus()
  fireEvent.change(x, { target: { value: '165' } })
  await act(async () => { expect(await flushPropertiesDrafts(owner)).toBe(true) })
  expect(host.first.read().undoDepth).toBe(before + 2)
  expect((await readEmbeddedDesign(kernel, id)).board.layers[0]).toMatchObject({ text: '本周主题', x: 165 })
  expect(hasPropertiesDrafts(owner)).toBe(false)
  fireEvent.keyDown(screen.getByLabelText('设计画布'), { key: 'z', ctrlKey: true })
  await waitFor(() => expect(screen.getByLabelText('X')).toHaveValue(50))
  expect(screen.getByLabelText('图层文字')).toHaveValue('本周主题')
  expect(host.first.read().undoDepth).toBe(before + 1)
})

it('opens the selected Word range and drains pending text once before the GLX is read or saved', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel, owner = host.first.documentId
  const exitEditor = vi.fn(), enterEditor = vi.fn(() => exitEditor)
  vi.spyOn(sources, 'useCourseTableSources').mockReturnValue({ workbooks: { enterEditor } } as unknown as ReturnType<typeof sources.useCourseTableSources>)
  const create = wordKernel.createWordEditor
  let word!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    word = create(...args)
    word.view.setProps({ handleScrollToSelection: () => true })
    return word
  })
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '内页' }, { type: 'paragraph', text: '集合' }] })
  const id = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx', bytes,
    range: { format: 'docx', start: 2, end: 2 } })
  const before = host.first.read().undoDepth
  function Placement() {
    const { open, editor } = useEmbeddedOfficeEditor(() => screen.getByTestId('word-placement'), owner)
    return <div className="canvas-viewport"><div data-testid="word-placement"
      onDoubleClick={() => open(host.model().project.instances[id])} />{editor}</div>
  }
  render(<Placement />)
  const placement = screen.getByTestId('word-placement')
  for (const item of [placement, placement.parentElement!])
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 720))
  fireEvent.doubleClick(placement)
  await waitFor(() => expect(word?.view).toBeDefined(), { timeout: 4000 })
  expect(enterEditor).toHaveBeenCalledWith(owner, host.first.read().epoch, host.model().project.instances[id].authoring!.officeView!.assetId)
  expect(word.view.state.selection.$from.parent.textContent).toBe('集合')
  act(() => { word.view.dispatch(word.view.state.tr.insertText('明天')) })
  expect(hasPropertiesDrafts(owner)).toBe(true)
  expect(preservePropertiesDrafts(owner)).toEqual([])
  await act(async () => {
    expect(await flushPropertiesDrafts('unrelated')).toBe(true)
    expect(host.first.read().undoDepth).toBe(before)
    expect(await Promise.all([flushPropertiesDrafts(owner), flushPropertiesDrafts(owner, 'preserve')])).toEqual([true, true])
  })
  expect(host.first.read().undoDepth).toBe(before + 1)
  expect(hasPropertiesDrafts(owner)).toBe(false)
  expect(exitEditor).not.toHaveBeenCalled()
  const { inspection } = await readEmbeddedOffice(kernel, id)
  expect(inspection.format === 'docx' && inspection.paragraphs.map(p => p.text)).toEqual(['内页', '明天集合'])
  await act(async () => { fireEvent.keyDown(screen.getByTestId('embedded-docx'), { key: 'Escape' }) })
  expect(screen.queryByTestId('embedded-docx')).toBeNull()
  expect(exitEditor).toHaveBeenCalledTimes(1)
})
