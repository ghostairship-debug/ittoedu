import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceChrome } from '../../src/renderer/lessonWorkspace/view/WorkspaceChrome'
import { DEFAULT_PREFS, type WorkbenchLayoutController } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'

afterEach(cleanup)

describe('workspace switcher with long recent history', () => {
  it('opens a searchable project list once from home and does not reveal a different draft after a failed open', async () => {
    const files = ['甲班', '乙班'].map(dir => ({ path: '/' + dir + '/资料/课堂.glx', name: '课堂.glx', lastOpenedAt: 1 }))
    const glx = vi.fn(async () => files)
    const recentProjectsRef = createRef<() => void>()
    const showDocument = vi.fn()
    const surface = { mode: 'home', studioTabs: [], recentProjectsRef, showDocument } as unknown as WorkbenchSurface
    // The controller reports errors separately and resolves even if opening the file failed.
    const openFile = vi.fn(async () => {})
    const props = {
      tabs: { activeTab: 'b', tabs: [{ ...files[1], id: 'b', kind: 'document', glx: true }] },
      state: { recent: [] }, actions: { openFile },
    } as unknown as LessonWorkspaceViewProps
    vi.stubGlobal('desktopAPI', { glx })
    try {
      render(<WorkbenchSurfaceContext.Provider value={surface}>
        <button type="button" onClick={() => recentProjectsRef.current?.()}>首页最近工程</button>
        <WorkspaceChrome props={props} layout={{ prefs: DEFAULT_PREFS } as WorkbenchLayoutController} />
      </WorkbenchSurfaceContext.Provider>)
      expect(glx).not.toHaveBeenCalled()
      act(() => recentProjectsRef.current?.())
      const first = await screen.findByTitle(files[0].path)
      const input = screen.getByRole('searchbox', { name: '搜索最近工程' })
      expect(input).toHaveFocus()
      expect(glx).toHaveBeenCalledTimes(1)
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
      expect(openFile).not.toHaveBeenCalled()
      fireEvent.keyDown(input, { key: 'ArrowDown' })
      expect(first).toHaveFocus()
      fireEvent.keyDown(first, { key: 'ArrowDown' })
      const second = within(screen.getByRole('group', { name: '最近使用的工程' })).getByTitle(files[1].path)
      expect(second).toHaveFocus()
      fireEvent.keyDown(second, { key: 'ArrowUp' })
      expect(first).toHaveFocus()
      await act(async () => { fireEvent.click(first) })
      expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ path: files[0].path }))
      expect(showDocument).not.toHaveBeenCalled()
      const home = screen.getByRole('button', { name: '首页最近工程' })
      home.focus()
      fireEvent.click(home)
      const item = await screen.findByRole('button', { name: /课堂.glx.*乙班/ })
      expect(within(item).getByText('乙班')).toBeVisible()
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(home).toHaveFocus()
      fireEvent.click(home)
      fireEvent.click(await screen.findByRole('button', { name: /课堂.glx.*乙班/ }))
      expect(showDocument).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('distinguishes same-name workspace rows and removal buttons even after filtering or moving a folder', () => {
    const recent = ['/新位置/甲班/备课', '/以前/乙班/资料/备课', '/以前/丙班/资料/备课']
    const removeWorkspace = vi.fn(async () => {})
    const props = { tabs: { tabs: [] }, state: { recent },
      actions: { run: (action: () => Promise<void>) => action(), removeWorkspace } } as unknown as LessonWorkspaceViewProps
    render(<WorkspaceChrome props={props} layout={{ prefs: DEFAULT_PREFS } as WorkbenchLayoutController} />)
    fireEvent.click(screen.getByLabelText('切换工作空间'))
    const group = within(screen.getByRole('group', { name: '最近使用的工作空间' }))
    for (const [index, label] of ['甲班', '乙班', '丙班'].entries()) {
      expect(within(group.getByTitle(recent[index]!)).getByText(label)).toBeVisible()
      expect(group.getByRole('button', { name: new RegExp('删除工作空间 ' + label) })).toBeVisible()
    }
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索最近工作空间' }), { target: { value: '甲班' } })
    expect(within(group.getByTitle(recent[0]!)).getByText('甲班')).toBeVisible()
    fireEvent.click(group.getByRole('button', { name: '删除工作空间 甲班 / 备课' }))
    expect(removeWorkspace).toHaveBeenCalledExactlyOnceWith(recent[0])
  })

  it('keeps IME confirmation in workspace search and returns to the switcher on Escape', () => {
    const run = vi.fn()
    const props = { tabs: { tabs: [] }, state: { recent: ['/甲/资料', '/乙/资料'] }, actions: { run } } as unknown as LessonWorkspaceViewProps
    render(<WorkspaceChrome props={props} layout={{ prefs: DEFAULT_PREFS } as WorkbenchLayoutController} />)
    const trigger = screen.getByLabelText('切换工作空间')
    fireEvent.click(trigger)
    const input = screen.getByRole('searchbox', { name: '搜索最近工作空间' })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(run).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    const target = within(screen.getByRole('group', { name: '最近使用的工作空间' })).getByTitle('/乙/资料')
    expect(target).toHaveFocus()
    fireEvent.keyDown(target, { key: 'Escape' })
    expect(trigger).toHaveFocus()
    expect(trigger.parentElement).not.toHaveAttribute('open')
  })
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
      fireEvent.change(input, { target: { value: '乙\\课堂.glx' } })
      expect(screen.queryByText(files[0].path)).toBeNull()
      expect(screen.getByText(files[1].path)).toBeVisible()
      fireEvent.change(input, { target: { value: '' } })
      const remove = screen.getByRole('button', { name: '移除最近工程 ' + files[0].path })
      remove.focus()
      fireEvent.click(remove)
      await screen.findByText(files[1].path)
      expect(screen.queryByText(files[0].path)).toBeNull()
      expect(input).toHaveFocus()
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
    expect(openWorkspace).toHaveBeenCalledWith(undefined, false, expect.any(Function))
    fireEvent.click(screen.getByLabelText('切换工作空间'))
    fireEvent.click(screen.getByRole('button', { name: '新建工作空间' }))
    expect(openWorkspace).toHaveBeenCalledWith(undefined, true, expect.any(Function))
  })

  it('restores the prior text input only when the folder picker is cancelled and focus has not moved on', async () => {
    let finish!: (opened: boolean) => void
    const openWorkspace = (_path: undefined, _create: boolean, onOpened: () => void) =>
      new Promise<void>(resolve => { finish = opened => { if (opened) onOpened(); resolve() } })
    const props = {
      tabs: { tabs: [] }, state: { workspace: '/current', recent: ['/current'] },
      actions: { run: (action: () => Promise<void>) => action(), openWorkspace },
    } as unknown as LessonWorkspaceViewProps
    render(<><textarea aria-label="原稿" defaultValue="七只白鹭" /><input aria-label="其它输入" />
      <WorkspaceChrome props={props} layout={{ prefs: DEFAULT_PREFS } as WorkbenchLayoutController} /></>)
    const draft = screen.getByLabelText('原稿') as HTMLTextAreaElement
    const trigger = screen.getByLabelText('切换工作空间')
    const choose = () => {
      draft.focus(); draft.setSelectionRange(2, 4)
      trigger.focus(); fireEvent.click(trigger)
      const button = screen.getByRole('button', { name: '选择其他工作空间文件夹…' })
      button.focus(); fireEvent.click(button)
    }
    choose()
    await act(async () => finish(false))
    expect(draft).toHaveFocus()
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([2, 4])
    choose()
    await act(async () => finish(true))
    expect(trigger).toHaveFocus()
    choose()
    const other = screen.getByLabelText('其它输入')
    other.focus()
    await act(async () => finish(false))
    expect(other).toHaveFocus()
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
