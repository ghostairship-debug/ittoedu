import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'
import { WorkspaceRecoveryPanel } from '../../src/renderer/workbench/WorkspaceRecoveryPanel'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'

const roots: string[] = []
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe test root')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-recovery-panel-'))
  roots.push(root)
  const journal = path.join(root, 'recovery')
  return { root, original: new DocumentHostService(journal), restart: () => new DocumentHostService(journal) }
}

function panelApi(host: DocumentHostService) {
  return {
    recoverable: vi.fn(() => host.internalAPI.recoverable()),
    restore: vi.fn((documentId: string, mode?: 'original' | 'unbound') => host.operate({ type: 'restore', documentId, ...(mode ? { mode } : {}) }) as Promise<DocumentSnapshot>),
    discardRecovery: vi.fn(async (documentId: string) => { await host.operate({ type: 'discard-recovery', documentId }) }),
    subscribe: vi.fn(() => () => undefined),
  } satisfies Pick<DocumentHostAPI, 'recoverable' | 'restore' | 'discardRecovery' | 'subscribe'>
}

async function editMarkdown(host: DocumentHostService, snapshot: DocumentSnapshot, source: string) {
  expect(await host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: `edit-${snapshot.documentId}`, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } },
  })).toMatchObject({ status: 'applied' })
}

it('lists every Main recovery draft and retries navigation without restoring a second time', async () => {
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  const { original, restart } = await fixture()
  const markdown = await original.internalAPI.create({ kind: 'markdown', source: '', resources: { assets: {}, components: {} } }, '未命名文档.md')
  await editMarkdown(original, markdown, '# 崩溃前的正文')
  const course = await original.createGlx(createGlxModel({ title: '待恢复课件' }))
  await applyProjectEditToSession(original.registry.get(course.documentId), {
    operationId: 'glx-edit', expectedRevision: course.revision,
    operations: [{ op: 'page.update', pageId: 'start', patch: { title: '待恢复课件（编辑）' } }],
  }, { actor: 'human' })
  await original.glx(course.documentId).close(false)

  const host = restart(), api = panelApi(host), oldList = await host.internalAPI.recoverable()
  expect(modelToProjectData(oldList.find(item => item.documentId === course.documentId)!.model).deck.pages[0].title).toBe('待恢复课件（编辑）')
  const onRestored = vi.fn().mockRejectedValueOnce(new Error('视图尚未就绪')).mockResolvedValue(undefined)
  render(<WorkspaceRecoveryPanel api={api} onRestored={onRestored} />)
  fireEvent.click(await screen.findByRole('button', { name: '恢复稿（2）' }))
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
  expect(screen.getByText('未命名文档.md')).toBeTruthy()
  expect(screen.getByText('待恢复课件.glx')).toBeTruthy()
  expect(screen.getByText('果铃工程 · 尚未恢复')).toBeTruthy()
  const row = screen.getByText('未命名文档.md').closest('li')!
  fireEvent.click(within(row).getByRole('button', { name: '恢复并打开' }))
  await waitFor(() => expect(within(row).getByRole('button', { name: '打开已恢复稿' })).toBeTruthy())
  expect(within(row).getByRole('alert').textContent).toContain('视图尚未就绪')
  expect(api.restore).toHaveBeenCalledExactlyOnceWith(markdown.documentId)
  const restored = await host.internalAPI.read(markdown.documentId)
  expect(restored).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '# 崩溃前的正文' } })
  const lateRefresh = deferred<DocumentSnapshot[]>()
  api.recoverable.mockImplementationOnce(() => lateRefresh.promise)
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
  fireEvent.click(within(row).getByRole('button', { name: '打开已恢复稿' }))
  await waitFor(() => expect(screen.queryByText('未命名文档.md')).toBeNull())
  await act(async () => { lateRefresh.resolve(oldList); await lateRefresh.promise })
  expect(screen.queryByText('未命名文档.md')).toBeNull()
  expect(api.restore).toHaveBeenCalledTimes(1)
  expect(onRestored).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('complementary')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '恢复稿（1）' }))
  expect(screen.getByText('待恢复课件.glx')).toBeTruthy()
})

