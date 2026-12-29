import { useEffect, useState } from 'react'
import { act, fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PREFS, STORAGE_KEY, parseLayoutPrefs, resolveWorkbenchWidths, useWorkbenchLayoutPrefs, type WorkbenchLayoutController } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import { WorkspaceDocumentTabs } from '../../src/renderer/lessonWorkspace/view/WorkspaceDocumentTabs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'
import { WorkspaceGrid } from '../../src/renderer/lessonWorkspace/view/WorkspaceGrid'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe('2.0 stable workspace layout', () => {
 it('borrows the right dock for Office and hides duplicate chat for media without changing the saved layout', () => {
   let current!: WorkbenchLayoutController
   function Harness() { current = useWorkbenchLayoutPrefs(); return null }
   render(<Harness />)
   act(() => { current.setAvailableWidth(1350); current.setEditorChat({ assistantDock: 'right', chatClosed: false }) })
   expect(current.sizes).toMatchObject({ dock: 'right', chat: DEFAULT_PREFS.chatWidth })
   act(() => current.toggleChatClosed())
   expect(current.sizes.chat).toBe(0)
   act(() => current.setChatClosed(false))
   expect(current.sizes.chat).toBe(DEFAULT_PREFS.chatWidth)
   act(() => current.setEditorChat({ assistantDock: 'right', chatClosed: true }))
   expect(current.sizes.chat).toBe(0)
   expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(DEFAULT_PREFS)
   act(() => current.setEditorChat(undefined))
   expect(current.prefs).toEqual(DEFAULT_PREFS)
 })
 it('uses v2 defaults and validates each damaged preference without affecting files', () => {
   expect(parseLayoutPrefs('{')).toEqual(DEFAULT_PREFS)
   expect(parseLayoutPrefs(JSON.stringify({ navWidth: 99999, chatWidth: -20, navCollapsed: 'false', chatClosed: true, contentClosed: 'yes' }))).toEqual({ ...DEFAULT_PREFS, navWidth: 440, chatWidth: 280, chatClosed: true })
   localStorage.setItem('guoling-workbench-layout-v1', JSON.stringify({ contentClosed: true }))
   let current!: WorkbenchLayoutController
   function Harness() { current = useWorkbenchLayoutPrefs(); return null }
   render(<Harness />)
   expect(current.prefs.contentClosed).toBe(false)
   expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(DEFAULT_PREFS)
 })
 it('releases closed tracks, clamps restored sizes, and persists only after a drag completes', () => {
   const full = resolveWorkbenchWidths({ ...DEFAULT_PREFS, navWidth: 440, chatWidth: 640 }, 860)
   expect(full.nav + full.chat + 10).toBeLessThanOrEqual(540)
   const compact = resolveWorkbenchWidths({ ...DEFAULT_PREFS, assistantDock: 'right' }, 640)
   expect(compact).toMatchObject({ drawer: true, dock: 'bottom', nav: 0, chat: 0 })
   expect(resolveWorkbenchWidths({ ...DEFAULT_PREFS, assistantDock: 'right' }, 870)).toMatchObject({
     drawer: true, dock: 'right', nav: 0, chat: 344,
   })
   expect(resolveWorkbenchWidths({ ...DEFAULT_PREFS, navCollapsed: true, chatClosed: true }, 1200)).toMatchObject({ nav: 0, chat: 0, navSplitter: false, chatSplitter: false, content: true })
   let current!: WorkbenchLayoutController
   function Harness() { current = useWorkbenchLayoutPrefs(); return null }
   render(<Harness />)
   const persist = vi.spyOn(Storage.prototype, 'setItem')
   act(() => current.beginResize())
   act(() => current.setNavWidth(280))
   act(() => current.setNavWidth(310))
   expect(persist).not.toHaveBeenCalled()
   act(() => current.endResize())
   expect(persist).toHaveBeenCalledTimes(1)
   expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).navWidth).toBe(310)
 })
 it('retains editor and assistant instances and input while collapsing, resizing and switching layout presets', () => {
   let resize: ResizeObserverCallback = () => {}
   vi.stubGlobal('ResizeObserver', class { constructor(callback: ResizeObserverCallback) { resize = callback } observe() {} disconnect() {} })
   const mounts = { editor: vi.fn(), assistant: vi.fn() }
   function Stateful({ id }: { id: keyof typeof mounts }) {
     useEffect(() => { mounts[id]() }, [id])
     return <input aria-label={id} defaultValue="" />
   }
   let current!: WorkbenchLayoutController
   function Harness() {
     current = useWorkbenchLayoutPrefs()
     const [pane, setPane] = useState<'navigation' | 'chat' | 'workbench'>('workbench')
     return <WorkspaceGrid layout={current} mobilePane={pane} selectPane={setPane}
       resources={<div>Resources</div>} content={<Stateful id="editor" />} assistant={<Stateful id="assistant" />} />
   }
   const { container } = render(<Harness />)
   const editor = screen.getByLabelText('editor'); const assistant = screen.getByLabelText('assistant')
   fireEvent.change(editor, { target: { value: 'unsaved content' } })
   fireEvent.change(assistant, { target: { value: 'ongoing task prompt' } })
   act(() => { current.toggleNav(); current.toggleChatClosed(); current.toggleContentClosed() })
   expect(container.querySelector('.workspace-grid')?.getAttribute('data-chat-closed')).toBe('true')
   expect(container.querySelectorAll('.workspace-grid-splitter:not([hidden])')).toHaveLength(0)
   act(() => resize([{ contentRect: { width: 650 } }] as ResizeObserverEntry[], {} as ResizeObserver))
   act(() => current.applyPreset('content'))
   act(() => current.applyPreset('standard'))
   act(() => current.applyPreset('content-ai'))
   expect(container.querySelector('.workspace-region--assistant')).toHaveAttribute('data-dock', 'bottom')
   act(() => current.toggleNav())
   expect(container.querySelector('.workspace-grid')).toHaveAttribute('data-drawer', 'true')
   expect(current.prefs.navCollapsed).toBe(true)
   fireEvent.keyDown(window, { key: 'Escape' })
   expect(container.querySelector('.workspace-grid')).toHaveAttribute('data-drawer', 'false')
   act(() => resize([{ contentRect: { width: 1300 } }] as ResizeObserverEntry[], {} as ResizeObserver))
   expect(container.querySelector('.workspace-region--assistant')).toHaveAttribute('data-dock', 'right')
   expect(screen.getByLabelText('editor')).toBe(editor)
   expect(screen.getByLabelText('assistant')).toBe(assistant)
   expect(editor).toHaveValue('unsaved content')
   expect(assistant).toHaveValue('ongoing task prompt')
   expect(mounts.editor).toHaveBeenCalledTimes(1)
   expect(mounts.assistant).toHaveBeenCalledTimes(1)
 })
 it('moves typing into the narrow drawer and restores a selected draft on Escape', async () => {
   let current!: WorkbenchLayoutController
   function Harness() {
     current = useWorkbenchLayoutPrefs()
     return <WorkspaceGrid layout={current} mobilePane="workbench" selectPane={vi.fn()}
       resources={<><div hidden><input aria-label="closed" /></div><input aria-label="search" /></>}
       content={<div />} assistant={<textarea defaultValue="本周三观察" aria-label="draft" />} />
   }
   render(<Harness />)
   act(() => current.setAvailableWidth(650))
   const draft = screen.getByLabelText<HTMLTextAreaElement>('draft')
   draft.focus()
   draft.setSelectionRange(1, 3, 'backward')
   act(() => current.toggleNav())
   const search = screen.getByLabelText('search')
   expect(search).toHaveFocus()
   fireEvent.keyDown(search, { key: 'Escape', keyCode: 229 })
   expect(current.navVisible).toBe(true)
   fireEvent.keyDown(search, { key: 'Escape' })
   await waitFor(() => expect(draft).toHaveFocus())
   expect([draft.selectionStart, draft.selectionEnd, draft.selectionDirection]).toEqual([1, 3, 'backward'])
 })
 it('renders only actual document tabs and uses document identity to select and close them', () => {
   const setActiveTab = vi.fn(); const closeTab = vi.fn(async () => true)
   const props = {
     state: { lesson: null, busy: false },
     actions: { run: async (action: () => Promise<void>) => action(), setMobilePane: vi.fn() },
     tabs: { tabs: [], activeTab: '', setActiveTab, closeTab },
   } as unknown as LessonWorkspaceViewProps
   function Harness({ current }: { current: LessonWorkspaceViewProps }) {
     const layout = useWorkbenchLayoutPrefs()
     return <WorkspaceDocumentTabs props={current} layout={layout} />
   }
   const result = render(<Harness current={props} />)
   expect(screen.queryAllByRole('tab')).toHaveLength(0)
   const tab = { id: 'course-2', documentId: 'course-2', kind: 'document' as const, glx: true, path: '', name: '未命名 H5 演示', dirty: true, lesson: null }
   result.rerender(<Harness current={{ ...props, tabs: { ...props.tabs, tabs: [tab] } }} />)
   fireEvent.click(screen.getByRole('tab', { name: /未命名 H5 演示/ }))
   expect(setActiveTab).toHaveBeenCalledWith('course-2')
   fireEvent.click(screen.getByRole('button', { name: '关闭 未命名 H5 演示' }))
   expect(closeTab).toHaveBeenCalledWith(tab)
 })

})
