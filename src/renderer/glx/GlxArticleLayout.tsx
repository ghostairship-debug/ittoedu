import { TextBoxLayoutPanel } from '../editing/quickbar/TextBoxLayoutPanel'
import { DismissibleError } from '../ui/DismissibleError'
import { useMemo, useState } from 'react'
import { Columns2, ImagePlus, ListTree, PanelsTopLeft } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { QuickBarPopoverButton } from '../editing/quickbar/SelectionQuickBar'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import { applyArticleMedia, articleColumns, articleKind, articleLayout, articleParagraphs, articleRef, articleStructure, articleWidth,
  type ArticleFigure, type ArticleLayout, type ArticleMedia, type ParagraphKind } from './glxArticleLayoutSource'
import './GlxArticleLayout.css'

interface Props {
  project: ProjectData
  path: string
  source: string
  from: number
  to: number
  disabled?: boolean
  onSource(next: string): void | Promise<void>
  onLocate?(from: number): void
}

const modes = [
  { key: 'media', label: '插入与调整', icon: ImagePlus },
  { key: 'width', label: '段落与分栏', icon: Columns2 },
  { key: 'contents', label: '目录', icon: ListTree },
] as const
const kinds = { img: '图片', video: '视频', audio: '音频', iframe: '网页' }
const widths = [['36rem', '窄幅'], ['48rem', '标准'], ['72rem', '宽幅'], ['none', '铺边']] as const
const insertModes = {
  inline: '段后居中', wide: '宽幅', full: '通栏', left: '左图右文', right: '右图左文', both: '中央双侧环绕',
  paragraph: '跟随段落', paper: '锚在纸面', viewport: '锚在视口', sticky: '随滚动粘滞',
}
type Apply = (update: () => string) => void

export function GlxArticleLayout(props: Props) {
  return <QuickBarPopoverButton label="图文与排版" text="排版" disabled={props.disabled} icon={<PanelsTopLeft size={14} />}>
    {close => <LayoutPanel {...props} close={close} />}
  </QuickBarPopoverButton>
}

function LayoutPanel({ source, from, to, path, project, onSource, onLocate, close }: Props & { close(): void }) {
  const [mode, setMode] = useState<typeof modes[number]['key']>('media')
  const [selected, setSelected] = useState(-1)
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [layout] = useState(() => articleLayout(source, from, to))
  const [kind, setKind] = useState<ParagraphKind>(layout.paragraphKind)
  const files = useMemo(() => [...new Set([...Object.keys(project.files), ...project.manifest.media ?? []])]
    .filter(file => file !== path && (articleKind(file) || /\.vtt$/i.test(file)))
    .map(file => ({ file, value: articleRef(path, file), kind: articleKind(file) })), [project, path])
  const stale = layout.source !== source || layout.from !== from || layout.to !== to
  async function apply(change: () => string) {
    if (stale || busy) return
    setBusy(true)
    try {
      const next = change()
      if (source !== next) await onSource(next)
      close()
    } catch (error) { setBusy(false); setIssue(error instanceof Error ? error.message : String(error)) }
  }
  return <div className="glx-article-layout text-box-layout">
    <div className="glx-article-layout-tabs">
      {modes.map(({ key, label, icon: Icon }) => <button type="button" key={key} aria-pressed={key === mode}
        onClick={() => { setIssue(''); setMode(key) }}><Icon size={14} />{label}</button>)}
    </div>
    <fieldset disabled={busy || stale}>
      {mode === 'media' && <>
        {!!layout.figures.length && <label>编辑对象<select aria-label="编辑对象" value={selected} onChange={event => {
          setIssue(''); setSelected(Number(event.target.value))
        }}>
          <option value={-1}>在当前段落插入</option>
          {layout.figures.map(({ data }, i) => <option key={i} value={i}>{i + 1} · {kinds[data.kind]} · {
            data.caption || data.alt || data.src.split('/').at(-1)?.slice(0, 60)}</option>)}
        </select></label>}
        <MediaPanel key={selected} layout={layout} files={files} current={layout.figures[selected]} apply={apply} />
      </>}
      {mode === 'width' && <>
        <div className="glx-article-layout-row">
          <label>段落类型<select value={kind} onChange={e => setKind(e.target.value as ParagraphKind)}>
            <option value="p">普通段落</option>
            {[1, 2, 3, 4, 5, 6].map(i => <option key={i} value={'h' + i}>标题 {i}</option>)}
            <option value="blockquote">引用</option>
            <option value="ul">无序列表</option><option value="ol">有序列表</option>
            <option value="table">表格（每段一行）</option>
          </select></label>
          <button type="button" onClick={() => apply(() => articleStructure(layout, kind))}>转换选段</button>
        </div>
        <TextBoxLayoutPanel writingMode={layout.writingMode} onApply={patch => apply(() => articleParagraphs(layout, patch))} />
        <strong>{layout.columns ? '当前栏组' : '选段分栏'}</strong>
        <div className="glx-article-layout-row">{([1, 2, 3] as const).map(n =>
          <button key={n} type="button" onClick={() => apply(() => articleColumns(layout, n))}>{['单栏', '双栏', '三栏'][n - 1]}</button>)}</div>
        <small>窄屏自动减少栏数，段落顺序不变。</small>
        <strong>正文阅读宽度</strong>
        <div className="glx-article-layout-row">{widths.map(([width, label]) => <button type="button" key={width}
          title={width === 'none' ? '使用全部可用宽度' : width} onClick={() => apply(() => articleWidth(layout, width))}>{label}</button>)}</div>
      </>}
      {mode === 'contents' && <>
        {!layout.headings.length && <small>段落设为标题后会出现在这里。</small>}
        {layout.headings.map(({ from, title, level }) => <button className="glx-article-layout-heading" type="button"
          key={from} disabled={!onLocate} style={{ paddingLeft: 8 + (level - 1) * 10 }}
          onClick={() => { close(); onLocate?.(from) }}><small>H{level}</small>{title}</button>)}
      </>}
    </fieldset>
    {stale ? <p role="alert">正文位置已变化，请重新选段。</p>
      : <DismissibleError message={issue} onDismiss={() => setIssue('')} />}
  </div>
}

