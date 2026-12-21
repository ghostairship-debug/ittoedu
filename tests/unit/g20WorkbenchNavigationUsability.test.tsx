import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceChrome } from '../../src/renderer/lessonWorkspace/view/WorkspaceChrome'
import { WorkspaceResources } from '../../src/renderer/lessonWorkspace/view/WorkspaceResources'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function renderWorkspace(workspace: string | null = '/workspace') {
  vi.stubGlobal('desktopAPI', { execution: {} })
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
      studioReference: { current: null }, studioHost: null, mountStudio: vi.fn(), welcomeActions: null, expanded: false, expand: vi.fn(), setExpanded: vi.fn(),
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
  it('keeps the workspace picker accessible across manual collapse and layout presets', async () => {
    renderWorkspace()
    const sidebar = screen.getByRole('navigation', { name: '工作空间导航' })
    const header = screen.getByRole('banner', { name: '工作台工具栏' })
    const toggle = screen.getByRole('button', { name: '侧边栏' })
    expect(within(header).getByLabelText('切换工作空间')).toBeInTheDocument()
    expect(within(sidebar).queryByLabelText('切换工作空间')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(within(header).getByLabelText('切换工作空间')).toBeInTheDocument()
    expect(screen.getAllByLabelText('切换工作空间')).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('布局'))
    fireEvent.click(screen.getByRole('button', { name: '标准工作台' }))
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
    fireEvent.click(header.getByRole('button', { name: '自然语言创作' }))
    const tools = within(screen.getByRole('group', { name: '可用创作工具' }))
    expect(tools.getAllByRole('button').map(item => item.textContent)).toEqual(['工作流画布','设计画布','分镜剪辑','定时任务','项目资料'])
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
    fireEvent.click(screen.getByRole('button', { name: '自然语言创作' }))
    fireEvent.click(screen.getByRole('button', { name: '分镜剪辑' }))
    expect(screen.getByRole('tab', { name: '分镜剪辑' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const search = screen.getByLabelText('搜索文件名、路径或命令')
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.change(search, { target: { value: '定时' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('tab', { name: '定时任务' })).toHaveAttribute('aria-selected', 'true')
  })
})
