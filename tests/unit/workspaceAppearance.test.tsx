import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppearancePicker } from '../../src/renderer/lessonWorkspace/view/AppearancePicker'
import { WorkspaceStart } from '../../src/renderer/lessonWorkspace/view/WorkspaceStart'
import { WorkspaceCreateMenu } from '../../src/renderer/lessonWorkspace/view/OfficeCreateMenu'
import type { WorkbenchLayoutController } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'
import { readAppearance } from '../../src/renderer/ui/workbenchAppearance'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  delete document.documentElement.dataset.appearance
})

it('keeps system preference as the default and restores an explicit appearance when the toolbar remounts', () => {
  const { unmount } = render(<AppearancePicker />)
  const choice = (name: string) => screen.getByRole('button', { name })
  expect(choice('跟随系统')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(choice('深色'))
  expect(document.documentElement.dataset.appearance).toBe('dark')
  unmount()
  render(<AppearancePicker />)
  expect(choice('深色')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(choice('浅色'))
  expect(readAppearance()).toBe('light')
  fireEvent.click(choice('跟随系统'))
  expect(readAppearance()).toBe('system')
})

it('a disabled preferences store does not block appearance or prevent the project from opening', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable') })
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('unavailable') })
  const { unmount } = render(<AppearancePicker />)
  fireEvent.click(screen.getByRole('button', { name: '深色' }))
  expect(document.documentElement.dataset.appearance).toBe('dark')
  unmount()
  render(<AppearancePicker />)
  expect(screen.getByRole('button', { name: '深色' })).toHaveAttribute('aria-pressed', 'true')
})

it('the home actions reuse document and import handlers and only reveal files after a workspace is selected', async () => {
  vi.stubGlobal('desktopAPI', { pickWorkspaceFile: vi.fn() })
  const host = {
    state: { workspace: null, recent: ['D:/课例', 'D:/资料'], busy: false },
    actions: { run: (work: () => Promise<void>) => work(), openWorkspace: vi.fn(), newCourse: vi.fn(), importGlx: vi.fn(async () => true) },
    tabs: { tabs: [], createMarkdown: vi.fn(), createText: vi.fn(), createHtml: vi.fn() },
  } as unknown as LessonWorkspaceViewProps
  const revealFiles = vi.fn(), openStudio = vi.fn()
  const start = () => <WorkspaceStart host={host} revealFiles={revealFiles} openStudio={openStudio} />
  const view = render(start())
  const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
  const files = within(home.getByRole('group', { name: '打开与导入' }))
  const choices = files.getAllByRole('button')
  expect(choices.map(button => button.getAttribute('aria-label'))).toEqual(['打开文件', '打开文件夹', '用已有文件新建果铃工程'])
  expect(choices[0]).toHaveTextContent('打开文件直接查看或编辑原件')
  expect(choices[1]).toHaveTextContent('打开文件夹')
  expect(choices[2]).toHaveTextContent('用文件新建工程保留原文件')
  expect(home.queryByRole('button', { name: /自然语言创作|旧版 PPT|添加对话资料/ })).toBeNull()
  expect(home.queryByRole('button', { name: '新建 MD 文档' })).toBeNull()
  for (const name of ['工作流画布', '新建 果铃工程', '新建 HTML 网页', '更多格式', '新建 MD 文档', '新建 TXT 文档']) {
    fireEvent.click(home.getByRole('button', { name }))
  }
  for (const action of [openStudio, host.actions.newCourse, host.tabs.createMarkdown, host.tabs.createText, host.tabs.createHtml]) expect(action).toHaveBeenCalledOnce()
  expect(openStudio).toHaveBeenCalledWith('board')
  const original = files.getByRole('button', { name: '用已有文件新建果铃工程' })
  expect(original).toHaveAccessibleDescription('将 PPT、Word、Excel、网页、文本、图片或音视频放进新工程，保留原文件')
  fireEvent.click(original)
  expect(host.actions.importGlx).toHaveBeenCalledExactlyOnceWith()
  const recent = within(home.getByRole('navigation', { name: '继续编辑' }))
  fireEvent.click(recent.getByTitle('D:/资料'))
  expect(host.actions.openWorkspace).toHaveBeenCalledWith('D:/资料', false, revealFiles)
  expect(revealFiles).not.toHaveBeenCalled()
  vi.mocked(host.actions.openWorkspace).mock.calls[0]![2]!()
  host.state.workspace = 'D:/资料'
  view.rerender(start())
  await waitFor(() => expect(revealFiles).toHaveBeenCalledOnce())
  expect(recent.getByRole('button', { name: '当前工作区' })).toHaveAttribute('title', 'D:/资料')
  expect(recent.queryByRole('button', { name: '资料' })).not.toBeInTheDocument()
})

