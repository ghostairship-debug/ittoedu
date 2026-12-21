import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceSourceLink } from '../../src/shared/contracts/component-platform/project'
import type { SourceSelection, WorkspaceSourcePanel } from '../../src/renderer/composition/embeddedWorkbookLinks'
import { EmbeddedOfficeSource } from '../../src/renderer/ui/properties/EmbeddedWorkbookPropertiesSource'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})
const path = '班级/A.glx', name = '报名.xlsx'
const one = { projectId: 'a', assetId: 'book1', name }
const two = { projectId: 'a', assetId: 'book2', name }
const embedded = { path, embedded: one, mode: 'live' as const, version: '1' }
const ordinary = { path: name, mode: 'live' as const, version: '1' }
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const choose = (label: string) => change('来源工作簿', screen.getByRole<HTMLOptionElement>('option', { name: label }).value)
const click = async (name: string) => {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  await act(async () => { fireEvent.click(button) })
}
function panel(link?: WorkspaceSourceLink) {
  const listProjectWorkbooks = vi.fn<NonNullable<WorkspaceSourcePanel['listProjectWorkbooks']>>(
    async () => [one, two].map(embedded => ({ path, embedded })))
  const list = vi.fn(async () => [name])
  const apply = vi.fn<WorkspaceSourcePanel['apply']>(async () => true)
  const compare = vi.fn(async (input: SourceSelection) => ({ format: 'xlsx' as const, path: input.path, version: 'reviewed',
    current: Uint8Array.of(10), incoming: Uint8Array.of(12) }))
  const history = vi.fn(async () => [path, name, '同名/A.glx'].map((path, n) => ({
    commit: String(n + 1).repeat(40), name: '版本' + n, createdAt: '', files: [{ path, bytes: 100, blob: '' }],
  })))
  const source: WorkspaceSourcePanel = { key: 'local', workspaceId: 'workspace', format: 'xlsx', locallyEdited: false,
    link, list, listProjectWorkbooks, apply, compare, history }
  return { source, listProjectWorkbooks, list, apply, compare, history }
}
function expand(source: WorkspaceSourcePanel) {
  const result = render(<EmbeddedOfficeSource source={source} name={name} />)
  fireEvent.click(screen.getByText(/工作空间关联/))
  return result
}

it('offers retention or an explicit address update when a returned label is no longer unique', async () => {
  const h = panel({ ...ordinary, mode: 'manual' })
  const review = { message: '入口 · 东门 B2 重名', version: 'address:rows:reviewed' }
  h.apply.mockResolvedValueOnce(review).mockResolvedValueOnce(review)
  expand(h.source)
  await screen.findByRole('option', { name })
  await click('刷新工作簿')
  expect(screen.getByRole('alert')).toHaveTextContent('东门 B2 重名')
  expect(screen.queryByRole('button', { name: '跟随名称更新引用' })).not.toBeInTheDocument()
  await click('保留当前稿')
  expect(h.apply).toHaveBeenCalledTimes(1)
  await click('刷新工作簿')
  await click('按原地址更新')
  expect(h.apply).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'refresh', confirmView: review.version }))
})

function mockComparisonDialog() {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: async ({ bytes }: { bytes: Uint8Array }) => ({
    snapshot: { inspection: { sheets: [{ name: '报名', cells: [{ cell: 'B2', value: bytes[0] }] }] } },
  }) })
}

