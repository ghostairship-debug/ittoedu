import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OfficeFieldButton, OfficeFieldLinks } from '../../src/renderer/documentFiles/office/OfficeFieldLinks'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'
import type { WorkspaceLinksRequest } from '../../src/shared/workbench/workspaceLinks'
import type { OfficeFieldSource } from '../../src/shared/workbench/officeFields'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
})

const button = (name: string) => screen.getByRole('button', { name })
const source = { path: '报名.xlsx', sheet: '实报', cell: 'C3', mode: 'live' as const }
const commit = 'b'.repeat(40)
const paragraph = { id: 'p1', label: '第 2 段', paragraph: 1, text: '去年 23 人，今年 23 人' }
const field = { id: 'a', paragraphId: paragraph.id, start: paragraph.text.lastIndexOf('23'), value: '23', lastValue: '23', source, conflict: false }
const presentationButton = '关联 Excel 或 Word'
const wordSource = { kind: 'docx', path: '通知.docx', target: { kind: 'paragraph', paraId: '3a5f' }, mode: 'live' } as const
const word = [
  { target: { kind: 'title' }, label: '文档主标题', value: '报名通知' },
  { target: { kind: 'paragraph', paraId: '3A5F' }, label: '第 2 段', value: '欢迎新成员' },
  { target: { kind: 'field', id: 'linked' }, label: '第 3 段 · Excel 字段 实报!C3 所在段', value: '共有 28 人报名' },
]

function mount(linked: boolean | OfficeFieldSource | OfficeFieldSource[], needsReview = false, directory = '/work', path = '/work/通知.docx') {
  const presentation = path.endsWith('.pptx')
  const target = presentation ? { slide: 0, shapeId: '3' } : {}
  const sources = Array.isArray(linked) ? linked : !linked ? [] : [linked === true ? source : linked]
  let workspaceFields = sources.map((source, i) => ({ ...field, source, id: i ? 'field-' + i : field.id }))
  const calls: WorkspaceOfficeLinksRequest[] = []
  const picker = vi.fn((request: WorkspaceLinksRequest['request']) => request.action === 'sources' && request.format === 'docx'
    ? [wordSource.path, '空白.docx'] : [source.path])
  let version = 'first'
  let notify: (event: WorkspaceFilesChange) => void
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: 'root', rootEntryId: 'dir', resolvedPath: input.directory }
    if (input.type === 'watch' || input.type === 'unwatch') return {}
    if (input.type === 'workspace-links') {
      if (input.request.action === 'scope') return input.request.path.startsWith('历史/') ? '历史' : null
      return picker(input.request)
    }
    if (input.type === 'workspace-versions') return { versions: [
      { name: '初稿', commit, files: [{ path: '去年.xlsx' }, { path: '通知.docx' }] },
    ] }
    if (input.type !== 'workspace-office-links') throw new Error(input.type)
    calls.push(input)
    const refresh = input.request.action === 'refresh' ? input.request : undefined
    const change = input.request
    if ((change.action === 'bind' || change.action === 'relink') && change.sourceVersion && change.sourceVersion !== version)
      throw new Error('来源已变化，请重新读取来源后再关联。')
    if (change.action === 'relocate') workspaceFields = workspaceFields.map(item => change.fieldIds.includes(item.id)
      ? { ...item, source: { ...item.source, path: change.to } } : item)
    if (change.action === 'relink') workspaceFields = workspaceFields.map(item => item.id === change.id ? { ...item, source: change.source } : item)
    if (change.action === 'unlink') workspaceFields = workspaceFields.filter(item => item.id !== change.id)
    const empty = input.request.action === 'word' && input.request.path === '空白.docx'
    return { binding: input.binding, inspection: { format: presentation ? 'pptx' : 'docx', paragraphs: [{ ...paragraph, ...target }], fields: workspaceFields },
      conflicts: [], notices: empty ? ['请先为 Word 文档添加主标题。'] : [], changed: false,
      sourceVersion: (change.action === 'sheet' || change.action === 'word') && !change.commit ? version : undefined,
      observed: refresh ? { [field.id]: version } : undefined,
      review: refresh?.checkOnly && needsReview ? [field.id] : refresh?.review,
      word: input.request.action === 'word' ? empty ? [] : word : undefined,
      workbook: input.request.action === 'sheet' ? { sheets: ['实报'], sheet: '实报', cells: [{ cell: 'C3', value: '28' }] } : undefined }
  }) as WorkspaceFilesAPI
  files.subscribe = fn => { notify = fn; return () => {} }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files })
  function ui(revision: number, typing = false) {
    const snapshot = { bytes: new Uint8Array(), binding: { path, bindingVersion: revision, fileVersion: 'draft-' + revision },
      history: { undoDepth: 0, redoDepth: 0, entries: [] } }
    const tab: LessonFileTab = {
      id: '文稿', path, name: path.split('/').at(-1)!, dirty: typing, kind: presentation ? 'presentation' : 'word', lesson: null, officeInputDirty: typing,
      pptxSnapshot: presentation ? { ...snapshot, inspection: { format: 'pptx', slides: [], width: 800, height: 600, workspaceFields } } : undefined,
      officeSnapshot: presentation ? undefined : { ...snapshot,
        inspection: { format: 'docx', paragraphs: [{ ...paragraph, index: 1 }], tables: [], workspaceFields } },
    }
    return <WorkspaceMediaSourceProvider directory={directory} files={files}>
      <OfficeFieldLinks tab={tab} capture={async () => tab}>
        <OfficeFieldButton disabled={false} target={{ ...target, paragraph: 1, start: field.start, text: field.value }} />
      </OfficeFieldLinks>
    </WorkspaceMediaSourceProvider>
  }
  const view = render(ui(1))
  return { calls, picker, update: (revision: number, typing?: boolean) => view.rerender(ui(revision, typing)),
    move: (from: string, to: string, workspaceId = 'root') => act(() =>
      notify({ workspaceId, changedPaths: [from, to], relocations: [{ from, to }] })),
    change: (name: string, nextVersion = version) => act(() => {
      version = nextVersion
      notify({ workspaceId: 'root', changedPaths: [name] })
    }) }
}