it('shows the distinguishing workspace folder on same-name home cards and opens the exact selection', () => {
  const openWorkspace = vi.fn()
  const recent = ['甲班', '乙班', '丙班'].map(room => 'D:/' + room + '/公开课资料/第三单元/备课归档')
  const host = { state: { recent }, tabs: { tabs: [] },
    actions: { openWorkspace, run: (action: () => Promise<void>) => action() } } as unknown as LessonWorkspaceViewProps
  render(<WorkspaceStart host={host} revealFiles={vi.fn()} />)
  const cards = within(screen.getByRole('navigation', { name: '继续编辑' }))
  const choice = cards.getByTitle(recent[1]!)
  expect(within(choice).getByText('乙班')).toBeVisible()
  expect(choice).toHaveAccessibleName('打开工作空间 ' + recent[1])
  fireEvent.click(choice)
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith(recent[1], false, expect.any(Function))
})

it('reveals the imported project from the tab menu only after the native selection succeeds', async () => {
  const importGlx = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const run = vi.fn((work: () => Promise<void>) => work())
  const host = { state: { recent: [] }, actions: { run, importGlx }, tabs: { tabs: [] } } as unknown as LessonWorkspaceViewProps
  const showDocument = vi.fn()
  const surface = { showDocument } as unknown as WorkbenchSurface
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <WorkspaceCreateMenu props={host} layout={{} as WorkbenchLayoutController} />
  </WorkbenchSurfaceContext.Provider>)
  const choose = async () => {
    fireEvent.click(screen.getByLabelText('新建标签页'))
    fireEvent.click(screen.getByRole('button', { name: '用已有文件新建果铃工程' }))
    await run.mock.results.at(-1)!.value
  }
  await choose()
  expect(importGlx).toHaveBeenCalledOnce()
  expect(showDocument).not.toHaveBeenCalled()
  await choose()
  expect(importGlx).toHaveBeenCalledTimes(2)
  expect(showDocument).toHaveBeenCalledOnce()
})

it('opens only a selected file, preserving the active view and composer draft on cancel', async () => {
  const pickWorkspaceFile = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('D:\\作品\\计划.glx')
  vi.stubGlobal('desktopAPI', { pickWorkspaceFile })
  const host = {
    state: { workspace: null, recent: [], busy: false },
    actions: { run: (work: () => Promise<void>) => work(), openFile: vi.fn() },
    tabs: { tabs: [] }, renderAssistant: vi.fn(),
  } as unknown as LessonWorkspaceViewProps
  const showDocument = vi.fn()
  const surface = { composerRef: { current: null }, showDocument } as unknown as WorkbenchSurface
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <WorkspaceStart host={host} revealFiles={vi.fn()} />
    <textarea ref={surface.composerRef} defaultValue="保留这份草稿"/>
  </WorkbenchSurfaceContext.Provider>)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  surface.composerRef!.current!.setSelectionRange(2, 4, 'backward')
  click('打开文件')
  await vi.waitFor(() => expect(pickWorkspaceFile).toHaveBeenCalledOnce())
  await waitFor(() => expect(surface.composerRef?.current).toHaveFocus())
  expect(surface.composerRef?.current).toMatchObject({ selectionStart: 2, selectionEnd: 4, selectionDirection: 'backward' })
  expect(surface.composerRef?.current).toHaveValue('保留这份草稿')
  expect(host.actions.openFile).not.toHaveBeenCalled()
  expect(showDocument).not.toHaveBeenCalled()
  click('打开文件')
  await waitFor(() => expect(host.actions.openFile).toHaveBeenCalledWith({ kind: 'file', name: '计划.glx', path: 'D:\\作品\\计划.glx' }))
})

it('collapsing Office tools keeps drafts, file commands and keyboard search available', async () => {
  const { DocxFileEditor } = await import('../../src/renderer/documentFiles/office/DocxFileEditor')
  const onEdit = vi.fn()
  render(<DocxFileEditor name="记录.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} snapshot={{
    binding: { path: '记录.docx', fileVersion: '1', bindingVersion: 1 },
    history: { undoDepth: 0, redoDepth: 0, entries: [] }, bytes: new Uint8Array(),
    inspection: { format: 'docx', paragraphs: [{ index: 0, text: '示例文字', editable: true }], tables: [] },
  }} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const home = screen.getByRole('tab', { name: '开始' })
  const insert = screen.getByRole('tab', { name: '插入' })
  fireEvent.keyDown(home, { key: 'ArrowRight' })
  expect(insert).toHaveFocus()
  const toolbar = screen.getByRole('toolbar', { name: 'Word 插入与导航' })
  const link = screen.getByLabelText('链接地址')
  fireEvent.change(link, { target: { value: 'https://example.org/' } })
  fireEvent.keyDown(link, { key: 'Escape' })
  expect(insert).toHaveFocus()
  fireEvent.click(home)
  expect(toolbar).not.toBeVisible()
  fireEvent.click(insert)
  click('收起工具栏')
  expect(toolbar).not.toBeVisible()
  expect(screen.getByRole('button', { name: '保存' })).toBeVisible()
  fireEvent.keyDown(screen.getByLabelText('记录.docx Word 编辑器'), { ctrlKey: true, key: 'f' })
  expect(screen.getByLabelText('查找文字')).toBeVisible()
  click('展开工具栏')
  expect(toolbar).toBeVisible()
  expect(insert).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByLabelText('链接地址')).toHaveValue('https://example.org/')
  expect(onEdit).not.toHaveBeenCalled()
})
