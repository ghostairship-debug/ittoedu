import { useEffect, useState, type ReactNode } from 'react'
import { FileText, Layers3, Presentation } from 'lucide-react'
import type { OfficeView, OfficeViewRange } from '../../../shared/contracts/component-platform/project'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeContentInspection } from '../../../shared/workbench/officeFiles'
import type { WorkspaceSourcePanel } from '../../composition/embeddedWorkbookLinks'
import { EmbeddedOfficeSource } from './EmbeddedWorkbookPropertiesSource'
import { EmbeddedOfficeFields, type EmbeddedOfficeFieldsContext } from './EmbeddedOfficeFields'
import { EmbeddedDesignFields, type EmbeddedDesignFieldsContext } from './EmbeddedDesignFields'
import { EmbeddedDesignJumps, type EmbeddedDesignJumpsContext } from './EmbeddedDesignJumps'

export interface EmbeddedSourceContext {
  name: string
  source?: WorkspaceSourcePanel
  readOnly: boolean
  count: number
  extract(): Promise<boolean>
}
export interface EmbeddedOfficeContext extends EmbeddedSourceContext {
  view: OfficeView
  fields?: EmbeddedOfficeFieldsContext
  inspect(): Promise<OfficeDocumentSnapshot>
  display(range: OfficeViewRange): Promise<void>
}
export interface EmbeddedDesignContext extends EmbeddedSourceContext {
  fields?: EmbeddedDesignFieldsContext
  jumps: EmbeddedDesignJumpsContext
}

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
type Slides = Extract<OfficeContentInspection, { format: 'pptx' }>['slides']
export const PPT_SLIDE_HINT = '画布和网页只展示所选页。有“播放步骤”按钮时可逐步演示，其他页面显示静态画面。双击画布中的幻灯片可编辑完整原件，在原件放映中使用音视频和跨页跳转。'

export function SlideChoice({ slides, part, choose }: { slides: Slides; part: string; choose(part: string): void }) {
  return <label className="form-field">展示幻灯片
    <select className="form-input" value={part} onChange={event => choose(event.target.value)}>
      {!slides.some(slide => slide.part === part) && <option value={part} disabled>请重新选择幻灯片</option>}
      {slides.map((slide, index) => {
        const title = slide.shapes.find(shape => shape.text.trim())?.text.trim().split('\n')[0]
        return <option key={slide.part} value={slide.part}>第 {index + 1} 页{title && ' · ' + title.slice(0, 36)}</option>
      })}
    </select>
  </label>
}

function DisplayRange({ context, inspection }: { context: EmbeddedOfficeContext; inspection: OfficeContentInspection }) {
  const { view } = context
  const word = view.format === 'docx' ? view : undefined
  const count = inspection.format === 'docx' ? inspection.paragraphs.length : 0
  const [partial, setPartial] = useState(!!(word?.start || word?.end))
  const [start, setStart] = useState(String(word?.start ?? 1))
  const [end, setEnd] = useState(String(word?.end ?? count))
  const [part, setPart] = useState(view.format === 'pptx' ? view.slidePart : '')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const a = Number(start), b = Number(end)
  const valid = inspection.format === 'pptx' ? inspection.slides.some(slide => slide.part === part)
    : !partial || (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && a <= b && b <= count)
  const same = view.format === 'pptx' ? part === view.slidePart
    : (partial ? a : undefined) === view.start && (partial ? b : undefined) === view.end

  async function apply() {
    setBusy(true)
    setIssue('')
    try {
      await context.display(view.format === 'pptx' ? { format: 'pptx', slidePart: part }
        : partial ? { format: 'docx', start: a, end: b } : { format: 'docx' })
    } catch (reason) { setIssue(message(reason)) }
    finally { setBusy(false) }
  }
  const boundary = (label: string, value: string, change: (value: string) => void) => <label className="form-field">{label}
    <input type="number" className="form-input" value={value} min={1} max={count} step={1}
      onChange={event => change(event.target.value)} />
  </label>
  return <>
    {inspection.format === 'pptx' && <SlideChoice slides={inspection.slides} part={part} choose={setPart} />}
    {inspection.format === 'docx' && <>
      <label className="form-field">显示范围
        <select className="form-input" value={partial ? 'part' : 'all'} onChange={event => setPartial(event.target.value === 'part')}>
          <option value="all">全文</option>
          <option value="part" disabled={!count}>指定段落（共 {count} 段）</option>
        </select>
      </label>
      {partial && <>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {boundary('起始段落', start, setStart)}{boundary('结束段落', end, setEnd)}
        </div>
        <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
          {valid ? [...new Set([a, b])].map(n => <span key={n} style={{ display: 'block' }}>
            第 {n} 段 · {inspection.paragraphs[n - 1]?.text.trim().slice(0, 30) || '无文字'}
          </span>) : '请输入从 1 到 ' + count + ' 的段落范围，结束段落不能早于起始段落。'}
        </p>
      </>}
    </>}
    <button type="button" className="secondary-button" disabled={busy || !valid || same} onClick={() => void apply()}>
      {busy ? '正在更新…' : '更新当前视图'}
    </button>
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </>
}

