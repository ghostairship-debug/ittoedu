import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceChrome } from '../../src/renderer/lessonWorkspace/view/WorkspaceChrome'
import { WorkspaceResources } from '../../src/renderer/lessonWorkspace/view/WorkspaceResources'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { STORAGE_KEY, useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function renderWorkspace(workspace: string | null = '/workspace', picker?: () => void) {
  vi.stubGlobal('desktopAPI', { execution: {}, workflowLibrary: picker && {} })
  const setActiveTab = vi.fn()
  const props = {
    state: { workspace, recent: [], treeVersion: 0 },
    actions: { setMobilePane: vi.fn() },
    operation: vi.fn(async () => ({ entries: [] })),
    tabs: {
      activeTab: 'file-1', setActiveTab,
      tabs: [{ id: 'file-1', name: '策划.md', path: '/workspace/策划.md', kind: 'document' }],
    },
  } as unknown as LessonWorkspaceViewProps
  function Harness() {
    const layout = useWorkbenchLayoutPrefs()
    const [mode, setMode] = useState<WorkbenchSurface['mode']>('document')
    const [section, setSection] = useState<WorkbenchSurface['section']>(null)
    const surface: WorkbenchSurface = {
      workflowPicker: { current: picker ?? null }, studioReference: { current: null }, studioHost: null, mountStudio: vi.fn(), welcomeActions: null, expanded: false, expand: vi.fn(), setExpanded: vi.fn(),
      mode, section, studioTabs: section ? [section] : [], hasDocument: true,
      studioTitle: section === 'design' ? '海岸来信' : undefined,
      showChat: () => setMode('home'),
      showDocument: () => setMode('document'),
      openStudio: (next: WorkbenchSurface['section']) => { setSection(next); setMode('studio') },
      closeStudio: () => { setSection(null); setMode('document') },
    }
    return <WorkbenchSurfaceContext.Provider value={surface}>
      <WorkspaceChrome props={props} layout={layout} />
      <WorkspaceResources props={props} layout={layout} />
    </WorkbenchSurfaceContext.Provider>
  }
  render(<Harness />)
  return setActiveTab
}

describe('persistent workbench navigation', () => {
  it('opens the assistant workflow picker from workspace resources', () => {
    const picker = vi.fn()
    renderWorkspace('/workspace', picker)
    fireEvent.click(screen.getByRole('button', { name: '工作流' }))
    expect(picker).toHaveBeenCalledOnce()
  })

  it('keeps the chosen right-side preset visible in a narrow window and returns keyboard focus after reset', () => {
    vi.stubGlobal('innerWidth', 658)
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ navCollapsed: true, assistantDock: 'right' }))
    renderWorkspace()
    const trigger = screen.getByLabelText('布局')
    fireEvent.click(trigger)
    const selected = screen.getByRole('button', { name: '内容＋果铃AI' })
    expect(selected).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('右侧对话暂放底部，拉宽窗口后恢复')).toBeVisible()
    const reset = screen.getByRole('button', { name: '恢复默认布局' })
    reset.focus(); fireEvent.click(reset)
    expect(trigger).toHaveFocus()
    expect(selected).not.toBeInTheDocument()
  })

  it('routes header and Ctrl+K to the active GLX with live workbench actions', () => {
    const openGlxSearch = vi.fn(), select = vi.fn(), searchFiles = vi.fn(), applyGlxLayout = vi.fn()
    const saveTab = vi.fn(async () => true)
    const props = {
      state: { workspace: '/workspace', recent: [] }, actions: { run: (action: () => Promise<void>) => action() }, workspaceFiles: vi.fn(),
      tabs: {
        activeTab: 'a', setActiveTab: select, saveTab, activeDocumentTarget: () => ({ getEditor: () => ({ openGlxSearch, applyGlxLayout }) }),
        tabs: [
          { id: 'a', kind: 'document', glx: true, name: '同名.glx', path: '/workspace/A/同名.glx' },
          { id: 'b', kind: 'document', glx: true, name: '同名.glx', path: '/workspace/B/同名.glx' },
        ],
      },
    } as unknown as LessonWorkspaceViewProps
    const surface = { mode: 'document', showDocument: vi.fn(), studioTabs: [], fileSearch: { current: searchFiles } } as unknown as WorkbenchSurface
    function Harness() { return <WorkspaceChrome props={props} layout={useWorkbenchLayoutPrefs()} /> }
    render(<WorkbenchSurfaceContext.Provider value={surface}><Harness /></WorkbenchSurfaceContext.Provider>)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, keyCode: 229 })
    expect(openGlxSearch).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const summary = screen.getByLabelText('搜索与替换')
    fireEvent.click(summary)
    expect(openGlxSearch).toHaveBeenCalledTimes(2)
    expect(summary.closest('details')).not.toHaveAttribute('open')
    const commands = openGlxSearch.mock.calls[0]![0] as { label: string; run(query?: string): void }[]
    commands.find(entry => entry.label.includes('/B/同名.glx'))!.run()
    expect(select).toHaveBeenCalledWith('b')
    act(() => commands.find(entry => entry.label === '搜索工作空间文件')!.run('笔记'))
    expect(searchFiles).toHaveBeenCalledWith('笔记')
    fireEvent.contextMenu(screen.getAllByRole('tab')[1]!)
    fireEvent.click(screen.getByRole('menuitem', { name: '另存为…' }))
    expect(saveTab).toHaveBeenCalledExactlyOnceWith('b', true, expect.any(Function))
    fireEvent.click(screen.getByLabelText('布局'))
    fireEvent.click(screen.getByRole('button', { name: '专注内容' }))
    expect(applyGlxLayout).toHaveBeenLastCalledWith('content')
    fireEvent.click(screen.getByRole('button', { name: '退出专注' }))
    expect(applyGlxLayout).toHaveBeenLastCalledWith('standard')
    fireEvent.click(screen.getByLabelText('布局'))
    fireEvent.click(screen.getByRole('button', { name: '开发布局' }))
    expect(applyGlxLayout).toHaveBeenLastCalledWith('developer')
  })
  it('matches either path separator and returns keyboard focus to the previous document control on Escape', async () => {
    const select = renderWorkspace()
    const tab = screen.getByRole('tab', { name: '策划.md' })
    const search = screen.getByLabelText('搜索文件名、路径或命令')
    tab.focus()
    fireEvent.keyDown(tab, { key: 'k', ctrlKey: true })
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.change(search, { target: { value: 'workspace\\策划.md' } })
    const result = within(search.closest('details')!).getByTitle('/workspace/策划.md')
    expect(result).toHaveAttribute('aria-current', 'page')
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(result).toHaveFocus()
    fireEvent.keyDown(result, { key: 'Escape' })
    expect(tab).toHaveFocus()
  })
  it('keeps the workspace picker accessible across manual collapse and layout presets', async () => {
    renderWorkspace()
    const sidebar = screen.getByRole('navigation', { name: '工作空间导航' })
    const header = screen.getByRole('banner', { name: '工作台工具栏' })
    const toggle = screen.getByRole('button', { name: '侧边栏' })
    expect(within(header).getByLabelText('切换工作空间')).toBeInTheDocument()
    expect(within(sidebar).queryByLabelText('切换工作空间')).not.toBeInTheDocument()
    expect(fireEvent.mouseDown(toggle)).toBe(false)
    fireEvent.click(toggle)
    expect(within(header).getByLabelText('切换工作空间')).toBeInTheDocument()
    expect(screen.getAllByLabelText('切换工作空间')).toHaveLength(1)
    expect(fireEvent.mouseDown(screen.getByLabelText('布局'))).toBe(false)
    fireEvent.click(screen.getByLabelText('布局'))
    const standard = screen.getByRole('button', { name: '标准工作台' })
    expect(fireEvent.mouseDown(standard)).toBe(false)
    fireEvent.click(standard)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(within(header).getByLabelText('切换工作空间')).toBeInTheDocument()
    fireEvent.click(within(sidebar).getByRole('button', { name: '收起资源管理器' }))
    expect(within(sidebar).getByRole('button', { name: '展开资源管理器' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(sidebar).getByRole('button', { name: '收起会话列表' })).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(screen.getByRole('tab', { name: '策划.md' })).toHaveAttribute('aria-selected', 'true'))
  })

  it('returns to the same file from a tool and chat, and restores the open tool tab', async () => {
    const select = renderWorkspace()
    const header = within(screen.getByRole('banner', { name: '工作台工具栏' }))
    const file = header.getByRole('tab', { name: '策划.md' })
    fireEvent.click(header.getByLabelText('新建标签页'))
    const tools = within(header.getByRole('group', { name: '可用创作工具' }))
    expect(tools.getAllByRole('button').map(item => item.textContent)).toEqual(['设计画布', '分镜剪辑', '工作流画布', '更多'])
    fireEvent.click(tools.getByRole('button', { name: '更多工具' }))
    expect(tools.getAllByRole('button').map(item => item.textContent)).toEqual(['设计画布', '分镜剪辑', '工作流画布', '更多', '定时任务', '项目资料'])
    fireEvent.click(tools.getByRole('button', { name: '设计画布' }))
    const studio = header.getByRole('tab', { name: '设计画布' })
    expect(studio).toHaveTextContent('海岸来信')
    expect(studio).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(file)
    expect(select).toHaveBeenLastCalledWith('file-1')
    expect(file).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(studio)
    expect(studio).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '返回果铃对话' }))
    expect(studio).toHaveAttribute('aria-selected', 'false')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const search = screen.getByLabelText('搜索文件名、路径或命令')
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.change(search, { target: { value: '策划' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(file).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '关闭 设计画布 标签页' }))
    expect(studio).not.toBeInTheDocument()
    expect(file).toHaveAttribute('aria-selected', 'true')
  })

  it('can open studio tools in the default workspace through the menu and command search', async () => {
    renderWorkspace(null)
    fireEvent.click(screen.getByLabelText('新建标签页'))
    const header = within(screen.getByRole('banner', { name: '工作台工具栏' }))
    fireEvent.click(header.getByRole('button', { name: '分镜剪辑' }))
    expect(screen.getByRole('tab', { name: '分镜剪辑' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const search = screen.getByLabelText('搜索文件名、路径或命令')
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.change(search, { target: { value: '定时' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('tab', { name: '定时任务' })).toHaveAttribute('aria-selected', 'true')
  })
})
