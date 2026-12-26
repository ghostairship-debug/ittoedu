import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useHtmlPortableExport } from '../../src/renderer/documentFiles/html/HtmlPortableExport'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'session', revision: 1, dirty: true, saving: false,
  recoverable: true, undoDepth: 1, redoDepth: 0, binding: { kind: 'untitled', suggestedName: 'draft.html' },
  model: { kind: 'text', source: '<p>before</p>', resources: { assets: {}, components: {} } } }

function Toolbar({ mode = 'preview', snapshot = committed }: { mode?: string; snapshot?: DocumentSnapshot }) {
  const portable = useHtmlPortableExport(snapshot)
  return <><div key={mode}>{portable.button}</div>{portable.notice}</>
}

it('confirms visible input first, then sends only the settled identity and reports the selected file', async () => {
  const prepare = vi.fn(async () => ({ ...committed, revision: 2 }))
  const unregister = workbenchSelection.register('doc', prepare)
  const exportHtml = vi.fn(async () => ({ path: 'result.html' }))
  vi.stubGlobal('desktopAPI', { exportHtml })
  const view = render(<Toolbar />)
  try {
    const button = screen.getByRole('button', { name: '导出离线网页' })
    fireEvent.click(button)
    expect(await screen.findByRole('status')).toHaveTextContent('result.html')
    expect(exportHtml).toHaveBeenCalledWith({ type: 'html-document', documentId: 'doc', epoch: 'session', revision: 2, bindingVersion: null })
    view.rerender(<Toolbar snapshot={{ ...committed, revision: 2 }} />)
    expect(screen.getByRole('status')).toHaveTextContent('原稿还有未保存的修改')
    view.rerender(<Toolbar snapshot={{ ...committed, revision: 2, dirty: false }} />)
    expect(screen.getByRole('status')).not.toHaveTextContent(/未保存|重新导出/)
    prepare.mockRejectedValueOnce(new Error('输入尚未完成'))
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('输入尚未完成')
    expect(exportHtml).toHaveBeenCalledTimes(1)
  } finally { view.unmount(); unregister(); vi.unstubAllGlobals() }
})

it('submits the chosen reader protection profile from the current HTML toolbar', async () => {
  const unregister = workbenchSelection.register('doc', async () => committed)
  const exportHtml = vi.fn(async () => ({ path: 'copy.html', warning: '已回退安全档' }))
  vi.stubGlobal('desktopAPI', { exportHtml })
  const view = render(<Toolbar />)
  try {
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['压缩代码', '限制复制', '未压缩副本'])
    fireEvent.change(screen.getByLabelText('网页交付保护'), { target: { value: 'enhanced' } })
    fireEvent.click(screen.getByRole('button', { name: '导出离线网页' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已回退安全档')
    expect(exportHtml).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'doc', readerProfile: 'enhanced' }))
  } finally { view.unmount(); unregister(); vi.unstubAllGlobals() }
})

it('keeps the warning and selectable export path in the document until dismissed across view changes', async () => {
  const unregister = workbenchSelection.register('doc', async () => committed)
  const path = 'D:/共享目录/' + '导出项目'.repeat(30) + '.html'
  const warning = '有动态内容，请确认离线显示。'
  vi.stubGlobal('desktopAPI', { exportHtml: async () => ({ path, warning }) })
  const view = render(<Toolbar />)
  try {
    fireEvent.click(screen.getByRole('button', { name: '导出离线网页' }))
    const notice = await screen.findByRole('status')
    expect(notice).toHaveClass('html-preview-pane__notice')
    expect(notice).toHaveTextContent(warning)
    expect(screen.getByText(path).parentElement).toHaveStyle({ userSelect: 'text' })
    view.rerender(<Toolbar mode="source" snapshot={{ ...committed, revision: 2 }} />)
    expect(screen.getByRole('status')).toHaveTextContent('重新导出')
    expect(screen.getByRole('status')).toHaveTextContent(warning)
    expect(screen.getByRole('status')).toHaveTextContent(path)
    fireEvent.click(screen.getByRole('button', { name: '关闭导出提示' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: '导出离线网页' })).toHaveFocus()
  } finally { view.unmount(); unregister(); vi.unstubAllGlobals() }
})

it('offers cancellation only for this confirmed build and waits for Main to finish stopping it', async () => {
  const unregister = workbenchSelection.register('doc', async () => committed)
  const unsubscribe = vi.fn()
  let start!: (input: { documentId: string; requestId: string }) => void
  let finish!: (result: null) => void
  const exportHtml = vi.fn(() => new Promise<null>(resolve => { finish = resolve }))
  const cancelHtmlBuild = vi.fn(async () => {})
  vi.stubGlobal('desktopAPI', { exportHtml, cancelHtmlBuild,
    onHtmlBuildStarted(callback: typeof start) { start = callback; return unsubscribe } })
  const view = render(<Toolbar />)
  try {
    fireEvent.click(screen.getByRole('button', { name: '导出离线网页' }))
    await waitFor(() => expect(exportHtml).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name: '正在导出…' })).toBeDisabled()
    act(() => start({ documentId: 'other', requestId: 'ignore' }))
    expect(screen.queryByText('取消构建')).toBeNull()
    act(() => start({ documentId: 'doc', requestId: 'active' }))
    view.rerender(<Toolbar mode="source" />)
    expect(cancelHtmlBuild).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消构建' }))
    expect(cancelHtmlBuild).toHaveBeenCalledWith('active')
    expect(screen.getByRole('button', { name: '正在取消…' })).toBeDisabled()
    await act(async () => finish(null))
    expect(screen.getByRole('button', { name: '导出离线网页' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '导出离线网页' })).toHaveFocus()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(unsubscribe).toHaveBeenCalledOnce()
  } finally { view.unmount(); unregister(); vi.unstubAllGlobals() }
})
