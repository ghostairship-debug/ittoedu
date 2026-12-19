import { useState } from 'react'
import type { ExportPageOptions } from '../../shared/workbench/toolPorts'
import type { ComponentDeliveryPage } from '../export/componentPlatform/deliveryPages'
import { FitRow } from '../ui/FitRow'

export type CourseSettingsFormat = 'pdf' | 'pptx' | 'docx' | 'single-html' | 'web-package'
export interface CourseExportSettingsDialogProps {
  pages: readonly ComponentDeliveryPage[]
  flowIds?: readonly string[]
  nonPages?: readonly string[]
  programs?: readonly { id: string; name: string }[]
  onCancel(): void
  onConfirm(format: CourseSettingsFormat, options: ExportPageOptions): void
}

/** Optional output settings; quick export continues to use the existing defaults. */
export function CourseExportSettingsDialog({ pages, programs = [], flowIds = [], nonPages = [], onCancel, onConfirm }: CourseExportSettingsDialogProps) {
  const [format, setFormat] = useState<CourseSettingsFormat>(!pages.length && programs.length ? 'single-html' : 'pdf')
  const [programId, selectProgram] = useState(programs[0]?.id)
  const interactive = format === 'single-html' || format === 'web-package'
  const [choices, setChoices] = useState(() => pages.map(page => page.id))
  const [pageSize, setPageSize] = useState<NonNullable<ExportPageOptions['pageSize']>>('surface-native')
  const [orientation, setOrientation] = useState<NonNullable<ExportPageOptions['orientation']>>('auto')
  const eligible = pages.filter(page => {
    const flow = flowIds.includes(page.surfaceId)
    return format === 'docx' ? flow : format === 'pptx' ? !flow : true
  })
  const ids = new Set(eligible.map(page => page.id))
  const selected = choices.filter(id => ids.has(id))
  const omitted = [...nonPages, ...pages.filter(page => !ids.has(page.id)).map(page => page.title)]
  const move = (id: string, offset: number) => setChoices(current => {
    const index = current.indexOf(id), next = current.indexOf(selected[selected.indexOf(id) + offset])
    if (next < 0 || index < 0) return current
    const result = [...current]
    result[index] = current[next]
    result[next] = id
    return result
  })
  const ordered = [...selected, ...eligible.filter(page => !selected.includes(page.id)).map(page => page.id)]
  return <div className="modal-backdrop" role="presentation" onKeyDown={event => { if (event.key === 'Escape') onCancel() }}>
    <section className="modal course-export" role="dialog" aria-modal="true" aria-labelledby="course-export-settings-title" aria-describedby="course-export-description">
      <header className="course-export__header">
        <h2 className="modal__title" id="course-export-settings-title">导出设置</h2>
        <p className="modal__message" id="course-export-description">{interactive
          ? '仅导出所选网页，按网页自身布局显示，保留当前修改、图片和已开放的试算数据。' +
            (format === 'web-package' ? '解压 ZIP 后打开 index.html。' : '用浏览器打开 HTML 文件即可运行。')
          : format === 'docx' ? '每份流式讲义会单独生成一个 Word 文档。'
          : format === 'pptx' ? '导出演示页和空间镜头。互动程序在幻灯片中只显示静态内容。'
          : '按下方顺序输出静态页面。需要实际试算或投票时，请导出网页。'}
          {!interactive && programs.length > 0 && <> <button type="button" className="secondary-button"
            onClick={() => setFormat('single-html')}>单独导出互动网页</button></>}</p>
      </header>
      <FitRow className="course-export__options">
        <label>格式 <select autoFocus aria-label="导出格式" value={format} onChange={event => setFormat(event.target.value as CourseSettingsFormat)}>
          <option value="pdf">PDF</option><option value="pptx">PPTX</option><option value="docx">DOCX</option>
          {programs.length > 0 && <>
            <option value="single-html">互动网页（单 HTML）</option>
            <option value="web-package">互动网页（ZIP）</option>
          </>}
        </select></label>
        {interactive ? <label>程序 <select aria-label="网页程序" value={programId} onChange={event => selectProgram(event.target.value)}>
          {programs.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label> : <>
        <label>纸型 <select aria-label="导出纸型" value={pageSize} onChange={event => setPageSize(event.target.value as typeof pageSize)}>
          <option value="surface-native">作品尺寸（讲义 A4）</option><option value="A4">A4</option><option value="letter">Letter</option>
        </select></label>
        <label>方向 <select aria-label="导出方向" value={orientation} onChange={event => setOrientation(event.target.value as typeof orientation)}>
          <option value="auto">自动</option><option value="portrait">纵向</option><option value="landscape">横向</option>
        </select></label>
        </>}
      </FitRow>
      {!interactive && <>
      {!!omitted.length && <div className="course-export__omitted" role="status">
        <strong>{format.toUpperCase()} 不包含</strong>　{omitted.join('、')}
        {!!nonPages.length && <div>要保留完整互动，请从导出菜单选择「单文件 HTML」或「网页包」。</div>}
      </div>}
      <div className="course-export__summary"><strong>导出页面</strong><span>已选 {selected.length} / {eligible.length}</span></div>
      <ol aria-label="导出页面顺序" className="course-export__pages">
        {!eligible.length && <li>{format === 'docx' ? '当前工程没有流式讲义。取出内嵌 Word 可用「导出 → 取出原件和源码」。'
          : format === 'pptx' ? '当前工程没有演示页或空间镜头。' : '当前工程没有可打印的页面。'}</li>}
        {ordered.map(id => {
          const page = pages.find(value => value.id === id)!, index = selected.indexOf(id)
          return <li key={id}>
            <label><input type="checkbox" checked={index >= 0} aria-label={`导出 ${page.title}`}
              onChange={event => setChoices(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />
              <span>{page.title}</span>
            </label>
            <button type="button" aria-label={`上移 ${page.title}`} disabled={index <= 0} onClick={() => move(id, -1)}>↑</button>
            <button type="button" aria-label={`下移 ${page.title}`} disabled={index < 0 || index === selected.length - 1} onClick={() => move(id, 1)}>↓</button>
          </li>
        })}
      </ol>
      </>}
      <footer className="modal__actions">
        <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
        <button type="button" className="primary-button" disabled={interactive ? !programId : !selected.length}
          onClick={() => onConfirm(format, interactive ? { programId } : { pageIds: selected, pageSize, orientation })}>导出</button>
      </footer>
    </section>
  </div>
}
