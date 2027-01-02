import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { LessonWorkspaceView, type LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/LessonWorkspaceView'
import { useWorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { WorkspaceDocumentTabs } from '../../src/renderer/lessonWorkspace/view/WorkspaceDocumentTabs'
import { STORAGE_KEY } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'

vi.mock('../../src/renderer/lessonWorkspace/view/WorkspaceChrome', () => ({
  WorkspaceChrome: (props: ComponentProps<typeof WorkspaceDocumentTabs>) => {
    const surface = useWorkbenchSurface()!
    return <><WorkspaceDocumentTabs {...props} /><button onClick={() => surface.openStudio('design')}>打开设计画布</button></>
  },
}))
vi.mock('../../src/renderer/lessonWorkspace/view/WorkspaceResources', () => ({ WorkspaceResources: () => null }))
vi.mock('../../src/renderer/lessonWorkspace/view/WorkspaceSessionHost', () => ({ WorkspaceSessionHost: () => null }))
vi.mock('../../src/renderer/workbench/elementCards/ElementTextCards', () => ({ ElementTextCardLayer: () => null }))
vi.mock('../../src/renderer/documentFiles/office/DocxFileEditor', () => ({
  DocxFileEditor: ({ name, onDirtyChange }: { name: string; onDirtyChange(value: boolean): void }) =>
    <input aria-label={name + ' 正文'} onChange={event => onDirtyChange(Boolean(event.target.value))} />,
}))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.removeItem(STORAGE_KEY) })

async function fixture(names: string[]) {
  const officeDocument = vi.fn(async (request: { type: string; path: string }) => ({
    binding: { path: request.path, fileVersion: 'v1', bindingVersion: 1 }, inspection: { format: 'docx', paragraphs: [] },
    history: { undoDepth: 0, redoDepth: 0, entries: [] }, draftDirty: false,
  }))
  vi.stubGlobal('desktopAPI', { officeDocument })
  let tabs!: ReturnType<typeof useDocumentTabsController>
  function App() {
    tabs = useDocumentTabsController({ documentPort: {} as never })
    const props = { tabs, documentPort: {}, state: { lesson: null, workspace: null, mobilePane: 'workbench' },
      actions: { backgroundOpen: vi.fn(), setMobilePane: vi.fn(), run: (task: () => Promise<void>) => task() } } as unknown as LessonWorkspaceViewProps
    return <LessonWorkspaceView {...props} />
  }
  const { container } = render(<App />)
  for (const name of names) await act(async () => { await tabs.openTab({ name, path: name, kind: 'word', lesson: null }) })
  return { shell: container.querySelector('.lesson-workspace-shell')!, officeDocument }
}

const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const prompt = () => screen.getByLabelText('关闭前处理未保存的修改')

it('reveals a dirty active Word tab from chat and keeps the draft on cancel', async () => {
  const { shell, officeDocument } = await fixture(['文稿.docx'])
  const input = screen.getByLabelText('文稿.docx 正文')
  fireEvent.change(input, { target: { value: '尚未保存的输入' } })
  await click('返回果铃对话')
  expect(shell).toHaveAttribute('data-surface', 'home')
  await click('关闭 文稿.docx')
  expect(prompt()).toBeVisible()
  expect(within(prompt()).getByText('保存并关闭')).toBeEnabled()
  expect(within(prompt()).getByText('放弃更改')).toBeEnabled()
  await click('返回果铃对话')
  await click('关闭 文稿.docx')
  expect(prompt()).toBeVisible()
  await click('取消关闭')
  expect(screen.queryByLabelText('关闭前处理未保存的修改')).toBeNull()
  expect(input).toBeVisible()
  expect(input).toHaveValue('尚未保存的输入')
  expect(officeDocument.mock.calls.map(([request]) => request.type)).toEqual(['office-document.open'])
})

it('routes Ctrl+W and Escape to the close prompt, then restores the edited field without saving', async () => {
  const { officeDocument } = await fixture(['文稿.docx'])
  const input = screen.getByLabelText('文稿.docx 正文')
  input.focus()
  fireEvent.change(input, { target: { value: '继续编辑的草稿' } })
  fireEvent.keyDown(input, { key: 'w', ctrlKey: true })
  const cancel = within(prompt()).getByText('取消关闭')
  expect(cancel).toHaveFocus()
  fireEvent.keyDown(cancel, { key: 'Escape', isComposing: true })
  expect(cancel).toHaveFocus()
  // The prompt is inline. A teacher can resume editing while it remains open.
  input.focus()
  fireEvent.change(input, { target: { value: '第二次输入' } })
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'w', ctrlKey: true })
  expect(cancel).toHaveFocus()
  const discard = within(prompt()).getByText('放弃更改')
  discard.focus()
  fireEvent.keyDown(discard, { key: 'Escape' })
  expect(screen.queryByLabelText('关闭前处理未保存的修改')).toBeNull()
  expect(input).toHaveFocus()
  expect(input).toHaveValue('第二次输入')
  expect(officeDocument.mock.calls.map(([request]) => request.type)).toEqual(['office-document.open'])
})

it('stops batch close at the dirty file and exposes its prompt from Studio', async () => {
  const { shell } = await fixture(['先关.docx', '保留.docx', '后续.docx'])
  fireEvent.click(screen.getByRole('tab', { name: '保留.docx' }))
  fireEvent.change(screen.getByLabelText('保留.docx 正文'), { target: { value: '第二稿' } })
  await click('打开设计画布')
  expect(shell).toHaveAttribute('data-surface', 'studio')
  fireEvent.contextMenu(screen.getByRole('tab', { name: '先关.docx' }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '全部关闭' })) })
  expect(screen.queryByText('先关.docx')).toBeNull()
  expect(screen.getByRole('tab', { name: '后续.docx' })).toBeInTheDocument()
  expect(prompt()).toBeVisible()
  expect(screen.getByLabelText('保留.docx 正文')).toBeVisible()
})

it('leaves chat in front when closing a clean active tab with another document open', async () => {
  const { shell } = await fixture(['保留.docx', '未改.docx'])
  await click('返回果铃对话')
  await click('关闭 未改.docx')
  expect(screen.queryByText('未改.docx')).toBeNull()
  expect(screen.queryByLabelText('关闭前处理未保存的修改')).toBeNull()
  expect(shell).toHaveAttribute('data-surface', 'home')
})
