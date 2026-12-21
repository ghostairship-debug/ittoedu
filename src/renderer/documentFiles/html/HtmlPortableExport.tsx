import { useState } from 'react'
import { X } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlDocumentExportRequest } from '../../../shared/workbench/htmlDocumentExport'
import { workbenchSelection } from '../../workbench/SelectionContextController'

type ExportState = {
  busy?: boolean
  requestId?: string
  cancelling?: boolean
  notice?: { error?: boolean; warning?: boolean; message: string; path?: string }
}

/** Source and preview have separate toolbar instances. Keep the running export on the tab. */
export function useHtmlPortableExport(committed: DocumentSnapshot) {
  const [{ busy, requestId, cancelling, notice }, setState] = useState<ExportState>({})
  const [profile, setProfile] = useState<NonNullable<HtmlDocumentExportRequest['readerProfile']>>('safe')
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
        ...(profile !== 'safe' && { readerProfile: profile }),
        bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
      setState(result ? { notice: { path: result.path, warning: Boolean(result.warning),
        message: result.warning ? '已写出网页。' + result.warning : '已导出离线网页' } } : {})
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
      : <>
        <select aria-label="网页交付保护" value={profile} disabled={busy}
          title="安全档压缩代码。增强档另限制文本选择与复制，自检失败时回退安全档。网页内容仍可被提取。"
          onChange={event => setProfile(event.target.value as typeof profile)}>
          <option value="safe">安全档</option>
          <option value="enhanced">增强档</option>
          <option value="uncompressed">未压缩副本</option>
        </select>
        <button type="button" disabled={busy} onClick={() => void exportCurrent()}
          title="导出可独立打开的 HTML 副本，保留原件">{busy ? '正在导出…' : '导出离线网页'}</button>
      </>,
    notice: notice && <div className="html-preview-pane__notice html-preview-pane__diagnostics" role={notice.error ? 'alert' : 'status'}
      style={notice.error ? { background: 'var(--danger-soft)', color: 'var(--danger)' }
        : notice.warning ? undefined : { background: 'var(--panel-bg-elevated)', color: 'var(--text-primary)' }}>
      <div style={{ minWidth: 0, whiteSpace: 'pre-wrap', userSelect: 'text' }}>
        {notice.message}
        {notice.path && <div>{notice.path}</div>}
      </div>
      <button type="button" className="icon-button" aria-label="关闭导出提示" style={{ position: 'sticky', top: 0, alignSelf: 'flex-start' }}
        onClick={() => setState(current => ({ ...current, notice: undefined }))}><X size={16} /></button>
    </div>,
  }
}
