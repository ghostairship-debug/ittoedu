import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { CourseEditorChromeContext } from '../../src/renderer/documents/CourseEditorChromeContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { NativeSelectionContext } from '../../src/renderer/workbench/NativeSelectionContext'
import { ElementTextCardLayer } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'

afterEach(() => { cleanup(); useEditorStore.getState().courseBridge.dispose(); vi.restoreAllMocks() })

it('anchors the selected child-frame field card to its current measured bounds and never lends it to another field', async () => {
  const host = await createCourseDocumentHost(), store = () => useEditorStore.getState()
  await store().connectCourseDocuments(host.api)
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'doc', title: 'Field', revision: 0,
    definitions: { [WEB_DEFINITION.id]: WEB_DEFINITION }, instances: {
      web: { id: 'web', definitionId: WEB_DEFINITION.id, data: { html: '<p>A</p><p>A</p>' },
        frame: { width: 600, height: 400, transform: [1, 0, 0, 1, 0, 0] } },
    }, surfaces: [{ id: 'slide', title: 'Slide', kind: 'slide', childIds: ['web'] }], global: { underlay: [], overlay: [] }, assets: {} })
  await store().courseBridge.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } })
  store().setEditingScope('scene')
  const { activeDocumentId: documentId, surfaceId } = store().courseView
  const field = (start: number): ComponentAuthorSpot => ({ id: String(start), instanceId: 'web', kind: 'text', mountGeneration: 1,
    initialValue: 'A', sourceRegion: { kind: 'data', path: ['html'], start, end: start + 1, encoding: 'html-text' },
    localBounds: { width: 80, height: 30, transform: [1, 0, 0, 1, 0, 0] } })
  const first = field(3), other = field(11)
  const select = (spot: ComponentAuthorSpot) => store().courseBridge.selectAuthorSpot(documentId!, spot, surfaceId!)
  select(first)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'MAIN') return new DOMRect(0, 0, 800, 600)
    const { left, top, width, height } = this.style
    return new DOMRect(parseFloat(left) || 0, parseFloat(top) || 0, parseFloat(width) || 120, parseFloat(height) || 40)
  })
  const view = (spot: ComponentAuthorSpot, left: number | null) => <CourseEditorChromeContext.Provider value={{ documentId: documentId! }}>
    <main className="workspace"><input aria-label="持有焦点" /><div data-component-instance="web" />
      <NativeSelectionContext documentId={documentId} revision={0} surfaceId={surfaceId} itemIds={['web']} enabled
        authorSpot={spot} authorBounds={() => left === null ? null : { left, top: 140, width: 80, height: 30 }} />
    </main><ElementTextCardLayer />
  </CourseEditorChromeContext.Provider>
  const ui = render(view(first, 220))
  const previous = screen.getByLabelText('持有焦点')
  previous.focus()
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
  await open()
  const dialog = await screen.findByRole('dialog', { name: 'AI 修改：所选内部文字' })
  expect(dialog).toHaveStyle({ left: '220px', top: '178px' })
  expect(previous).toHaveFocus()
  const input = within(dialog).getByRole('textbox', { name: 'AI 修改要求' })
  input.focus()
  fireEvent.change(input, { target: { value: '仅修改第一处' } })
  ui.rerender(view(first, 300))
  await waitFor(() => expect(dialog).toHaveStyle({ left: '300px' }))
  expect(input).toHaveFocus()
  ui.rerender(view(first, null))
  await waitFor(() => expect(dialog).not.toBeVisible())
  ui.rerender(view(first, 220))
  await waitFor(() => expect(dialog).toBeVisible())
  expect(input).toHaveValue('仅修改第一处')
  act(() => select(other))
  await waitFor(() => expect(dialog).not.toBeVisible())
  ui.rerender(view(other, 220))
  await open()
  expect(await screen.findByRole('textbox', { name: 'AI 修改要求' })).toHaveValue('')
  ui.rerender(view(first, 220))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