function SourceSection({ context, title, icon, action, children }: {
  context: EmbeddedSourceContext; title: string; icon: ReactNode; action: string; children: ReactNode
}) {
  const [issue, setIssue] = useState('')
  const [extracting, setExtracting] = useState(false)
  return <section className="property-section" aria-label={title}>
    <h3 className="property-title">{icon}{title}</h3>
    <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
      {context.name}{context.count > 1 && ' · ' + context.count + ' 个视图共享原件'}
    </p>
    <button type="button" className="secondary-button" disabled={extracting} onClick={async () => {
      setExtracting(true)
      setIssue('')
      try { await context.extract() }
      catch (reason) { setIssue(message(reason)) }
      finally { setExtracting(false) }
    }}>{action}</button>
    {context.readOnly ? <p className="property-hint">请在母版中解锁此元素后编辑。</p> : children}
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </section>
}

export function EmbeddedDesignProperties({ context }: { context: EmbeddedDesignContext }) {
  return <SourceSection context={context} title="内嵌分层设计" icon={<Layers3 size={14} />} action="取出设计 JSON">
    <p className="property-hint">双击画板可编辑图层。播放时展示画板外观，取出的设计文件保留图层和图片。</p>
    <EmbeddedDesignJumps context={context.jumps} />
    {context.fields && <EmbeddedDesignFields context={context.fields} />}
    {context.source && <EmbeddedOfficeSource key={context.source.key} source={context.source} name={context.name} />}
  </SourceSection>
}

export function EmbeddedOfficeProperties({ context }: { context: EmbeddedOfficeContext }) {
  const { view, inspect } = context
  const word = view.format === 'docx'
  const [inspection, setInspection] = useState<OfficeContentInspection>()
  const [issue, setIssue] = useState('')
  useEffect(() => {
    if (context.readOnly) return
    let live = true
    setInspection(undefined)
    setIssue('')
    void inspect().then(result => { if (live) setInspection(result.inspection) })
      .catch(reason => { if (live) setIssue(message(reason)) })
    return () => { live = false }
  }, [inspect, context.readOnly])
  return <SourceSection context={context} title={word ? '内嵌 Word 文档' : '内嵌 PPT 幻灯片'}
    icon={word ? <FileText size={14} /> : <Presentation size={14} />} action={word ? '取出 DOCX 文件' : '取出 PPTX 文件'}>
    <p className="property-hint">
      {word ? '双击可编辑全文。网页仅显示所选范围。' : PPT_SLIDE_HINT}
    </p>
    {context.source && <EmbeddedOfficeSource key={context.source.key} source={context.source} name={context.name} />}
    {context.fields && <EmbeddedOfficeFields key={view.assetId} context={context.fields} />}
    {inspection ? <DisplayRange key={JSON.stringify(view)} inspection={inspection} context={context} />
      : !issue && <p className="property-hint">正在读取原件…</p>}
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </SourceSection>
}
