import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceChrome } from '../../src/renderer/lessonWorkspace/view/WorkspaceChrome'
import { DEFAULT_PREFS, type WorkbenchLayoutController } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'

afterEach(cleanup)

describe('workspace switcher with long recent history', () => {
  it('按完整路径显示、搜索并打开同名的最近工程', async () => {
    const openFile = vi.fn(async () => {})
    const files = ['甲', '乙'].map(dir => ({ path: '/workspace/' + dir + '/课堂.glx', name: '课堂.glx', lastOpenedAt: 1 }))
    const glx = vi.fn(async ({ forget }: { forget?: string }) => files.filter(f => f.path !== forget))
    vi.stubGlobal('desktopAPI', { glx })
    try {
      const props = { tabs: { tabs: [] }, state: { workspace: '/workspace', recent: ['/workspace'] },
        actions: { openFile } } as unknown as LessonWorkspaceViewProps
      const layout = { prefs: DEFAULT_PREFS } as WorkbenchLayoutController
      render(<WorkspaceChrome props={props} layout={layout} />)
      expect(glx).not.toHaveBeenCalled()
      fireEvent.click(screen.getByLabelText('切换工作空间'))
      fireEvent.click(screen.getByRole('button', { name: '最近工程' }))
      await screen.findByText(files[0].path)
      expect(screen.getAllByText('课堂.glx')).toHaveLength(2)
      const input = screen.getByRole('searchbox', { name: '搜索最近工程' })
      fireEvent.change(input, { target: { value: '乙' } })
      expect(screen.queryByText(files[0].path)).toBeNull()
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(openFile).toHaveBeenCalledExactlyOnceWith({ kind: 'file', name: '课堂.glx', path: files[1].path })
    } finally { vi.unstubAllGlobals() }
  })

  it('keeps folder selection and creation in a separate accessible action area', () => {
    const openWorkspace = vi.fn(async () => {})
    const run = vi.fn(async (action: () => Promise<void>) => action())
    const props = {
      tabs: { tabs: [] },
      state: { workspace: '/workspace/current', recent: Array.from({ length: 30 }, (_, index) => `/workspace/recent-${index}`) },
      actions: { run, openWorkspace, setMobilePane: vi.fn() },
    } as unknown as LessonWorkspaceViewProps
    const layout = { prefs: DEFAULT_PREFS } as WorkbenchLayoutController
    render(<WorkspaceChrome props={props} layout={layout} />)

    fireEvent.click(screen.getByLabelText('切换工作空间'))
    const recent = screen.getByRole('group', { name: '最近使用的工作空间' })
    expect(recent.querySelectorAll('button[aria-pressed]')).toHaveLength(30)
    const search = screen.getByRole('searchbox', { name: '搜索最近工作空间' })
    fireEvent.change(search, { target: { value: 'Recent-25' } })
    expect(recent.querySelectorAll('button[aria-pressed]')).toHaveLength(1)
    expect(recent).toHaveTextContent('/workspace/recent-25')
    const choose = screen.getByRole('button', { name: '选择其他工作空间文件夹…' })
    const create = screen.getByRole('button', { name: '新建工作空间' })
    expect(recent.contains(choose)).toBe(false)
    expect(recent.contains(create)).toBe(false)
    expect(choose.parentElement).toBe(create.parentElement)

    fireEvent.click(choose)
    expect(openWorkspace).toHaveBeenCalledWith()
    fireEvent.click(screen.getByLabelText('切换工作空间'))
    fireEvent.click(screen.getByRole('button', { name: '新建工作空间' }))
    expect(openWorkspace).toHaveBeenCalledWith(undefined, true)
  })

  it('removes an inactive workspace without switching or closing the menu', () => {
    const openWorkspace = vi.fn(async () => {})
    const removeWorkspace = vi.fn(async () => {})
    const run = vi.fn(async (action: () => Promise<void>) => action())
    const props = {
      tabs: { tabs: [] },
      state: { workspace: '/workspace/current', recent: ['/workspace/current', '/workspace/recent-0'] },
      actions: { run, openWorkspace, removeWorkspace, setMobilePane: vi.fn() },
    } as unknown as LessonWorkspaceViewProps
    const layout = { prefs: DEFAULT_PREFS } as WorkbenchLayoutController
    render(<WorkspaceChrome props={props} layout={layout} />)

    fireEvent.click(screen.getByLabelText('切换工作空间'))
    fireEvent.click(screen.getByRole('button', { name: '删除工作空间 recent-0' }))

    expect(removeWorkspace).toHaveBeenCalledExactlyOnceWith('/workspace/recent-0')
    expect(openWorkspace).not.toHaveBeenCalled()
    expect(screen.getByLabelText('切换工作空间').parentElement).toHaveAttribute('open')
    expect(screen.getByRole('button', { name: '选择其他工作空间文件夹…' })).toBeVisible()
    expect(screen.getByRole('button', { name: '新建工作空间' })).toBeVisible()
  })
})
