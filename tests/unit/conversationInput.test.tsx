import { createRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConversationInput } from '../../src/renderer/workbench/ConversationInput'
import { composerTrigger } from '../../src/renderer/workbench/composerTrigger'
import { parseExecutionCommand } from '../../src/shared/workbench/execution'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function fixture() {
  const sendKey = vi.fn(), referenceEntries = vi.fn(), reference = vi.fn(), model = vi.fn()
  const inputRef = createRef<HTMLTextAreaElement>()
  const actions = { addFiles: vi.fn(), referenceWorkspace: vi.fn(), referenceEntries, canAdd: true, canReference: true }
  function Host() {
    const [text, setText] = useState('')
    return <ConversationInput value={text} onChange={setText} inputRef={inputRef} disabled={false} readOnly={false} workspaceDirectory="C:/workspace"
      actions={actions} onBlur={() => undefined} onFocus={() => undefined} onKeyDown={sendKey} onCompositionStart={() => undefined} onCompositionEnd={() => undefined}
      onModel={model} onPermission={() => undefined} onNewConversation={() => undefined} onReference={reference} />
  }
  render(<Host />)
  return { input: screen.getByRole('textbox', { name: '给果铃AI发消息' }), sendKey, referenceEntries, reference, model }
}
it('workflow parsing requires a complete leading command and retains ordinary body, path and code text', () => {
  for (const text of ['/workflow 完成目标', '  /workflow\t完成目标  ', '/workflow\n完成目标'])
    expect(parseExecutionCommand(text)).toEqual({ orchestration: 'workflow', instruction: '完成目标' })
  expect(parseExecutionCommand('/workflow \n')).toEqual({ orchestration: 'workflow', instruction: '' })
  for (const text of ['请解释 /workflow 目标', '> /workflow 目标', '`/workflow 目标`', '```\n/workflow 目标\n```',
    '/workflow/file.txt', '/workflow.md', '/workflow-more 目标', '/workflows 目标', '/workflow: 目标', 'C:/workflow', 'https://example.test/workflow',
    '    /workflow 目标', '\t/workflow 目标', '正文\n/workflow 目标', '\n/workflow 目标'])
    expect(parseExecutionCommand(text)).toEqual({ instruction: text })
})
it('workflow candidate inserts the command into the existing draft and places the caret before the goal', async () => {
  vi.stubGlobal('desktopAPI', { skillCatalog: vi.fn(async () => ({ entries: [], warnings: [] })) })
  const { input, sendKey } = fixture()
  fireEvent.change(input, { target: { value: '/wor保留目标', selectionStart: 4 } })
  fireEvent.click(await screen.findByRole('option', { name: /\/workflow/ }))
  expect(input).toHaveValue('/workflow 保留目标')
  await waitFor(() => expect((input as HTMLTextAreaElement).selectionStart).toBe('/workflow '.length))
  expect(sendKey).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '正文 /wor', selectionStart: 7 } })
  expect(screen.queryByRole('option', { name: /\/workflow/ })).toBeNull()
})
it('workflow bare-command Enter reaches submit validation and an unmatched slash never swallows Enter', async () => {
  vi.stubGlobal('desktopAPI', { skillCatalog: vi.fn(async () => ({ entries: [], warnings: [] })) })
  const { input, sendKey } = fixture()
  fireEvent.change(input, { target: { value: '/workflow', selectionStart: 9 } })
  await screen.findByRole('option', { name: /\/workflow/ })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input).toHaveValue('/workflow')
  expect(sendKey).toHaveBeenCalledOnce()
  fireEvent.change(input, { target: { value: '/unmatched', selectionStart: 10 } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(sendKey).toHaveBeenCalledTimes(2)
})
it('does not turn email, URLs or normal nested paths into candidates', () => {
  for (const text of ['hello@example.com', 'https://site.test/a', 'C:/work/a', '/temp/a']) expect(composerTrigger(text, text.length)).toBeNull()
  expect(composerTrigger('看看 @教', 5)?.kind).toBe('@')
})
it('loads actual scoped Skill metadata, Enter selects accurate identity without sending or losing surrounding draft', async () => {
  const catalog = vi.fn(async () => ({ entries: [{ name: 'workspace/精修', description: '编辑已有内容' }], warnings: [] }))
  vi.stubGlobal('desktopAPI', { skillCatalog: catalog })
  const { input, sendKey } = fixture()
  fireEvent.change(input, { target: { value: '请帮忙 /精修 后续文字', selectionStart: 7 } })
  await screen.findByRole('option', { name: /workspace\/精修/ })
  expect(catalog).toHaveBeenCalledWith({ workspaceDirectory: 'C:/workspace' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input).toHaveValue('请帮忙 使用「workspace/精修」Skill： 后续文字')
  expect(sendKey).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).toBeNull()
})
it('references the controlled workspace entry rather than a decorative filename and keeps the rest of the draft', async () => {
  const files = vi.fn(async (request: { type: string }) => request.type === 'root' ? { workspaceId: 'authorized-workspace', rootEntryId: 'root' }
    : { entries: [{ status: 'accessible', entryId: 'real-entry', kind: 'file', name: '教学.docx' }] })
  vi.stubGlobal('desktopAPI', { workspaceFiles: files })
  const { input, sendKey, referenceEntries } = fixture()
  fireEvent.change(input, { target: { value: '看看 @教学.docx', selectionStart: 11 } })
  await screen.findByRole('option', { name: /教学.docx/ })
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(referenceEntries).toHaveBeenCalledWith('authorized-workspace', ['real-entry'])
  expect(input).toHaveValue('看看 ')
  expect(sendKey).not.toHaveBeenCalled()
})
it('searches each opened directory without leaking the previous query, results, or Enter into the draft', async () => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type, directoryEntryId }: { type: string; directoryEntryId?: string }) => {
    if (type === 'root') return { workspaceId: 'space', rootEntryId: 'root' }
    if (directoryEntryId === 'root') return { entries: [
      { status: 'accessible', entryId: 'dir', name: '教研一组', kind: 'directory' },
      { status: 'accessible', entryId: 'root-note', name: '材料.txt', kind: 'file' },
    ] }
    await pending
    return { entries: [{ status: 'accessible', entryId: 'nested-note', name: '材料.txt', kind: 'file' }] }
  } })
  const { input, sendKey, referenceEntries } = fixture()
  fireEvent.change(input, { target: { value: '保留 @教研 后文', selectionStart: 6 } })
  fireEvent.click(await screen.findByRole('option', { name: /教研一组/ }))
  expect(input).toHaveValue('保留 @ 后文')
  expect(screen.queryByRole('option', { name: /材料.txt/ })).toBeNull()
  fireEvent.change(input, { target: { value: '保留 @材料 后文', selectionStart: 6 } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(sendKey).not.toHaveBeenCalled()
  expect(referenceEntries).not.toHaveBeenCalled()
  finish()
  await screen.findByRole('option', { name: /材料.txt.*教研一组/ })
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(referenceEntries).toHaveBeenCalledWith('space', ['nested-note'])
  expect(input).toHaveValue('保留  后文')
})

