import { useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { GlxPrintRequest } from '../../shared/workbench/glxDelivery'
import { PdfPagePreview } from '../documentFiles/media/PdfPagePreview'

export type PrintOptions = Pick<GlxPrintRequest, 'paper' | 'landscape' | 'fit' | 'cameraId'>
export type PrintPreview = { pdf: Uint8Array; pageCount: number; warnings?: string[] }

export function GlxDeliveryPrint({ project, options, change, format = 'pdf' }: {
  format?: 'pdf' | 'pptx' | 'docx'
  project?: ProjectData
  options: PrintOptions
  change(options: PrintOptions): void
}) {
  const cameras = project?.canvas.cameras ?? []
  return <>
    <div className="glx-delivery__fields glx-delivery__paper">
      <label>纸型<select value={options.paper} onChange={event => change({ ...options, paper: event.target.value as PrintOptions['paper'] })}>
        {['A4', 'A3', 'Letter'].map(size => <option key={size}>{size}</option>)}
      </select></label>
      <label>方向<select value={options.landscape ? 'landscape' : 'portrait'}
        onChange={event => change({ ...options, landscape: event.target.value === 'landscape' })}>
        <option value="landscape">横向</option>
        <option value="portrait">纵向</option>
      </select></label>
      {format !== 'docx' && <label>适配方式<select value={options.fit} onChange={event => change({ ...options, fit: event.target.value as PrintOptions['fit'] })}>
        <option value="contain">完整显示</option>
        <option value="cover">铺满纸张</option>
        <option value="actual">实际大小</option>
      </select></label>}
    </div>
    {format !== 'docx' && (!!cameras.length || options.cameraId) && <label className="glx-delivery__source">{format === 'pdf' ? '打印取景' : '幻灯片取景'}
      <select value={options.cameraId ?? ''} onChange={event => change({ ...options, cameraId: event.target.value || undefined })}>
        <option value="">按页打印 · 每页一张</option>
        {options.cameraId && !cameras.some(c => c.id === options.cameraId) &&
          <option value={options.cameraId} disabled>镜头不在当前范围，请重新选择</option>}
        {cameras.map(c => <option value={c.id} key={c.id}>
          仅此镜头 · {project?.deck.pages.find(p => p.id === c.pageId)?.title} / {c.name}
        </option>)}
      </select>
    </label>}
    {format === 'docx' ? <p>按页面顺序提取可见的正文、标题、表格和普通图片，包含滚动区域的下文。Word 会按纸型重新分页，画布布局、背景和交互不随讲义导出。</p>
      : <p>按{options.cameraId ? '所选镜头' : '交付顺序每页一张'}生成{format === 'pptx' ?
        '可编辑演示文稿。文字和图片尽量单独放置，复杂效果保留在底图。完整可见的本地 MP3、M4A、WAV 和 MP4 可嵌入，剪辑、静音或旋转的媒体只保留画面。' :
        '静态文稿。视频只保留静态画面。'}
        动画、跳转和试算无法操作。
        {options.fit !== 'contain' && <strong> 超出纸面的部分会被裁切{format === 'pdf' ? '，请核对分页预览' : ''}。</strong>}</p>}
  </>
}

export function GlxPrintPreview({ preview, onBack }: { preview: PrintPreview; onBack(): void }) {
  const [index, setIndex] = useState(0)
  return <section className="glx-delivery__preview" aria-label="打印分页预览">
    <div className="glx-delivery__range-tools">
      <button type="button" autoFocus onClick={onBack}>返回设置</button>
      <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>上一页</button>
      <span aria-live="polite">{index + 1} / {preview.pageCount}</span>
      <button type="button" disabled={index + 1 >= preview.pageCount} onClick={() => setIndex(index + 1)}>下一页</button>
    </div>
    {preview.warnings?.map((warning, i) => <p key={i}>{warning}</p>)}
    <div className="glx-delivery__sheet"><PdfPagePreview bytes={preview.pdf} page={index} /></div>
  </section>
}
