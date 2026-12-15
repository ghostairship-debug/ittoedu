import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlDocumentEditor } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { HtmlDevelopmentStatus, HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const running = { running: true, origin: 'http://127.0.0.1:5178' }
const stopped = { running: false }
const button = (name: string) => screen.getByRole('button', { name })

async function openEditor(initial?: HtmlDevelopmentStatus) {
  let development = initial, opens = 0
  const source = '<main>项目</main>'
  const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1, dirty: false, saving: false,
    recoverable: true, undoDepth: 0, redoDepth: 0, binding: { kind: 'file', path: '/project/index.html', version: 'v1', bindingVersion: 1 },
    model: { kind: 'text', source, resources: { assets: {}, components: {} } } }
  const change = vi.fn(async (input: Extract<HtmlPreviewRequest, { type: 'html-preview.development' }>): Promise<HtmlDevelopmentStatus> =>
    input.action === 'start' ? running : stopped)
  const workspaceFiles = vi.fn(async (input: HtmlPreviewRequest) => {
    if (input.type === 'html-preview.development') return development = await change(input)
    if (input.type !== 'html-preview.open') return { released: true }
    ++opens
    return { documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, development,
      leaseId: `lease-${opens}`, loadId: `load-${opens}`, url: `courseware-preview://preview-${opens}.app/index.html` }
  })
  vi.stubGlobal('desktopAPI', { workspaceFiles })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  render(<HtmlDocumentEditor committed={committed} tabId="tab" source={source} onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const frame = await screen.findByTitle('HTML 预览')
  return { frame, change, opens: () => opens }
}

it('keeps ordinary HTML free of development actions', async () => {
  await openEditor()
  expect(screen.queryByRole('button', { name: /开发服务/ })).toBeNull()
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