it.each([
  { action: 'commit', value: '参考 @样本 后文', caret: 6, entry: 'new' },
  { action: 'cancel', value: '参考 @ 后文', caret: 4, entry: 'new' },
  { action: 'move to another @', value: '改为参考 @样本 后文', caret: 8, entry: 'old' },
  { action: 'clear', value: '', caret: 0, entry: null },
])('scopes workspace references to the active @ after IME $action', async ({ value, caret, entry }) => {
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type, directoryEntryId }: { type: string; directoryEntryId?: string }) => {
    if (type === 'root') return { workspaceId: 'space', rootEntryId: 'root' }
    if (directoryEntryId === 'root') return { entries: [
      { status: 'accessible', entryId: 'dir', name: '北岸小组', kind: 'directory' },
      { status: 'accessible', entryId: 'old', name: '样本.txt', kind: 'file' },
    ] }
    return { entries: [{ status: 'accessible', entryId: 'new', name: '样本.txt', kind: 'file' }] }
  } })
  const { input, sendKey, referenceEntries } = fixture()
  fireEvent.change(input, { target: { value: '参考 @ 后文', selectionStart: 4 } })
  fireEvent.click(await screen.findByRole('option', { name: /北岸小组/ }))
  await screen.findByRole('option', { name: /样本.*北岸小组/ })
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '参考 @yang 后文', selectionStart: 8 } })
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(sendKey).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value, selectionStart: caret } })
  fireEvent.compositionEnd(input)
  if (!entry) {
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(referenceEntries).not.toHaveBeenCalled()
    return
  }
  await screen.findByRole('option', { name: entry === 'new' ? /样本.*北岸小组/ : /样本.*工作空间$/ })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(referenceEntries).toHaveBeenCalledWith('space', [entry])
  expect(input).toHaveValue(value.replace(/@样本|@/, ''))
  expect(sendKey).not.toHaveBeenCalled()
})

