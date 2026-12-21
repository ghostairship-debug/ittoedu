import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LegacyPptImportResult } from '../../shared/ipcTypes'
import { preparePptxCourseOffThread } from '../project/pptxImportClient'

interface Props {
  onClose(): void
  onImport(name: string, bytes: Uint8Array): Promise<void>
}

export function GlxPptImportDialog({ onClose, onImport }: Props) {
  const [pending, setPending] = useState<'reading' | 'stopping' | 'importing'>()
  const [preview, setPreview] = useState<LegacyPptImportResult & { notices: string[] }>()
  const [message, setMessage] = useState('')
  const sequence = useRef(0)
  const current = useRef<{ controller: AbortController; legacy: boolean } | undefined>(undefined)
  const report = (error: unknown) => setMessage(error instanceof Error ? error.message : '未能导入演示文稿。')
  const stop = async () => {
    const operation = current.current
    current.current = undefined
    operation?.controller.abort(new Error('PPTX 导入已取消'))
    if (operation?.legacy) await window.desktopAPI?.legacyPpt({ operation: 'cancel' })
  }
  useEffect(() => () => { sequence.current++; void stop().catch(() => undefined) }, [])
  async function cancel() {
    const token = ++sequence.current
    setPending('stopping')
    try { await stop() }
    catch (error) { if (sequence.current === token) report(error) }
    finally { if (sequence.current === token) setPending(undefined) }
  }
  async function read(file?: File) {
    const token = ++sequence.current
    const operation = { controller: new AbortController(), legacy: !file }
    const signal = operation.controller.signal
    current.current = operation
    setPreview(undefined); setMessage(''); setPending('reading')
    try {
      if (!window.desktopAPI) throw new Error('请在桌面版打开此演示文稿。')
      const original = file ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
        : await window.desktopAPI.legacyPpt({ operation: 'select' })
      operation.legacy = false
      if (!original || signal.aborted) return
      const { issues } = await preparePptxCourseOffThread(original.bytes, original.name, signal)
      if (token === sequence.current) setPreview({ ...original,
        notices: issues.map(issue => (issue.page ? '第 ' + issue.page + ' 页 · ' : '') + issue.message) })
    } catch (error) { if (token === sequence.current) report(error) }
    finally { if (token === sequence.current) { current.current = undefined; setPending(undefined) } }
  }
  async function commit() {
    if (!preview || pending) return
    setPending('importing'); setMessage('')
    try { await onImport(preview.name, preview.bytes); onClose() }
    catch (error) { report(error); setPending(undefined) }
  }
  return createPortal(<div className="modal-backdrop" role="presentation">
    <section className="modal" role="dialog" aria-modal="true" aria-label="从 PPT 新建工程"
      onKeyDown={e => { if (e.key === 'Escape' && !pending) onClose() }}>
      <h2 className="modal__title">从 PPT 新建工程</h2>
      <p>旧版 PPT 需要本机 PowerPoint 或 LibreOffice 转成 PPTX。完整演示文稿会嵌入新工程，原文件保持不变。</p>
      <button type="button" autoFocus disabled={!!pending} onClick={() => void read()}>导入旧版 PPT</button>
      <p><label>选择 PPTX <input aria-label="选择 PPTX" type="file" accept=".pptx" disabled={!!pending}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void read(file) }} /></label></p>
      {preview && <p>{preview.name}</p>}
      {!!preview?.notices.length && <ul>{preview.notices.map((value, index) => <li key={index}>{value}</li>)}</ul>}
      {message && <p role="alert">{message}</p>}
      {pending && <p role="status">{pending === 'stopping' ? '正在取消读取，等待转换清理完成…'
        : pending === 'reading' ? '正在读取演示文稿…' : '正在新建工程…'}</p>}
      <footer className="modal__actions">
        {pending === 'reading' || pending === 'stopping'
          ? <button type="button" disabled={pending === 'stopping'} onClick={() => void cancel()}>{pending === 'reading' ? '取消读取' : '正在取消读取…'}</button>
          : <button type="button" disabled={!!pending} onClick={onClose}>关闭</button>}
        {preview && <button type="button" disabled={!!pending} onClick={() => void commit()}>确认导入完整原件</button>}
      </footer>
    </section>
  </div>, document.body)
}