it('preserves password-protected recovery on cancel, retries a wrong password and opens the original session once', async () => {
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
  const { original, restart } = await fixture()
  const password = crypto.randomUUID()
  const project = await original.createGlx(createGlxModel({ title: '受保护的手稿' }), password)
  await original.glx(project.documentId).close(false)
  const host = restart()
  const api = { ...panelApi(host), recoverySummaries: () => host.internalAPI.recoverySummaries!() }
  const navigate = vi.fn(async () => true)
  const glx = vi.fn(async (request: GlxDesktopRequest) => {
    if (request.type !== 'restore') throw new Error('Unexpected operation')
    return host.restoreGlx(request.documentId, request.passphrase, request.unbound)
  })
  vi.stubGlobal('desktopAPI', { glx })
  try {
    render(<WorkspaceRecoveryPanel api={api} onRestored={navigate} />)
    fireEvent.click(await screen.findByRole('button', { name: '恢复稿（1）' }))
    expect(await screen.findByText('口令保护的工程 · 尚未恢复')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '恢复并打开' }))
    const first = await screen.findByRole('dialog')
    fireEvent.pointerDown(within(first).getByPlaceholderText('输入工程口令'))
    fireEvent.keyDown(first, { key: 'Escape' })
    fireEvent(first, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(glx).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(await api.recoverySummaries()).toMatchObject([{ glx: true, locked: true }])
    fireEvent.click(screen.getByRole('button', { name: '恢复并打开' }))
    const retry = within(await screen.findByRole('dialog'))
    const input = retry.getByPlaceholderText('输入工程口令')
    fireEvent.change(input, { target: { value: 'wrong' } })
    fireEvent.click(retry.getByRole('button', { name: '打开' }))
    expect(await retry.findByRole('alert')).toBeInTheDocument()
    expect(navigate).not.toHaveBeenCalled()
    expect(host.registry.has(project.documentId)).toBe(false)
    fireEvent.change(input, { target: { value: password } })
    fireEvent.click(retry.getByRole('button', { name: '打开' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(project.documentId))
    expect(modelToProjectData(host.registry.get(project.documentId).read().model).manifest.title).toBe('受保护的手稿')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.restore).not.toHaveBeenCalled()
    expect(api.discardRecovery).not.toHaveBeenCalled()
  } finally {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    if (host.registry.has(project.documentId)) await host.glx(project.documentId).close(false)
  }
})

it('only discards a recovery draft after confirmation and leaves the user file untouched', async () => {
  const { root, original, restart } = await fixture()
  const filename = path.join(root, '教师原稿.md')
  await fs.writeFile(filename, '# 磁盘原稿')
  const opened = await original.open(filename)
  await editMarkdown(original, opened, '# 未保存修改')
  const host = restart(), api = panelApi(host), oldList = await host.internalAPI.recoverable()
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '恢复稿（1）' }))
  const row = (await screen.findByText('教师原稿.md')).closest('li')!
  expect(api.discardRecovery).not.toHaveBeenCalled()
  expect(await fs.readFile(filename, 'utf8')).toBe('# 磁盘原稿')
  const lateRefresh = deferred<DocumentSnapshot[]>()
  api.recoverable.mockImplementationOnce(() => lateRefresh.promise)
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
  const discard = within(row).getByRole('button', { name: '丢弃恢复稿' })
  fireEvent.click(discard)
  expect(screen.getByRole('alertdialog')).toHaveTextContent('教师原稿.md')
  const keep = screen.getByRole('button', { name: '保留恢复稿' })
  expect(keep).toHaveFocus()
  fireEvent.keyDown(keep, { key: 'Escape' })
  expect(discard).toHaveFocus()
  expect(api.discardRecovery).not.toHaveBeenCalled()
  fireEvent.click(discard)
  fireEvent.click(screen.getByRole('button', { name: '确认丢弃' }))
  await waitFor(() => expect(screen.queryByText('教师原稿.md')).toBeNull())
  await act(async () => { lateRefresh.resolve(oldList); await lateRefresh.promise })
  expect(screen.queryByText('教师原稿.md')).toBeNull()
  expect(api.discardRecovery).toHaveBeenCalledExactlyOnceWith(opened.documentId)
  expect(screen.queryByRole('button', { name: '恢复稿（1）' })).toBeNull()
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(await host.internalAPI.recoverable()).toEqual([])
  expect(await fs.readFile(filename, 'utf8')).toBe('# 磁盘原稿')
})