it('relinks a compared copy without authorizing any replacement of local workbook edits', async () => {
  mockComparisonDialog()
  const h = panel({ ...ordinary, path: '原稿.xlsx' })
  const source = { ...h.source, version: 'reviewed', locallyEdited: true }
  expand(source)
  await screen.findByRole('option', { name })
  change('来源工作簿', name)
  h.compare.mockResolvedValueOnce({ format: 'xlsx', path: name, version: 'other',
    current: Uint8Array.of(10), incoming: Uint8Array.of(12) })
  await click('查看差异')
  const dialog = within(await screen.findByRole('dialog', { name: '查看来源差异' }))
  expect(dialog.getByRole('button', { name: '更换关联' })).toBeDisabled()
  expect(dialog.getByRole('checkbox')).not.toBeChecked()
  h.compare.mockResolvedValueOnce({ format: 'xlsx', path: name, version: 'reviewed',
    current: Uint8Array.of(10), incoming: Uint8Array.of(10) })
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '重新查看差异' })) })
  expect(dialog.queryByRole('checkbox')).toBeNull()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '更换关联' })) })
  expect(h.apply).toHaveBeenCalledWith(expect.objectContaining({
    action: 'link', path: name, overwrite: false, expectedSourceVersion: 'reviewed',
  }))
})

it('loads other projects only on demand, requires an explicit workbook even with no loose Excel files and compares the chosen original', async () => {
  mockComparisonDialog()
  const h = panel()
  h.list.mockResolvedValue([])
  expand(h.source)
  await screen.findByText('工作空间内没有可用的 XLSX 文件。')
  expect(h.listProjectWorkbooks).not.toHaveBeenCalled()
  change('工作簿来源', 'project')
  await screen.findByRole('option', { name: path + ' · ' + name + ' · book1' })
  expect(screen.getByLabelText('来源工作簿')).toHaveValue('')
  expect(screen.getByRole('button', { name: '采用并关联' })).toBeDisabled()
  choose(path + ' · ' + name + ' · book2')
  await click('查看差异')
  expect(h.compare).toHaveBeenCalledWith({ path, embedded: two, overwrite: false })
  const dialog = within(await screen.findByRole('dialog', { name: '查看来源差异' }))
  expect(await dialog.findByText('报名!B2')).toBeInTheDocument()
  expect(dialog.getByText(path + ' · ' + name + ' · book2')).toBeInTheDocument()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '采用并关联' })) })
  expect(h.apply).toHaveBeenCalledWith(expect.objectContaining({
    action: 'link', path, embedded: two, mode: 'live', expectedSourceVersion: 'reviewed',
  }))
  expect(h.listProjectWorkbooks).toHaveBeenCalledOnce()
})

it('changes Excel to a GLX workbook and back, distinguishes a sibling from pause, and ignores name-only changes', async () => {
  const h = panel(ordinary)
  const ui = expand(h.source)
  await screen.findByRole('option', { name })
  change('工作簿来源', 'project')
  await screen.findByRole('option', { name: /book1/ })
  choose(path + ' · ' + name + ' · book1')
  await click('更换关联')
  expect(h.apply).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'link', path, embedded: one, mode: 'live' }))
  ui.rerender(<EmbeddedOfficeSource source={{ ...h.source, link: embedded }} name={name} />)
  await click('刷新工作簿')
  expect(h.apply).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'refresh' }))
  change('关联方式', 'manual')
  choose(path + ' · ' + name + ' · book2')
  await click('更换关联')
  expect(h.apply).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'link', embedded: two, mode: 'manual' }))
  choose(path + ' · ' + name + ' · book1')
  await click('暂停实时跟随')
  expect(h.apply).toHaveBeenLastCalledWith({ action: 'pause' })
  h.listProjectWorkbooks.mockResolvedValue([{ path, embedded: { ...one, name: '新名.xlsx' } }])
  await click('刷新来源列表')
  change('关联方式', 'live')
  expect(screen.getByLabelText('来源工作簿')).toHaveDisplayValue(path + ' · 新名.xlsx')
  expect(screen.getByRole('button', { name: '刷新工作簿' })).toBeEnabled()
  change('工作簿来源', 'excel')
  await click('更换关联')
  expect(h.apply).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'link', path: name }))
  expect(h.apply.mock.calls.at(-1)![0]).not.toHaveProperty('embedded')
  await click('解除关联')
  expect(h.apply).toHaveBeenLastCalledWith({ action: 'unlink' })
})

