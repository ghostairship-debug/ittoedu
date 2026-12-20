import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlDocumentEditor } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentHostEvent, DocumentSnapshot, DocumentSnapshotHead } from '../../src/shared/workbench/document'
import type { HtmlDevelopmentStatus, HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'
import type { WorkspaceFilesChange } from '../../src/shared/workbench/workspaceFiles'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const running = { running: true, origin: 'http://127.0.0.1:5178' }
const stopped = { running: false }
const button = (name: string) => screen.getByRole('button', { name })

async function openEditor(initial?: HtmlDevelopmentStatus, source = '<main>项目</main>',
  subscribe?: (handle: (event: DocumentHostEvent) => void) => () => void) {
  let development = initial, opens = 0
  let committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1, dirty: false, saving: false,
    recoverable: true, undoDepth: 0, redoDepth: 0, binding: { kind: 'file', path: '/project/index.html', version: 'v1', bindingVersion: 1 },
    model: { kind: 'text', source, resources: { assets: {}, components: {} } } }
  const change = vi.fn(async (input: Extract<HtmlPreviewRequest, { type: 'html-preview.development' }>): Promise<HtmlDevelopmentStatus> =>
    input.action === 'start' ? running : stopped)
  const workspaceFiles = vi.fn(async (input: HtmlPreviewRequest) => {
    if (input.type === 'html-preview.development') return development = await change(input)
    if (input.type !== 'html-preview.open') return { released: true }
    ++opens
    return { documentId: 'doc', epoch: 'epoch', revision: committed.revision, bindingVersion: 1, development,
      leaseId: `lease-${opens}`, loadId: `load-${opens}`, url: `courseware-preview://preview-${opens}.app/index.html` }
  })
  const listeners = new Set<(event: WorkspaceFilesChange) => void>()
  vi.stubGlobal('desktopAPI', { workspaceFiles, documents: subscribe && { subscribe, readAuthoringDrafts: async () => null }, onWorkspaceFilesChanged: (handler: (event: WorkspaceFilesChange) => void) => {
    listeners.add(handler)
    return () => listeners.delete(handler)
  } })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const editor = () => <HtmlDocumentEditor committed={committed} tabId="tab" source={source} onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />
  const { rerender } = render(editor())
  const edit = (next: string) => {
    source = next
    committed = { ...committed, dirty: true, revision: committed.revision + 1,
      model: { kind: 'text', source, resources: committed.model.resources } }
    rerender(editor())
  }
  const frame = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  const receive = (message: object) => act(() => { window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow, data: { protocol: 1, leaseId: `lease-${opens}`, loadId: `load-${opens}`, ...message },
  })) })
  const ready = () => receive({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
  const changed = (...changedPaths: string[]) => act(async () => {
    listeners.forEach(listener => listener({ workspaceId: 'workspace', changedPaths }))
  })
  return { frame, change, opens: () => opens, ready, receive, changed, edit }
}

it('patches only inline style changes on an ordinary page and reloads on live rule mismatch', async () => {
  const before = '<style>.actor{animation:walk 3s}</style><script>let cast=1</script>'
  const { frame, ready, edit, opens, change } = await openEditor(undefined, before)
  ready()
  const messages: unknown[] = []
  let accepted = true
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((...args: unknown[]) => {
    if ((args[0] as { type: string }).type !== 'html-preview.styles') return
    messages.push(args[0])
    ;(args[2] as MessagePort[])[0]!.postMessage(accepted)
  })
  const patch = { expected: '.actor{animation:walk 3s}', css: '.actor{animation:walk 4s}' }
  edit(before.replace('3s', '4s'))
  expect(messages).toEqual([{ type: 'html-preview.styles', loadId: 'load-1', styles: [], inline: [patch] }])
  edit(before)
  expect(messages[1]).toMatchObject({ inline: [{ expected: patch.css, css: patch.expected }] })
  expect(opens()).toBe(1)
  accepted = false
  edit(before.replace('3s', '5s'))
  await waitFor(() => expect(opens()).toBe(2))
  expect(change).not.toHaveBeenCalled()
})

it('withholds a late imported stylesheet after undo and can deliver the pending transform on redo', async () => {
  const draft = { ...running, currentDraft: true }
  let event!: (event: DocumentHostEvent) => void
  const unsubscribe = vi.fn()
  const { frame, change, ready } = await openEditor(draft, undefined, cb => { event = cb; return unsubscribe })
  ready()
  const messages: unknown[] = []
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((...args: unknown[]) => {
    if ((args[0] as { type: string }).type !== 'html-preview.styles') return
    messages.push(args[0])
    ;(args[2] as MessagePort[])[0]!.postMessage(true)
  })
  const inputs = (revision: number) => [{ documentId: 'colors', epoch: 'sheet', revision }]
  const pink = [{ id: 'theme.css', css: 'body{color:pink}' }]
  let finish!: (value: HtmlDevelopmentStatus) => void
  change.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...draft, styles: [], styleInputs: inputs(3) })
  await act(async () => { fireEvent.click(button('更新样式')) })
  event({ type: 'state', head: inputs(2)[0] as DocumentSnapshotHead })
  await act(async () => { finish({ ...draft, styles: pink, styleInputs: inputs(1) }) })
  expect(messages).toEqual([])
  expect(screen.getByRole('alert')).toHaveTextContent('样式文件已变化')
  expect(unsubscribe).toHaveBeenCalledOnce()
  fireEvent.click(button('更新样式'))
  await waitFor(() => expect(messages).toEqual([expect.objectContaining({ styles: pink })]))
})

