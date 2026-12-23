import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { LocateFixed, Play, Route, X } from 'lucide-react'
import { entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { checkGlxPaths, pathEvidence, type GlxTrailStep } from './glxPathCheck'
import './GlxReachability.css'

export type { GlxTrailStep } from './glxPathCheck'
interface Props {
  project: ProjectData
  pageId?: string
  delivery?: boolean
  trail?: readonly GlxTrailStep[]
  onLocate?(pageId: string, edgeId?: string, blockId?: string): void
  onTry?(pageId: string): void
}

const sections = { issues: '检查断点', review: '待试走', records: '本次记录', notes: '终点与回路' }
type Section = keyof typeof sections
const keys = Object.keys(sections) as Section[]

export function GlxReachability({ project, pageId, delivery, trail, onLocate, onTry }: Props) {
  const [open, setOpen] = useState(false)
  const [root, setRoot] = useState('')
  const [end, setEnd] = useState('')
  const [tab, setTab] = useState<Section>()
  const anchor = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const entry = entryPage(project).id
  const pages = project.deck.pages
  const selectedStart = root || (!delivery && trail?.[0]?.from)
  const start = pages.find(p => p.id === selectedStart)?.id ?? entry
  const scan = !!(open || delivery)
  const evidence = useMemo(() => scan ? pathEvidence(project) : undefined, [project, scan])
  const operation = evidence?.edges.find(e => 'edge:' + e.id === end)
  const goal = pages.find(p => 'page:' + p.id === end)?.id ?? ''
  const report = useMemo(() => evidence && checkGlxPaths(project, evidence, start, goal, trail, operation?.id),
    [project, evidence, start, goal, trail, operation])
  const current = tab ?? (report?.keyboardOnly.size ? 'issues' : operation && keys.find(key => report?.[key].some(line => line.edgeId === operation.id)))
    ?? keys.find(key => report?.[key].length) ?? 'review'
  const lines = report?.[current].slice()
  if (operation && current !== 'records') lines?.sort((a, b) => Number(b.edgeId === operation.id) - Number(a.edgeId === operation.id))

  useEffect(() => {
    if (open) close.current?.focus()
  }, [open])

  const dismiss = () => { setOpen(false); anchor.current?.focus({ preventScroll: true }) }
  function keyboard(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      dismiss()
    }
    if (event.key !== 'Tab') return
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,select:enabled')
    const first = controls[0], last = controls[controls.length - 1]
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next?.focus()
    }
  }

  const options = (prefix = '') => pages.map((p, i) => <option key={p.id} value={prefix + p.id}>
    {i + 1} · {p.title}{entry === p.id ? '（入口）' : ''}{pageId === p.id ? '（当前页）' : ''}
  </option>)
  const launch = <button ref={anchor} className="glx-route-launch" type="button" aria-haspopup="dialog"
    onClick={() => { setTab(undefined); setOpen(true) }}>
    <Route size={15} aria-hidden />检查路径
  </button>
  return <>
    {delivery && report ? <div className="glx-route-brief">
      {launch}
      <span>{report.keyboardOnly.size ? '作品尚未达标 · ' : ''}{report.issues.length ? report.issues.length + ' 处需核对 · ' : ''}{report.review.length
        ? report.review.length + ' 项待试走' : '请在导出网页中验证触摸与离线运行'}</span>
    </div> : launch}
    {open && report && createPortal(<div className="modal-backdrop glx-route-back"
      onChange={e => e.stopPropagation()} onMouseDown={e => {
        e.stopPropagation()
        if (e.target === e.currentTarget) dismiss()
      }}>
      <section role="dialog" aria-modal="true" aria-label="无键盘路径检查" className="glx-route"
        onKeyDown={keyboard} onClick={event => event.stopPropagation()}>
        <header><Route size={18} /><strong>无键盘路径检查</strong>
          <button type="button" ref={close} onClick={dismiss} aria-label="关闭路径检查"><X size={17} /></button>
        </header>
        <div className="glx-route-scope">
          <label>起点<select value={start} onChange={event => { setRoot(event.target.value); setTab(undefined) }}>{options()}</select></label>
          <label>检查目标<select value={goal || operation ? end : ''} onChange={event => { setEnd(event.target.value); setTab(undefined) }}>
            <option value="">自由探索</option>
            <optgroup label="指定终点">{options('page:')}</optgroup>
            {!!evidence?.edges.length && <optgroup label="必经操作">{evidence.edges.map(edge =>
              <option value={'edge:' + edge.id} key={edge.id}>{report.page(edge.from)} / {edge.source} · {edge.triggerLabel}
                {edge.effect && ' · ' + edge.effect}{edge.back ? ' → 返回' : edge.to && ' → ' + report.page(edge.to)}
                {edge.cameraId && ' / ' + (project.canvas.cameras.find(c => c.id === edge.cameraId)?.name ?? edge.cameraId)}</option>)}</optgroup>}
          </select></label>
          {onTry && <button type="button" className="glx-route-run" onClick={() => { dismiss(); onTry(start) }}>
            <Play size={14} />从起点试走
          </button>}
        </div>
        <p>{report.keyboardOnly.size ? <strong>作品尚未达标，有必经操作只能用键盘完成。</strong>
          : operation ? !report.possible.has(operation.from) ? '未找到到达此操作的无键盘入口。'
          : report.successful.has(operation.id) ? '记录中有该操作的指针输入，仍需核对完整路径。' : '请重点核对选定的必经操作。'
          : goal && report.possible.has(goal) ? '结构上找到候选路线。' : ''}
          逐项核对真实操作。只看连线、使用作者工具或直接调用程序，均不能证明读者可用。</p>
        <nav aria-label="检查类别">{keys.map(key => <button type="button" key={key}
          aria-pressed={key === current} onClick={() => setTab(key)}>{sections[key]} · {report[key].length}</button>)}</nav>
        <div className="glx-route-results" key={current + start + end}>
          {lines?.map(({ title, detail, pageId: pid, edgeId, blockId }, i) =>
            <article key={i} className={current} data-required={operation && edgeId === operation.id}>
              <div><strong>{title}</strong><small>{detail}</small></div>
              {onLocate && pages.some(p => p.id === pid) && <button type="button"
                title={'定位 ' + title} onClick={() => { dismiss(); onLocate(pid, edgeId, blockId) }}>
                <LocateFixed size={14} />{edgeId ? '定位连线' : blockId ? '定位对象' : '定位页面'}
              </button>}
            </article>)}
          {!report[current].length && <p>{current === 'issues' ? '未发现明确断点。仍需按实际条件验证互动。'
            : current === 'records' ? '还没有本次试走记录。请从选定起点操作作品。'
            : current === 'review' ? '没有更多已识别的待试操作。自由脚本与页内变化仍需实测。'
            : '未发现独立终点或回路。'}</p>}
        </div>
        <footer>记录仅反映本次试运行。请在交付网页上另验触摸、遮挡、弹层关闭和失败后重试。</footer>
      </section>
    </div>, document.body)}
  </>
}
