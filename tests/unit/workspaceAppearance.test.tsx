import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppearancePicker } from '../../src/renderer/lessonWorkspace/view/AppearancePicker'
import { WorkspaceStart } from '../../src/renderer/lessonWorkspace/view/WorkspaceStart'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'
import { readAppearance } from '../../src/renderer/ui/workbenchAppearance'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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
  const host = {
    state: { workspace: null, recent: ['D:/课例', 'D:/资料'], busy: false },
    actions: { run: (work: () => Promise<void>) => work(), openWorkspace: vi.fn(), newCourse: vi.fn() },
    tabs: { createMarkdown: vi.fn(), createText: vi.fn(), createHtml: vi.fn() },
    onImportFlow: vi.fn(), onImportHtml: vi.fn(),
  } as unknown as LessonWorkspaceViewProps
  const revealFiles = vi.fn(), pickPptx = vi.fn(), openStudio = vi.fn()
  const start = () => <WorkspaceStart host={host} revealFiles={revealFiles} pickPptx={pickPptx} openStudio={openStudio} />
  const view = render(start())
  const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
  for (const name of ['工作流画布', '新建 果铃工程', '新建 MD 文档', '新建 TXT 文档', '新建 HTML 网页']) {
    fireEvent.click(home.getByRole('button', { name }))
  }
  for (const action of [openStudio, host.actions.newCourse, host.tabs.createMarkdown, host.tabs.createText, host.tabs.createHtml]) expect(action).toHaveBeenCalledOnce()
  fireEvent.click(home.getByLabelText('导入'))
  fireEvent.click(home.getByRole('menuitem', { name: /PowerPoint/ }))
  expect(pickPptx).toHaveBeenCalledOnce()
  fireEvent.click(home.getByTitle('D:/资料'))
  expect(host.actions.openWorkspace).toHaveBeenCalledWith('D:/资料', false, revealFiles)
  expect(revealFiles).not.toHaveBeenCalled()
  vi.mocked(host.actions.openWorkspace).mock.calls[0]![2]!()
  host.state.workspace = 'D:/资料'
  view.rerender(start())
  await waitFor(() => expect(revealFiles).toHaveBeenCalledOnce())
  expect(home.queryByTitle('D:/资料')).not.toBeInTheDocument()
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