it('keeps a current draft live across source edits and advances styles only on a frame receipt', async () => {
  const draft = { ...running, currentDraft: true }
  const before = '<style>:root{--accent:red}</style><script>let count=1</script><input>'
  const { frame, change, opens, ready, edit } = await openEditor(draft, before)
  ready()
  const messages: unknown[] = []
  let accepted = false
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((...args: unknown[]) => {
    if ((args[0] as { type: string }).type !== 'html-preview.styles') return
    messages.push(args[0])
    ;(args[2] as MessagePort[])[0]!.postMessage(accepted)
  })
  fireEvent.click(button('源码'))
  edit(before.replace('red', 'blue'))
  await act(async () => { fireEvent.click(button('预览')) })
  expect(opens()).toBe(1)
  expect(screen.queryByText(/正在连接预览/)).toBeNull()
  expect(screen.getByText(/入口样式已修改/)).toBeVisible()
  expect(messages).toHaveLength(0)
  const styles = [{ id: 'base.css', css: 'html{margin:0}' }]
  change.mockResolvedValueOnce({ ...draft, styles }).mockResolvedValue({ ...draft, styles: [] })
  fireEvent.click(button('更新样式'))
  await screen.findByText(/未能确认页面中的原样式/)
  expect(change).toHaveBeenLastCalledWith({ type: 'html-preview.development', leaseId: 'lease-1', tabId: 'tab', action: 'styles', entryRevision: 2 })
  const patch = { expected: ':root{--accent:red}', css: ':root{--accent:blue}' }
  expect(messages[0]).toEqual({ type: 'html-preview.styles', loadId: 'load-1', styles, inline: [patch] })
  accepted = true
  fireEvent.click(button('更新样式'))
  await waitFor(() => expect(screen.queryByText(/入口样式已修改/)).toBeNull())
  expect(messages[1]).toEqual(messages[0])
  edit(before)
  fireEvent.click(button('更新样式'))
  await waitFor(() => expect(screen.queryByText(/入口样式已修改/)).toBeNull())
  expect(messages[2]).toMatchObject({ styles: [], inline: [{ expected: patch.css, css: patch.expected }] })
  let finish!: (value: HtmlDevelopmentStatus) => void
  change.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  edit(before.replace('red', 'pink'))
  await act(async () => { fireEvent.click(button('更新样式')) })
  edit(before)
  await act(async () => { finish({ ...draft, styles: [] }) })
  expect(screen.getByRole('alert')).toHaveTextContent('网页入口已变化')
  expect(messages).toHaveLength(3)
  expect(screen.queryByText(/入口样式已修改/)).toBeNull()
  edit(before.replace('red', 'blue').replace('count=1', 'count=2'))
  expect(screen.getByText(/预览仍在运行上一版/)).toBeVisible()
  await act(async () => { fireEvent.click(button('更新样式')) })
  expect(screen.getByRole('alert')).toHaveTextContent('请刷新当前稿')
  expect(messages).toHaveLength(3)
  expect(opens()).toBe(1)
  expect(screen.getByTitle('HTML 预览')).toBe(frame)
})

it('keeps ordinary HTML free of development actions', async () => {
  const { ready, receive, changed, change, opens } = await openEditor()
  ready()
  receive({ event: 'diagnostics', seq: 1, messages: ['脚本加载失败 · widget.js'] })
  await changed('widget.js')
  expect(change).not.toHaveBeenCalled()
  change.mockResolvedValueOnce({ running: false, recognized: false })
  await changed('package.json')
  expect(screen.getByText(/脚本加载失败 · widget.js/)).toBeVisible()
  expect(screen.queryByText(/Vite 工程/)).toBeNull()
  expect(screen.queryByRole('button', { name: /开发服务/ })).toBeNull()
  expect(opens()).toBe(1)
})

