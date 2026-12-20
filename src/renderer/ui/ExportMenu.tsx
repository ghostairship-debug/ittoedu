import { Archive, ChevronDown, Code, Forward, FileText, Files, FolderOutput, Link2, Presentation, SlidersHorizontal } from 'lucide-react'
import { useRef, type MouseEvent } from 'react'
import type { SingleHtmlExportMode } from '../export/course/coursePackagePreflight'
import { useDismissableDetails } from './useDismissableDetails'
import './workbenchChrome.css'

export type ExportFormat = 'single-html' | 'web-package' | 'pptx' | 'pdf' | 'docx'

export function ExportMenu({ busy, hasFlowSurface, onExport, onExportSettings, onIndependentCopy, onOfficeCopy, onOriginals }: {
  busy: boolean
  hasFlowSurface: boolean
  onExport(format: ExportFormat, singleHtmlMode?: SingleHtmlExportMode): void
  onExportSettings?(): void
  onIndependentCopy?(): void
  onOfficeCopy?(): void
  onOriginals?(): void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(ref)
  const choose = (event: MouseEvent<HTMLElement>, format: ExportFormat, mode?: SingleHtmlExportMode) => {
    if (busy) return
    event.currentTarget.closest('details')?.removeAttribute('open')
    if (mode) onExport(format, mode)
    else onExport(format)
  }
  return <details ref={ref} className="export-menu">
    <summary
      className="tool-button transfer-menu__trigger export-menu__trigger"
      data-testid="export-menu-trigger"
      title="导出文件"
      aria-label="导出"
      aria-haspopup="menu"
      aria-disabled={busy}
      onClick={(event) => { if (busy) event.preventDefault() }}
    >
      <Forward size={18} strokeWidth={3} style={{ transform: 'rotate(-35deg)' }} aria-hidden="true" />
      导出
      <ChevronDown size={11} aria-hidden="true" />
    </summary>
    <div className="export-menu__panel" role="menu" aria-label="选择导出格式">
      <div className="export-menu__title">选择导出格式</div>
      <button type="button" role="menuitem" disabled={busy} data-testid="export-single-html" className="export-menu__item" onClick={(event) => choose(event, 'single-html', 'offline-portable')}>
        <Code size={18} />
        <span><strong>单文件 HTML</strong><small>导出整件作品。独立网页保留自身布局，画布作品在手机上可能缩小。需要联网时会提示</small></span>
      </button>
      {onExportSettings && <button type="button" role="menuitem" disabled={busy} data-testid="export-settings" className="export-menu__item" onClick={event => {
        event.currentTarget.closest('details')?.removeAttribute('open')
        onExportSettings()
      }}><SlidersHorizontal size={18} /><span><strong>导出设置</strong><small>单独导出互动网页时保留网页自身布局。也可选页、调序和设置纸型</small></span></button>}
      <button type="button" role="menuitem" disabled={busy} data-testid="export-web-package" className="export-menu__item" onClick={(event) => choose(event, 'web-package')}>
        <Archive size={18} />
        <span><strong>网页包</strong><small>整件作品与资源分开存放，适合大型工程</small></span>
      </button>
      <button type="button" role="menuitem" disabled={busy} data-testid="export-pptx" className="export-menu__item" onClick={(event) => choose(event, 'pptx')}>
        <Presentation size={18} />
        <span><strong>PowerPoint（PPTX）</strong><small>演示页和空间镜头。部分内容会转成静态图片</small></span>
      </button>
      <button type="button" role="menuitem" disabled={busy} data-testid="export-pdf" className="export-menu__item" onClick={(event) => choose(event, 'pdf')}>
        <FileText size={18} />
        <span><strong>PDF</strong><small>静态页面，互动组件将静态化</small></span>
      </button>
      <button type="button" role="menuitem" data-testid="export-docx" className="export-menu__item" disabled={busy || !hasFlowSurface}
        title={hasFlowSurface ? undefined : '请先新增流式布局页面'}
        onClick={(event) => { if (hasFlowSurface) choose(event, 'docx') }}>
        <FileText size={18} />
        <span><strong>DOCX 讲义</strong><small>每份流式讲义导出为可编辑的 Word 文档</small></span>
      </button>
      {onIndependentCopy && <button type="button" role="menuitem" disabled={busy} data-testid="export-independent-glx" className="export-menu__item" onClick={event => {
        event.currentTarget.closest('details')?.removeAttribute('open')
        onIndependentCopy()
      }}><Files size={18} /><span><strong>另存独立 GLX</strong><small>保留当前文稿、设计、网页和内部联动，断开工程的工作空间关联。网络服务和旧选区原表不打包</small></span></button>}
      {onOfficeCopy && <button type="button" role="menuitem" disabled={busy} data-testid="export-office-glx" className="export-menu__item" onClick={event => {
        event.currentTarget.closest('details')?.removeAttribute('open')
        onOfficeCopy()
      }}><Link2 size={18} /><span><strong>另存联动 GLX</strong><small>选择要带进副本的 Excel 和 Word 引用，离开工作空间后继续联动</small></span></button>}
      {onOriginals && <button type="button" role="menuitem" disabled={busy} data-testid="export-originals" className="export-menu__item" onClick={event => {
        event.currentTarget.closest('details')?.removeAttribute('open')
        onOriginals()
      }}><FolderOutput size={18} /><span><strong>取出原件和源码</strong><small>文稿、联动 Office 文件、原图、设计稿和网页原稿</small></span></button>}
    </div>
  </details>
}