function MediaPanel({ layout, current, files, apply }: {
  layout: ArticleLayout; current?: ArticleFigure; apply: Apply
  files: { file: string; value: string; kind?: ArticleMedia['kind'] }[]
}) {
  const choices = files.filter(item => item.kind && (!current || current.data.kind === item.kind))
  const tracks = files.filter(item => !item.kind)
  const [data, set] = useState<ArticleMedia>(() => current?.data ?? {
    src: choices[0]?.value ?? '', kind: choices[0]?.kind ?? 'img', width: 65, placement: 'inline',
    caption: '', alt: '', track: '', x: 10, y: 10, behind: false,
  })
  const patch = (values: Partial<ArticleMedia>) => set(prev => ({ ...prev, ...values }))
  const [move, setMove] = useState(false)
  const anchored = data.placement === 'paragraph' || data.placement === 'paper' || data.placement === 'viewport'
  const span = data.placement === 'wide' || data.placement === 'full'
  const follows = data.placement === 'both' || data.placement === 'paragraph'
  const elsewhere = follows && current?.anchor && (layout.from < current.anchor.content.from || layout.to > current.anchor.content.to)
  if (!choices.length && !current) return <small>先用「插入原件」加入图片、视频、音频或互动网页。</small>
  return <>
    <label>原件<select aria-label="原件" value={data.src} onChange={event => {
      const src = event.target.value
      const kind = choices.find(item => item.value === src)?.kind ?? data.kind
      patch({ src, kind, ...(kind !== data.kind && { track: '', alt: '', title: '' }) })
    }}>
      {current && !choices.some(item => item.value === current.data.src) && <option value={current.data.src}>保留当前原件</option>}
      {choices.map(({ file, value, kind }) => <option key={file} value={value}>{kinds[kind!]} · {file}</option>)}
    </select></label>
    <div className="glx-article-layout-row">
      <label>摆放<select aria-label="摆放" value={data.placement} onChange={e => {
        const placement = e.target.value as ArticleMedia['placement']
        patch({ placement, ...(placement === 'both' && data.width > 50 ? { width: 35 } : {}) })
      }}>
        {Object.entries(insertModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {span ? <small>仅调整此处媒体，正文宽度不变。</small> :
        <label>宽度 {data.width}%<input aria-label="媒体宽度" type="range" min={10} max={100} value={data.width}
          onChange={e => patch({ width: Number(e.target.value), x: Math.min(data.x, 100 - Number(e.target.value)) })} /></label>}
    </div>
    {data.placement === 'both' && <small>选段中的文字从两侧绕过，空间不足时媒体单独占一行。</small>}
    {elsewhere && <label className="glx-article-reattach">
      <input type="checkbox" checked={move} onChange={e => setMove(e.target.checked)} />改为跟随当前选段
    </label>}
    {anchored && <>
      <button type="button" className="glx-article-layout-point" aria-label="选择落点" title="点击或拖动调整位置"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); position(e) }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) position(e) }}>
        <span style={{ width: data.width + '%', left: data.x + '%', top: data.y + '%' }} />
      </button>
      <div className="glx-article-layout-row"><small>左 {data.x}%　上 {data.y}%</small>
        <select aria-label="图文层次" value={data.behind ? 'back' : 'front'} onChange={e => patch({ behind: e.target.value === 'back' })}>
          <option value="front">在正文前</option><option value="back">在正文后</option>
        </select></div>
    </>}
    {data.captionParts ? data.captionParts.map((value, i, parts) =>
      <label key={i}>题注第 {i + 1} 段<input value={value}
        onChange={e => patch({ captionParts: parts.map((part, j) => i === j ? e.target.value : part) })} /></label>)
      : <label>题注<input value={data.caption} placeholder="显示在媒体下方" onChange={e => patch({ caption: e.target.value })} /></label>}
    <label>{data.kind === 'iframe' ? '媒体标题' : '替代文字'}<input value={data.alt} placeholder="描述内容或用途"
      onChange={e => patch({ alt: e.target.value })} /></label>
    {(data.kind === 'video' || data.kind === 'audio') && <label>媒体标题<input value={data.title ?? ''}
      onChange={e => patch({ title: e.target.value })} /></label>}
    {(data.kind === 'video' || data.kind === 'audio') && <label>字幕<select aria-label="字幕" value={data.track}
      disabled={(current?.tracks.length ?? 0) > 1} onChange={e => patch({ track: e.target.value })}>
      <option value="">{tracks.length ? '无字幕' : '可加入 .vtt 字幕原件'}</option>
      {current?.data.track && !tracks.some(t => t.value === current.data.track) && <option value={current.data.track}>保留现有字幕</option>}
      {tracks.map(({ file, value }) => <option key={file} value={value}>{file}</option>)}
    </select></label>}
    <button type="button" className="primary-button" onClick={() => apply(() => applyArticleMedia(layout, data, current, !!elsewhere && move))}>
      {current ? '应用调整' : '插入' + kinds[data.kind]}</button>
  </>

  function position(e: React.PointerEvent<HTMLButtonElement>) {
    const p = surfaceLocalPoint(e.currentTarget, e)
    patch({ x: Math.max(0, Math.min(100 - data.width, Math.round(p.x * 100 - data.width / 2))),
      y: Math.max(0, Math.min(85, Math.round(p.y * 100 - 7.5))) })
  }
}