it('keeps the unavailable identity and can pin its GLX history despite an unreadable live project', async () => {
  const h = panel(embedded)
  const saved = await h.history()
  h.history.mockResolvedValue([saved[2], saved[1], saved[0], { ...saved[0], commit: '4'.repeat(40), name: '版本4' }])
  h.listProjectWorkbooks.mockResolvedValue([{ path, embedded: two }])
  render(<EmbeddedOfficeSource source={h.source} name={name} />)
  expect(h.listProjectWorkbooks).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/工作空间关联/))
  await screen.findByText(/来源不可用，工程内的工作簿已保留/)
  await waitFor(() => expect(screen.getByLabelText('来源工作簿')).toHaveDisplayValue(/book1（未找到）/))
  expect(screen.getByRole('button', { name: '刷新工作簿' })).toBeDisabled()
  h.listProjectWorkbooks.mockImplementation(async commit => {
    if (!commit) throw new Error('读取清单失败')
    return [{ path, embedded: commit.startsWith('1') ? one : two, hint: '汇总 · 3 个视图' }]
  })
  await click('刷新来源列表')
  change('关联方式', 'pinned')
  const history = await screen.findByLabelText('历史版本')
  expect(within(history).queryByRole('option', { name: /版本1/ })).toBeNull()
  expect(history).toHaveDisplayValue('版本0 · 11111111')
  await waitFor(() => expect(screen.getByLabelText('来源工作簿')).toHaveDisplayValue(/汇总 · 3 个视图/))
  expect(h.listProjectWorkbooks).toHaveBeenLastCalledWith('1'.repeat(40))
  await click('更换关联')
  expect(h.apply).toHaveBeenCalledWith(expect.objectContaining({
    action: 'link', path, embedded: one, mode: 'pinned', commit: '1'.repeat(40),
  }))
  change('历史版本', '4'.repeat(40))
  await screen.findByText(/此版本没有原先的工作簿/)
  expect(screen.getByLabelText('来源工作簿')).toHaveDisplayValue(/未找到/)
  expect(screen.getByRole('button', { name: '更换关联' })).toBeDisabled()
  expect(h.list).not.toHaveBeenCalled()
})

it('chooses a Git version before loading a workbook from a deleted GLX with no prior link', async () => {
  const h = panel()
  const commit = '1'.repeat(40), later = '3'.repeat(40)
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  h.listProjectWorkbooks.mockImplementation(async version => {
    if (version === later) {
      await pending
      return [{ path: '同名/A.glx', embedded: two }]
    }
    if (version === commit) return [{ path, embedded: one, hint: '报名汇总' }]
    throw new Error('不应查询现有文件')
  })
  expand(h.source)
  await screen.findByRole('option', { name })
  change('关联方式', 'pinned')
  await screen.findByLabelText('历史版本')
  change('工作簿来源', 'project')
  const history = screen.getByLabelText('历史版本')
  await waitFor(() => expect(history).toBeEnabled())
  expect(history).toHaveDisplayValue('请选择历史版本')
  expect(screen.queryByLabelText('来源工作簿')).toBeNull()
  expect(h.listProjectWorkbooks).not.toHaveBeenCalled()
  change('历史版本', later)
  expect(h.listProjectWorkbooks).toHaveBeenCalledWith(later)
  change('历史版本', commit)
  const label = path + ' · ' + name + ' · 报名汇总'
  await screen.findByRole('option', { name: label })
  await act(async () => { finish() })
  expect(screen.queryByRole('option', { name: /同名\/A.glx/ })).toBeNull()
  expect(screen.getByLabelText('来源工作簿')).toHaveDisplayValue('请选择工作簿')
  choose(label)
  await click('采用并关联')
  expect(h.apply).toHaveBeenCalledWith(expect.objectContaining({ action: 'link', mode: 'pinned', commit, path, embedded: one }))
  expect(h.listProjectWorkbooks.mock.calls).toEqual([[later], [commit]])
})
