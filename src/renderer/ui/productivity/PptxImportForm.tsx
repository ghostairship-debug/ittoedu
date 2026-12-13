import { componentContainers } from '../../../shared/contracts/component-platform/project'
import { useEffect, useRef, useState } from 'react'
import type { ProductivityContext } from '../../authoring/productivity'
import type { DesignProductionStep } from '../../authoring/productivity'
import type { PptxImportDraft } from '../../../shared/workbench/pptxImport'
import { parsePptxImportOffThread } from '../../project/pptxImportClient'
import { planPptxImportTransaction } from '../../project/pptxImportTransaction'
import type { ProductivityDialogProps } from './ProductivityDialog'

const issueLabels: Record<string, string> = { graphicFrame: '表格、图表等图形对象', grpSp: '分组对象', cxnSp: '连接线', AlternateContent: '替代格式内容', oleObj: '嵌入文档', videoFile: '视频', audioFile: '音频', custGeom: '自定义形状', gradFill: '渐变填充', pattFill: '图案填充' }

export function PptxImportForm({ getContext, onCommit, onClose }: ProductivityDialogProps) {
  const [preview, setPreview] = useState<{ context: ProductivityContext; draft: PptxImportDraft; name: string; step: DesignProductionStep } | null>(null)
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const [committing, setCommitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const sequence = useRef(0)
  const legacyActive = useRef(false)
  const activeRead = useRef<AbortController | null>(null)
  const stopRead = async () => {
    activeRead.current?.abort(new Error('PPTX 导入已取消')); activeRead.current = null
    const legacy = legacyActive.current
    legacyActive.current = false
    if (legacy) await window.desktopAPI?.legacyPpt({ operation: 'cancel' })
  }
  const cancel = async () => {
    const request = ++sequence.current
    setCancelling(true)
    try { await stopRead() }
    catch (error) { if (sequence.current === request) setMessage(error instanceof Error ? error.message : '取消读取未完成') }
    finally { if (sequence.current === request) { setBusy(false); setCancelling(false) } }
  }
  useEffect(() => () => { sequence.current++; void stopRead().catch(() => {}) }, [])
  const stage = async (bytes: Uint8Array, filename: string, context: ProductivityContext, request: number, signal: AbortSignal) => {
    const canvas = componentContainers(context.document).find(surface => surface.id === context.target.surfaceId)?.designSize ?? { width: 1280, height: 720 }
    const draft = await parsePptxImportOffThread(bytes, filename, canvas, signal)
    signal.throwIfAborted()
    if (sequence.current !== request) return
    const name = filename.replace(/\.pptx$/i, '')
    const step = planPptxImportTransaction(context.target, draft, name, { canvas, source: { bytes, filename } })
    if (sequence.current === request) setPreview({ context, draft, name, step })
  }
  const read = async (file: File) => {
    const request = ++sequence.current
    const controller = new AbortController()
    setPreview(null); setMessage(''); setBusy(true); setCancelling(false)
    try {
      await stopRead()
      if (sequence.current !== request) return
      activeRead.current = controller
      const context = getContext()
      await stage(new Uint8Array(await file.arrayBuffer()), file.name, context, request, controller.signal)
    } catch (error) { if (sequence.current === request) setMessage(error instanceof Error ? error.message : 'PPTX 无法导入') }
    finally { if (sequence.current === request) { setBusy(false); if (activeRead.current === controller) activeRead.current = null } }
  }
  const readLegacy = async () => {
    const request = ++sequence.current
    const controller = new AbortController()
    setPreview(null); setMessage(''); setBusy(true); setCancelling(false)
    try {
      await stopRead()
      if (sequence.current !== request) return
      activeRead.current = controller; legacyActive.current = true
      const context = getContext()
      if (!window.desktopAPI) throw new Error('旧 PPT 转换需要桌面版及本机 PowerPoint 或 LibreOffice；请先另存为 .pptx')
      const converted = await window.desktopAPI.legacyPpt({ operation: 'select' })
      if (converted && sequence.current === request) await stage(converted.bytes, converted.name, context, request, controller.signal)
    } catch (error) { if (sequence.current === request) setMessage(error instanceof Error ? error.message : '旧 PPT 转换失败') }
    finally { if (sequence.current === request) { setBusy(false); legacyActive.current = false; if (activeRead.current === controller) activeRead.current = null } }
  }
  const commit = async () => {
    if (!preview || busy) return
    setBusy(true); setCommitting(true)
    try {
      const live = getContext(), captured = preview.context
      if (live.target.documentId !== captured.target.documentId || live.target.epoch !== captured.target.epoch) throw new Error('工程会话已变化，请重新选择文件并预览')
      if (await onCommit(preview.step)) onClose()
      else setMessage('导入未提交，请重新选择文件并预览')
    } catch (error) { setMessage(error instanceof Error ? error.message : '导入未提交') }
    finally { setBusy(false); setCommitting(false) }
  }
  return <div>
    <p>导入为新的可编辑演示页面。支持文字与上下标、基础形状与线条、嵌套分组、跨页跳转、文字网页链接、内嵌 PNG / JPEG / GIF / WebP 及图片背景、图片颜色替换透明和合并表格；母版与版式装饰保持共享，修改会应用到对应页面。无法转换的对象和简化的效果会在下方列出，确认后仅导入可用内容。普通 PPTX 无需 Office；旧 PPT 由本机 PowerPoint 或 LibreOffice 转成临时副本，原文件不会被修改。</p>
    <label>选择 PPTX <input type="file" accept=".pptx" aria-label="选择 PPTX" disabled={busy} onChange={e => { const file = e.target.files?.[0]; if (file) void read(file); e.target.value = '' }} /></label>
    <button type="button" disabled={busy} onClick={() => void readLegacy()}>导入旧版 PPT</button>
    {busy && !committing && <button type="button" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? '正在取消读取…' : '取消读取'}</button>}
    {busy && <p role="status">{committing ? '正在导入页面与素材…' : cancelling ? '正在取消读取，等待转换清理完成…' : '正在检查页面与素材…'}</p>}
    {preview && <div><h3>{preview.name}：{preview.draft.slides.length} 页，{preview.draft.assets.length} 个素材</h3>
      <ul>{preview.draft.slides.map((slide, index) => <li key={index}>第 {slide.sourcePage ?? index + 1} 页：{slide.title} · {slide.items.length} 个页面对象 · {(slide.sharedKeys ?? []).reduce((n, key) => n + (preview.draft.shared?.find(group => group.key === key)?.items.length ?? 0), 0)} 个共享对象</li>)}</ul>
      <ul>{preview.draft.notes.map(note => <li key={note}>{note}</li>)}</ul>
      {!!preview.draft.issues.length && <section aria-label="PPTX 导入提示"><h4>未保留或已简化的内容（{preview.draft.issues.length} 项）</h4>
        <ul>{preview.draft.issues.map((issue, index) => <li key={index}>第 {issue.page} 页：{issueLabels[issue.type] ?? issue.type} — {issue.message}</li>)}</ul>
        <p>不支持的复杂内容可在源软件转换后重试，或另存图片并通过图片入口补入。本次不会自动生成图片。确认后可整体撤销。</p>
      </section>}
      <button className="design-production-dialog__submit" type="button" disabled={busy} onClick={() => { void commit() }}>确认导入可用内容</button>
    </div>}
    {message && <p role="alert" style={{ whiteSpace: 'pre-wrap' }}>{message}</p>}
  </div>
}
