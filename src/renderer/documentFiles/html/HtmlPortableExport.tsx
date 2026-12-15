import { useState } from 'react'
import { X } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { workbenchSelection } from '../../workbench/SelectionContextController'

type ExportState = {
  busy?: boolean
  requestId?: string
  cancelling?: boolean
  notice?: { error?: boolean; message: string }
}

/** Source and preview have separate toolbar instances. Keep the running export on the tab. */
export function useHtmlPortableExport(committed: DocumentSnapshot) {
  const [{ busy, requestId, cancelling, notice }, setState] = useState<ExportState>({})
  async function exportCurrent() {
    setState({ busy: true })
    let unsubscribe: (() => void) | undefined
    try {
      const api = window.desktopAPI
      if (!api?.exportHtml) throw new Error('导出服务尚未就绪，请稍后重试。')
      // The input owner may advance the revision while applying the visible text draft.
      const { documentId, epoch, revision, binding } = await workbenchSelection.prepare(committed.documentId)
      if (documentId !== committed.documentId || epoch !== committed.epoch) throw new Error('网页已重新打开，请重新导出。')
      if (api.cancelHtmlBuild) unsubscribe = api.onHtmlBuildStarted?.(started => {
        if (started.documentId === documentId) setState({ busy: true, requestId: started.requestId })
      })
      const result = await api.exportHtml({ type: 'html-document', documentId, epoch, revision,
        bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
      setState(result ? { notice: { message: `${result.warning ? '已写出网页。' + result.warning : '已导出离线网页'}\n${result.path}` } } : {})
    } catch (error) {
      setState({ notice: { error: true, message: error instanceof Error ? error.message : '未能导出离线网页，请重试。' } })
    } finally { unsubscribe?.() }
  }
  async function cancelBuild(id: string) {
    setState({ busy: true, requestId: id, cancelling: true })
    try { await window.desktopAPI.cancelHtmlBuild!(id) }
    catch (error) {
      setState(current => current.requestId === id ? { busy: true, requestId: id,
        notice: { error: true, message: error instanceof Error ? error.message : '未能取消构建，请重试。' } } : current)
    }
  }
  return {
    button: requestId
      ? <button type="button" disabled={cancelling} onClick={() => void cancelBuild(requestId)}
          title="停止本次构建并取消导出">{cancelling ? '正在取消…' : '取消构建'}</button>
      : <button type="button" disabled={busy} onClick={() => void exportCurrent()}
          title="导出可独立打开的 HTML 副本，保留原件">{busy ? '正在导出…' : '导出离线网页'}</button>,
    notice: notice && <div className="toast" role={notice.error ? 'alert' : 'status'}
      style={notice.error ? undefined : { background: 'var(--panel-bg-elevated)', color: 'var(--text-primary)', borderColor: 'var(--border)' }}>
      <div className="toast__content" style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>{notice.message}</div>
      <button type="button" className="icon-button" aria-label="关闭导出提示" onClick={() => setState(current => ({ ...current, notice: undefined }))}><X size={16} /></button>
    </div>,
  }
}