it('links the selected occurrence of repeated text, with a preview from the chosen sheet', async () => {
  const test = mount(false)
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls).toEqual([])
  fireEvent.click(button('关联 Excel'))
  await screen.findByRole('option', { name: source.path })
  expect(screen.queryByRole('button', { name: 'Word 文字' })).toBeNull()
  fireEvent.change(screen.getByLabelText('来源工作簿'), { target: { value: source.path } })
  await screen.findByRole('option', { name: '实报' })
  fireEvent.change(screen.getByLabelText('单元格'), { target: { value: 'c3' } })
  fireEvent.change(screen.getByLabelText('更新方式'), { target: { value: 'live' } })
  expect(screen.getByText('28', { selector: 'mark' })).toBeVisible()
  fireEvent.click(button('关联所选文字'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(test.calls.at(-1)?.request).toEqual({ action: 'bind', paragraphId: 'p1', start: field.start, text: '23', source, sourceVersion: 'first' })
})

it('identifies an exact existing field and keeps the original cell visible when changing sources', async () => {
  mount({ ...source, mode: 'manual' })
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  fireEvent.click(button('关联 Excel'))
  expect(await screen.findByText('当前选区')).toBeVisible()
  fireEvent.click(button('更改'))
  await screen.findByRole('option', { name: '实报' })
  expect(screen.getByText('原关联 · 报名.xlsx · 实报!C3')).toBeVisible()
})

it('stops following a moved workbook, then updates live and manual paths together without touching pinned fields', async () => {
  const path = '资料/报名.xlsx'
  const test = mount([{ ...source, path }, { ...source, path, mode: 'manual' }, { ...source, path, mode: 'pinned', commit }])
  await waitFor(() => expect(test.calls).toHaveLength(1))
  test.move('资料', '其他', 'another-workspace')
  expect(button('关联 Excel')).not.toHaveTextContent('新位置待确认')
  test.move('资料', '归档')
  test.move('归档/报名.xlsx', '名单.xlsx')
  expect(button('关联 Excel')).toHaveTextContent('新位置待确认')
  test.change(path, 'replacement')
  expect(test.calls).toHaveLength(1)
  fireEvent.click(button('关联 Excel'))
  expect(await screen.findByRole('region', { name: '来源已移动' })).toHaveTextContent('资料/报名.xlsx → 名单.xlsx · 2 处')
  expect(screen.queryByText('当前选区')).toBeNull()
  expect(screen.queryByText('全部刷新')).toBeNull()
  for (const refresh of screen.getAllByRole('button', { name: '刷新' })) expect(refresh).toBeDisabled()
  fireEvent.click(button('使用新位置 名单.xlsx'))
  await screen.findByText('已更新来源位置，当前文字已保留。')
  expect(test.calls.at(-1)?.request).toEqual({ action: 'relocate', fieldIds: ['a', 'field-1'], from: path, to: '名单.xlsx' })
  expect(screen.getByText(/资料\/报名.xlsx · 实报!C3 · bbbbbbbb/)).toBeVisible()
  test.update(2)
  fireEvent.click(button('关闭'))
  await waitFor(() => expect(test.calls.at(-1)?.request).toMatchObject({
    action: 'refresh', liveOnly: true, checkOnly: true, changedPaths: ['名单.xlsx'], fieldIds: ['a'],
  }))
  test.move('名单.xlsx', path)
  fireEvent.click(button('关联 Excel'))
  fireEvent.click(await screen.findByRole('button', { name: '使用新位置 资料/报名.xlsx' }))
  await screen.findByRole('status')
  test.update(3)
  fireEvent.click(button('关闭'))
  await waitFor(() => expect(test.calls.at(-1)?.request).toMatchObject({ action: 'refresh', checkOnly: true, changedPaths: [path] }))
})

it('offers explicit reconnection for a manual Word source and drops the suggestion after unlinking', async () => {
  const test = mount({ ...wordSource, mode: 'manual' }, false, '/work', '/work/汇报.pptx')
  await waitFor(() => expect(button(presentationButton)).toBeEnabled())
  test.move(wordSource.path, '新通知.docx')
  expect(button(presentationButton)).toHaveTextContent('新位置待确认')
  fireEvent.click(button(presentationButton))
  await screen.findByRole('button', { name: '使用新位置 新通知.docx' })
  fireEvent.click(button('断开'))
  await screen.findByRole('status')
  test.update(2)
  fireEvent.click(button('关闭'))
  test.move('新通知.docx', '三稿.docx')
  expect(button(presentationButton)).not.toHaveTextContent('新位置待确认')
  expect(test.calls.map(item => item.request.action)).toEqual(['inspect', 'unlink'])
})

it('previews stable Word targets in the existing PPT dialog and binds the whole Excel-linked sentence', async () => {
  const test = mount(false, false, '/work', '/work/汇报.pptx')
  await waitFor(() => expect(button(presentationButton)).toBeEnabled())
  fireEvent.click(button(presentationButton))
  await screen.findByRole('option', { name: source.path })
  expect(button('Excel 单元格')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(button('Word 文字'))
  await screen.findByRole('option', { name: wordSource.path })
  expect(test.picker).toHaveBeenCalledWith({ action: 'sources', format: 'docx' })
  fireEvent.change(screen.getByLabelText('来源文档'), { target: { value: '空白.docx' } })
  await screen.findByText('请先为 Word 文档添加主标题。')
  expect(button('关联所选文字')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('来源文档'), { target: { value: wordSource.path } })
  await screen.findByRole('option', { name: /文档主标题/ })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button('关联所选文字')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('来源文字'), { target: { value: 'field:linked' } })
  expect(screen.getByText('共有 28 人报名', { selector: 'mark' })).toBeVisible()
  fireEvent.change(screen.getByLabelText('更新方式'), { target: { value: 'live' } })
  fireEvent.click(button('关联所选文字'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(test.calls.at(-1)?.request).toEqual({ action: 'bind', paragraphId: 'p1', start: field.start, text: '23',
    source: { ...wordSource, target: word[2].target }, sourceVersion: 'first' })
})

it('keeps the PPT field open and allows choosing the same Word source again after a stale preview', async () => {
  const test = mount(wordSource, false, '/work', '/work/汇报.pptx')
  await waitFor(() => expect(button(presentationButton)).toBeEnabled())
  fireEvent.click(button(presentationButton))
  fireEvent.click(await screen.findByRole('button', { name: '更改' }))
  await screen.findByText('欢迎新成员', { selector: 'mark' })
  fireEvent.change(screen.getByLabelText('来源文字'), { target: { value: 'field:linked' } })
  test.change(wordSource.path, 'second')
  fireEvent.click(button('更新关联'))
  await screen.findByText('来源已变化，请重新读取来源后再关联。')
  expect(test.calls.at(-1)?.request).toMatchObject({ action: 'relink', id: field.id, sourceVersion: 'first' })
  fireEvent.click(button('重新读取来源'))
  await screen.findByRole('option', { name: /文档主标题/ })
  expect(button('更新关联')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('来源文字'), { target: { value: 'field:linked' } })
  fireEvent.click(button('更新关联'))
  await screen.findByRole('status')
  expect(test.calls.at(-1)?.request).toMatchObject({ action: 'relink', id: field.id, sourceVersion: 'second', source: { target: word[2].target } })
})

it('watches a Word source, recalls the exact paragraph and relinks to a saved title from the same version', async () => {
  const test = mount(wordSource, false, '/work', '/work/汇报.pptx')
  await waitFor(() => expect(test.calls).toHaveLength(1))
  test.change(wordSource.path, 'second')
  await waitFor(() => expect(test.calls).toHaveLength(2))
  expect(test.calls[1].request).toMatchObject({ action: 'refresh', changedPaths: [wordSource.path], observed: { a: 'first' } })
  await waitFor(() => expect(button(presentationButton)).toBeEnabled())
  fireEvent.click(button(presentationButton))
  fireEvent.click(await screen.findByRole('button', { name: '更改' }))
  await screen.findByText('欢迎新成员', { selector: 'mark' })
  expect(screen.getByLabelText('来源文字')).toHaveValue('paragraph:3A5F')
  fireEvent.change(screen.getByLabelText('更新方式'), { target: { value: 'pinned' } })
  await screen.findByRole('option', { name: /初稿/ })
  expect(button('更新关联')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('本地版本'), { target: { value: commit } })
  expect(screen.queryByRole('option', { name: '去年.xlsx' })).toBeNull()
  fireEvent.change(screen.getByLabelText('来源文档'), { target: { value: wordSource.path } })
  await screen.findByRole('option', { name: /文档主标题/ })
  expect(test.calls.at(-1)?.request).toEqual({ action: 'word', path: wordSource.path, commit })
  fireEvent.change(screen.getByLabelText('来源文字'), { target: { value: 'title' } })
  fireEvent.click(button('更新关联'))
  await screen.findByRole('status')
  expect(test.calls.at(-1)?.request).toEqual({ action: 'relink', id: 'a',
    source: { ...wordSource, target: { kind: 'title' }, mode: 'pinned', commit } })
})

it('checks only on open, defers while typing and remembers the last observed source on undo', async () => {
  const test = mount(true)
  await waitFor(() => expect(test.calls).toHaveLength(1))
  expect(test.calls[0].request).toEqual({ action: 'refresh', checkOnly: true, liveOnly: true, fieldIds: ['a'], changedPaths: [source.path] })
  test.update(2, true)
  test.change('其他.xlsx')
  test.change('报名.xlsx', 'second')
  expect(test.calls).toHaveLength(1)
  test.update(3)
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls[1].binding.bindingVersion).toBe(3)
  expect(test.calls[1].request).toMatchObject({ observed: { a: 'first' }, review: [] })
  test.update(4)
  expect(test.calls).toHaveLength(2)
  test.change('报名.xlsx')
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls[2].request).toMatchObject({ observed: { a: 'second' }, review: [] })
  test.change('报名.xlsx', 'third')
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls[3].request).toMatchObject({ observed: { a: 'second' }, review: [] })
  fireEvent.click(button('关联 Excel'))
  fireEvent.click(await screen.findByRole('button', { name: '断开' }))
  await screen.findByRole('status')
  expect(test.calls.at(-1)?.request).toEqual({ action: 'unlink', id: 'a' })
})