it('discovers a late Vite manifest without restarting the entry, keeps diagnostics and waits for actual launch', async () => {
  const { frame, ready, receive, changed, change, opens } = await openEditor()
  ready()
  receive({ event: 'diagnostics', seq: 1, messages: ['脚本加载失败 · routes.tsx'] })
  const direct = frame.src
  change.mockResolvedValueOnce({ running: false, recognized: true })
  await changed('app/package.json', 'app/src/routes.tsx')
  await changed('app/node_modules')
  expect(change).toHaveBeenCalledExactlyOnceWith({ type: 'html-preview.development', action: 'status', leaseId: 'lease-1', tabId: 'tab' })
  const notice = screen.getByText(/已识别 Vite 工程/)
  expect(notice).toHaveTextContent('当前直接预览 HTML')
  expect(notice).toHaveTextContent('预览当前稿')
  expect(notice).toHaveTextContent('脚本加载失败 · routes.tsx')
  expect(frame.src).toBe(direct)
  await act(async () => { fireEvent.click(button('预览当前稿')) })
  expect(change).toHaveBeenLastCalledWith({ type: 'html-preview.development', action: 'current', leaseId: 'lease-1', tabId: 'tab' })
  expect(opens()).toBe(1)
  expect(notice).toBeVisible()
  change.mockResolvedValueOnce({ ...running, currentDraft: true })
  await act(async () => { fireEvent.click(button('预览当前稿')) })
  expect(opens()).toBe(2)
  expect(frame.src).not.toBe(direct)
  ready()
  expect(screen.queryByText(/脚本加载失败|已识别 Vite 工程/)).toBeNull()
  expect(button('刷新当前稿')).toHaveAttribute('aria-pressed', 'true')
  receive({ event: 'diagnostics', seq: 1, messages: ['脚本出错 · ReferenceError'] })
  expect(screen.getByText(/脚本出错 · ReferenceError/)).not.toHaveTextContent('预览当前稿')
})

it('settles input, waits for confirmation once and refreshes the current preview only on actual start and stop', async () => {
  const { change, opens } = await openEditor(stopped)
  const flush = vi.fn(async () => {})
  const release = workbenchSelection.register('doc', vi.fn(), flush)
  try {
    const start = button('启动开发服务')
    flush.mockRejectedValueOnce(new Error('输入尚未完成'))
    fireEvent.click(start)
    await screen.findByText('输入尚未完成')
    expect(change).not.toHaveBeenCalled()
    let cancel!: (result: HtmlDevelopmentStatus) => void
    change.mockImplementationOnce(() => new Promise(resolve => { cancel = resolve }))
    fireEvent.click(start)
    await waitFor(() => expect(change).toHaveBeenCalledWith({ type: 'html-preview.development', tabId: 'tab', leaseId: 'lease-1', action: 'start' }))
    expect(start).toBeDisabled()
    fireEvent.click(start)
    await act(async () => cancel(stopped))
    expect(change).toHaveBeenCalledOnce()
    expect(start).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(opens()).toBe(1)

    await act(async () => { fireEvent.click(start) })
    const stop = button('停止开发服务')
    expect(stop.title).toContain(running.origin)
    expect(stop.title).toContain('更多 → 重新加载预览')
    expect(opens()).toBe(2)
    await act(async () => { fireEvent.click(stop) })
    expect(change).toHaveBeenLastCalledWith({ type: 'html-preview.development', tabId: 'tab', leaseId: 'lease-2', action: 'stop' })
    expect(button('启动开发服务')).toBeEnabled()
    expect(opens()).toBe(3)
  } finally { release() }
})

it('reports an unexpected exit once across both toolbars and preserves the composing source editor until input ends', async () => {
  const { change, opens } = await openEditor(stopped)
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button('启动开发服务')) })
  fireEvent.click(button('源码'))
  const source = screen.getByRole('textbox', { name: '纯文本编辑' })
  fireEvent.compositionStart(source)
  await act(async () => vi.advanceTimersByTimeAsync(2500))
  expect(change).toHaveBeenCalledTimes(2)
  expect(change).toHaveBeenLastCalledWith({ type: 'html-preview.development', tabId: 'tab', leaseId: 'lease-2', action: 'status' })
  expect(screen.getByRole('alert')).toHaveTextContent('开发服务已退出')
  expect(opens()).toBe(2)
  await act(async () => { fireEvent.compositionEnd(source) })
  expect(opens()).toBe(3)
  expect(screen.getByRole('textbox', { name: '纯文本编辑' })).toBe(source)
  expect(button('启动开发服务')).toBeEnabled()
})
