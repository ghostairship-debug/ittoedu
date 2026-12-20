import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileArchive, FileSpreadsheet, FileText, Presentation, X } from 'lucide-react'
import type { WorkspaceEmbeddedSource } from '../../shared/workbench/workspaceLinks'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { CapturedCourseTarget } from './CourseV10DocumentBridge'
import { rememberOfficeCopy, officeCopyOrigin } from './programCopyHistory'
import type { prepareOfficeBundle } from '../composition/officeBundle'
import './PortableOfficeDialog.css'

type Bundle = Awaited<ReturnType<typeof prepareOfficeBundle>>
export interface OfficeBundleStart {
  target: CapturedCourseTarget
  documents: WorkspaceEmbeddedSource[]
  snapshot: DocumentSnapshot | null
}

/** Keep the review and the delivered ZIP on the same revision, even when a
 * workspace file is saved while the author is checking the list. */
export function OfficeBundleDialog({ start, changed, close }: {
  start: OfficeBundleStart
  changed: boolean
  close(saved?: string): void
}) {
  const { target, documents } = start
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState(() => new Set(documents.map(source => source.id)))
  const [bundle, setBundle] = useState<Bundle>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  async function submit() {
    if (pending || !selected.size) return
    setPending(true)
    setError('')
    try {
      if (!bundle) {
        const { prepareOfficeBundle } = await import('../composition/officeBundle')
        setBundle(await prepareOfficeBundle(target, [...selected]))
      } else {
        const { suggestedName, bytes } = bundle
        const saved = await window.desktopAPI.exportBinary({ extension: 'zip', suggestedName, bytes })
        if (saved) {
          const snapshot = start.snapshot
          if (snapshot?.documentId === target.documentId && snapshot.epoch === target.epoch)
            await Promise.all(bundle.officeCopies.map(copy => rememberOfficeCopy(officeCopyOrigin(target, copy.id, snapshot), copy.bytes)))
          close(saved.path)
        }
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending(false) }
  }
  const count = bundle?.files.reduce((sum, file) => sum + file.linked, 0) ?? 0
  return createPortal(<dialog ref={dialog} className="modal portable-office" aria-label="取出联动 Office 文件"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!pending) close() }}>
    <header><FileArchive size={20} aria-hidden="true" /><h2>取出联动 Office 文件</h2>
      <button type="button" aria-label="关闭取出联动文件" disabled={pending} onClick={() => close()}><X size={18} /></button></header>
    <div className="portable-office__body">
      {changed && <p role="status">工程已变化。这里仍使用打开取出窗口时的内容。要取出最新稿，请关闭并刷新原件列表。</p>}
      {!bundle ? <>
        <p>选择要交给同事的文稿。它们引用的工作簿和 Word 文档会一并取出，即使没有单独勾选。</p>
        {documents.map(item => {
          const Icon = item.format === 'docx' ? FileText : Presentation
          const positions = [...new Set(item.views.map(view => view.location))]
          return <section className="portable-office__source" key={item.id}>
            <label><input type="checkbox" aria-label={item.name} disabled={pending} checked={selected.has(item.id)}
              onChange={event => {
                const next = new Set(selected)
                if (event.target.checked) next.add(item.id)
                else next.delete(item.id)
                setSelected(next); setError('')
              }} />
              <Icon size={17} aria-hidden="true" /><strong>{item.name}</strong>
              <span>引用 {Object.keys(target.project.assets[item.id].officeCells ?? {}).length} 处</span>
            </label>
            <div><small>{positions.length ? positions.join('、') : '由其他文稿引用'}</small></div>
          </section>
        })}
        <p className="portable-office__hint">只取工程内已采用的内容。包外关联保留当前文字并解除引用。下一步可核对将带走的全部文件。</p>
      </> : <>
        <p>共 {bundle.files.length} 份原件，保留 {count} 处关联。原工程和工作空间文件保持不变。</p>
        <section className="portable-office__source">
          {bundle.files.map(file => {
            const Icon = file.format === 'xlsx' ? FileSpreadsheet : file.format === 'docx' ? FileText : Presentation
            return <div className="portable-office__file" key={file.id}>
              <Icon size={17} aria-hidden="true" /><strong>{file.name}</strong>
              <span>{file.linked ? file.linked + ' 处关联' : file.format === 'xlsx' ? '整本工作簿' : '完整文稿'}</span>
            </div>
          })}
        </section>
        <p className="portable-office__hint">取出的原件包含没有展示在画布上的内容{bundle.files.some(f => f.format === 'xlsx') ? '，包括隐藏工作表和单元格' : ''}。请确认这些内容适合交给接收人。</p>
        {!!bundle.warnings.length && <details open><summary>以下内容只保留当前文字</summary>
          {bundle.warnings.map((message, index) => <p key={index}>{message}</p>)}</details>}
        <p>解压到空文件夹，用果铃把该文件夹打开为工作空间。打开文稿后，保存来源即可更新引用。其他软件可编辑文稿，可能不会保留这些关联。</p>
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="modal__actions">
      <button type="button" className="secondary-button" disabled={pending} onClick={() => {
        if (bundle) { setBundle(undefined); setError('') }
        else close()
      }}>{bundle ? '返回选择' : '取消'}</button>
      <button type="button" className="primary-button" disabled={!selected.size || pending} onClick={() => void submit()}>
        {pending ? '正在处理…' : bundle ? '保存 ZIP' : '查看文件清单'}
      </button>
    </div>
  </dialog>, document.body)
}