it('matches workspace files by visible text without exposing opaque entry IDs in search', async () => {
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type }: { type: string }) => type === 'root'
    ? { workspaceId: 'space', rootEntryId: 'root' }
    : { entries: [{ status: 'accessible', entryId: 'ff001122', name: '材料.txt', kind: 'file' }] } })
  const { input } = fixture()
  fireEvent.change(input, { target: { value: '@材料', selectionStart: 3 } })
  await screen.findByRole('option', { name: /材料.txt/ })
  fireEvent.change(input, { target: { value: '@ff00', selectionStart: 5 } })
  expect(screen.queryByRole('option', { name: /材料.txt/ })).toBeNull()
})

it('keeps a button-opened picker through textarea selection events until the file click', async () => {
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type }: { type: string }) => type === 'root'
    ? { workspaceId: 'space', rootEntryId: 'root' }
    : { entries: [{ status: 'accessible', entryId: 'entry', kind: 'file', name: '同伴建议.md' }] } })
  const { input, sendKey, referenceEntries } = fixture()
  fireEvent.change(input, { target: { value: '保留这段话' } })
  fireEvent.click(screen.getByRole('button', { name: '引用文件与选区' }))
  const option = await screen.findByRole('option', { name: /同伴建议/ })
  fireEvent.mouseDown(option)
  fireEvent.mouseUp(option)
  fireEvent.select(input)
  fireEvent.click(option)
  expect(referenceEntries).toHaveBeenCalledWith('space', ['entry'])
  expect(input).toHaveValue('保留这段话')
  expect(sendKey).not.toHaveBeenCalled()
})

it('does not offer stale skills or directory notes after reopening a failed catalog', async () => {
  const skillCatalog = vi.fn()
    .mockResolvedValueOnce({ entries: [{ name: '旧目录/精修', description: '旧说明' }], warnings: ['先前的目录提示'] })
    .mockRejectedValueOnce(new Error('目录暂时不可用'))
  vi.stubGlobal('desktopAPI', { skillCatalog })
  const { input } = fixture()
  fireEvent.change(input, { target: { value: '/', selectionStart: 1 } })
  await screen.findByRole('option', { name: /旧目录/ })
  fireEvent.keyDown(input, { key: 'Escape' })
  fireEvent.change(input, { target: { value: '请 /', selectionStart: 3 } })
  await screen.findByText('目录暂时不可用')
  expect(screen.queryByRole('option', { name: /旧目录/ })).toBeNull()
  expect(screen.queryByText('先前的目录提示')).toBeNull()
  expect(screen.getByRole('option', { name: '选择模型' })).toBeVisible()
})

it('keeps the picker loading indicator scoped to its current request and returns focus on Escape', async () => {
  vi.stubGlobal('desktopAPI', {
    skillCatalog: () => new Promise(() => {}),
    workspaceFiles: vi.fn().mockRejectedValue(new Error('工作空间不可用')),
  })
  const { input, sendKey } = fixture()
  fireEvent.change(input, { target: { value: '/', selectionStart: 1 } })
  await screen.findByText('正在读取…')
  fireEvent.change(input, { target: { value: '@', selectionStart: 1 } })
  await screen.findByText('工作空间不可用')
  expect(screen.queryByText('正在读取…')).toBeNull()
  const close = screen.getByRole('button', { name: '关闭候选' })
  close.focus()
  fireEvent.keyDown(close, { key: 'Escape' })
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(input).toHaveFocus()
  expect(input).toHaveValue('@')
  expect(sendKey).not.toHaveBeenCalled()
})

it('IME confirmation and candidate Escape never send; normal Enter is delegated after closing', async () => {
  vi.stubGlobal('desktopAPI', { skillCatalog: vi.fn(async () => ({ entries: [], warnings: [] })) })
  const { input, sendKey } = fixture()
  fireEvent.change(input, { target: { value: '/', selectionStart: 1 } })
  await screen.findByRole('option', { name: '选择模型' })
  fireEvent.compositionStart(input)
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(sendKey).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input)
  await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).toHaveValue('/')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(sendKey).toHaveBeenCalledOnce()
})

it('one held Enter only chooses the reference, even when the picker has already closed', () => {
  const { input, sendKey, reference } = fixture()
  fireEvent.change(input, { target: { value: '先引用 @', selectionStart: 5 } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(reference).toHaveBeenCalledOnce()
  expect(input).toHaveValue('先引用 ')
  expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false)
  expect(sendKey).not.toHaveBeenCalled()
  fireEvent.keyUp(input, { key: 'Enter' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(sendKey).toHaveBeenCalledOnce()
})