it('leaves a different reading pending until explicit refresh and then resumes following it', async () => {
  const test = mount(true, true)
  await screen.findByText(/待核对/)
  test.change('报名.xlsx', 'second')
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls[1].request).toMatchObject({ review: ['a'] })
  fireEvent.click(button('关联 Excel'))
  await screen.findByText(/保留已存值/)
  fireEvent.click(button('刷新'))
  await screen.findByRole('status')
  expect(test.calls.at(-1)?.request).toEqual({ action: 'refresh', id: 'a' })
  fireEvent.click(button('关闭'))
  expect(button('关联 Excel')).not.toHaveTextContent(/待核对/)
  test.change('报名.xlsx', 'third')
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(test.calls.at(-1)?.request).toMatchObject({ observed: { a: 'second' }, review: [] })
})

it('does not follow sources in an unrelated workspace', () => {
  const test = mount(true, false, '/wor')
  expect(button('关联 Excel')).toHaveTextContent('工作空间外')
  expect(button('关联 Excel')).toBeDisabled()
  expect(test.calls).toEqual([])
})

it('only permits inspecting or unlinking a restored document from the parent workspace', async () => {
  const test = mount(true, false, '/work', '/work/历史/通知.docx')
  await screen.findByText(/历史副本/)
  test.change(source.path)
  fireEvent.click(button('关联 Excel'))
  await screen.findByText(/作为工作空间打开/)
  expect(screen.queryByText('刷新')).toBeNull()
  expect(screen.queryByLabelText('来源工作簿')).toBeNull()
  expect(test.picker).not.toHaveBeenCalled()
  fireEvent.click(button('断开'))
  await screen.findByRole('status')
  expect(test.calls.map(call => call.request.action)).toEqual(['inspect', 'unlink'])
})

it('relinks to the named version of an unavailable workbook, using that same version for the preview', async () => {
  const test = mount(true)
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  fireEvent.click(button('关联 Excel'))
  fireEvent.change(await screen.findByLabelText('第 2 段的更新方式'), { target: { value: 'pinned' } })
  await screen.findByRole('option', { name: /初稿/ })
  fireEvent.change(screen.getByLabelText('本地版本'), { target: { value: commit } })
  expect(screen.queryByRole('option', { name: '通知.docx' })).toBeNull()
  fireEvent.change(screen.getByLabelText('来源工作簿'), { target: { value: '去年.xlsx' } })
  await screen.findByRole('option', { name: '实报' })
  expect(test.calls.at(-1)?.request).toMatchObject({ action: 'sheet', path: '去年.xlsx', commit })
  fireEvent.change(screen.getByLabelText('单元格'), { target: { value: 'C3' } })
  fireEvent.click(button('更新关联'))
  await screen.findByRole('status')
  expect(test.calls.at(-1)?.request).toEqual({ action: 'relink', id: 'a',
    source: { ...source, mode: 'pinned', commit, path: '去年.xlsx' } })
})
