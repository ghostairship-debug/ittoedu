import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, GitCompareArrows, X } from 'lucide-react'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import type { WorkspaceSourceComparison } from '../../composition/workspaceSourceComparison'
import './SourceComparisonDialog.css'

const DocumentDiff = lazy(async () => ({ default: (await import('../../lessonWorkspace/view/OriginalDocumentDiff')).OriginalDocumentDiff }))
const ProgramDiff = lazy(async () => ({ default: (await import('../../lessonWorkspace/view/OriginalProgramDiff')).OriginalProgramDiff }))

function Picture({ bytes, name, title }: { bytes: Uint8Array; name: string; title: string }) {
  const [src, setSrc] = useState('')
  const [size, setSize] = useState('')
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: fileResourceMime(name) }))
    setSrc(url)
    setSize('')
    return () => URL.revokeObjectURL(url)
  }, [bytes, name])
  return <figure>
    {src && <img src={src} alt={title} onLoad={event => {
      const { naturalWidth, naturalHeight } = event.currentTarget
      setSize(naturalWidth + ' × ' + naturalHeight)
    }} onError={() => setSize('这份图片无法预览')} />}
    <figcaption>{title}　{size}</figcaption>
  </figure>
}

export function SourceComparisonDialog({ name, history, comparison, close, pending, issue, children }: {
  name: string
  history?: string
  comparison: WorkspaceSourceComparison
  close(): void
  pending: boolean
  issue: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(<dialog ref={ref} className="modal source-comparison" aria-label="查看来源差异"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!pending) close() }}>
    <header>
      <GitCompareArrows size={19} aria-hidden="true" /><h2>查看来源差异</h2>
      <button type="button" aria-label="关闭来源差异" disabled={pending} onClick={close}><X size={17} /></button>
    </header>
    <div className="source-comparison__pair">
      <div><span>工程当前稿</span><strong>{name}</strong></div>
      <ArrowRight size={16} aria-hidden="true" />
      <div><span>{history ? '本地版本 · ' + history : '工作空间已保存稿'}</span><strong>{comparison.path}</strong></div>
    </div>
    <div className="source-comparison__body">
      <Suspense fallback={<p role="status">正在读取差异…</p>}>
        {comparison.format === 'html' ? <ProgramDiff comparison={comparison} />
          : comparison.format === 'image' ? <>
            <div className="source-comparison__pictures">
              <Picture bytes={comparison.current} name={name} title="工程当前稿" />
              <Picture bytes={comparison.incoming} name={comparison.path} title="所选来源" />
            </div>
            <p>这里显示两份原图。采用后保留画布上的画框和裁切设置。</p>
          </> : <DocumentDiff comparison={comparison} />}
      </Suspense>
    </div>
    <footer>
      {issue && <p role="alert">{issue}</p>}
      <div>
        {children}
        <button type="button" className="secondary-button" disabled={pending} onClick={close}>返回</button>
      </div>
    </footer>
  </dialog>, document.body)
}