it('starts collapsed, closes without changing drafts, and reopens from its toolbar entry', async () => {
  const { original, restart } = await fixture()
  const draft = await original.internalAPI.create({ kind: 'markdown', source: '', resources: { assets: {}, components: {} } }, '稍后恢复.md')
  await editMarkdown(original, draft, '# 未保存的内容')
  const host = restart(), api = panelApi(host)
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  const reopen = await screen.findByRole('button', { name: '恢复稿（1）' })
  expect(reopen.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('稍后恢复.md')).toBeNull()
  expect(api.restore).not.toHaveBeenCalled()
  expect(api.discardRecovery).not.toHaveBeenCalled()
  expect((await host.internalAPI.recoverable()).map(item => item.documentId)).toEqual([draft.documentId])

  fireEvent.click(reopen)
  expect(await screen.findByText('稍后恢复.md')).toBeTruthy()
  expect(screen.getByRole('button', { name: '恢复并打开' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(api.restore).not.toHaveBeenCalled()
  expect(api.discardRecovery).not.toHaveBeenCalled()
  fireEvent.click(reopen)
  expect(await screen.findByText('稍后恢复.md')).toBeTruthy()
})


it('offers an untitled recovery without modifying the original file or losing history', async () => {
  const { root, original, restart } = await fixture(), filename = path.join(root, '恢复来源.md')
  await fs.writeFile(filename, 'disk original')
  const source = await original.open(filename)
  await editMarkdown(original, source, 'unsaved important draft')
  const host = restart(), api = panelApi(host), navigate = vi.fn(async () => undefined)
  render(<WorkspaceRecoveryPanel api={api} onRestored={navigate} />)
  fireEvent.click(await screen.findByRole('button', { name: '恢复稿（1）' }))
  await screen.findByText('恢复来源.md')
  fireEvent.click(screen.getByRole('button', { name: '恢复为未命名稿' }))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith(source.documentId))
  expect(api.restore).toHaveBeenCalledWith(source.documentId, 'unbound')
  expect(await host.internalAPI.read(source.documentId)).toMatchObject({ dirty: true, undoDepth: 1,
    binding: { kind: 'untitled' }, model: { source: 'unsaved important draft' } })
  expect(await fs.readFile(filename, 'utf8')).toBe('disk original')
})

it('shows no toolbar entry or panel when Main has no recovery drafts', async () => {
  const { original } = await fixture(), api = panelApi(original)
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  await waitFor(() => expect(api.recoverable).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(api.restore).not.toHaveBeenCalled()
  expect(api.discardRecovery).not.toHaveBeenCalled()
})

it('reports discovery failure in a collapsed toolbar entry and refreshes to a genuinely empty silent state', async () => {
  const { original } = await fixture(), api = panelApi(original)
  api.recoverable.mockRejectedValueOnce(new Error('恢复日志暂时无法读取'))
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  const entry = await screen.findByRole('button', { name: '恢复稿 · 列表读取失败' })
  expect(entry.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('complementary')).toBeNull()
  fireEvent.click(entry)
  expect(screen.getByRole('alert').textContent).toContain('恢复日志暂时无法读取')
  expect(screen.getByRole('button', { name: '丢弃全部恢复稿' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(api.recoverable).toHaveBeenCalledTimes(2)
  expect(api.restore).not.toHaveBeenCalled()
  expect(api.discardRecovery).not.toHaveBeenCalled()
})

it('identifies both same-name drafts before discard and retries only the one that failed', async () => {
  const { root, original, restart } = await fixture()
  const firstFile = path.join(root, '南岸', '资料', '观测.md'), secondFile = path.join(root, '北岸', '资料', '观测.md')
  for (const file of [firstFile, secondFile]) await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(firstFile, '# 第一份磁盘原稿')
  await fs.writeFile(secondFile, '# 第二份磁盘原稿')
  const first = await original.open(firstFile), second = await original.open(secondFile)
  await editMarkdown(original, first, '# 第一份未保存修改')
  await editMarkdown(original, second, '# 第二份未保存修改')
  const host = restart(), api = panelApi(host)
  api.discardRecovery.mockImplementationOnce(async () => { throw new Error('恢复稿暂时被占用') })
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '恢复稿（2）' }))
  const discardAll = screen.getByRole('button', { name: '丢弃全部恢复稿' })
  const titles = ['南岸 / 资料 / 观测.md', '北岸 / 资料 / 观测.md']
  for (const title of titles) expect(screen.getByText(title)).toBeVisible()
  fireEvent.click(discardAll)
  const dialog = screen.getByRole('alertdialog')
  expect(dialog).toHaveTextContent('2 份恢复稿')
  expect(dialog).toHaveTextContent('无法撤销')
  for (const title of titles) expect(within(dialog).getByText(title)).toBeVisible()
  fireEvent.click(within(dialog).getByRole('button', { name: '保留恢复稿' }))
  expect(discardAll).toHaveFocus()
  expect(api.discardRecovery).not.toHaveBeenCalled()
  expect(await host.internalAPI.recoverable()).toHaveLength(2)
  fireEvent.click(discardAll)
  fireEvent.click(screen.getByRole('button', { name: '确认丢弃' }))
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
  expect(screen.getByRole('alert').textContent).toContain('丢弃失败：恢复稿暂时被占用')
  const remaining = await host.internalAPI.recoverable()
  expect(remaining).toHaveLength(1)
  expect(remaining[0].model).toMatchObject({ source: expect.stringContaining('未保存修改') })
  const failedId = remaining[0].documentId
  expect(api.discardRecovery).toHaveBeenCalledTimes(2)
  fireEvent.click(discardAll)
  fireEvent.click(screen.getByRole('button', { name: '确认丢弃' }))
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  expect(api.discardRecovery).toHaveBeenCalledTimes(3)
  expect(api.discardRecovery).toHaveBeenLastCalledWith(failedId)
  expect(await host.internalAPI.recoverable()).toEqual([])
  expect(await fs.readFile(firstFile, 'utf8')).toBe('# 第一份磁盘原稿')
  expect(await fs.readFile(secondFile, 'utf8')).toBe('# 第二份磁盘原稿')
})
