import { DismissibleError } from '../ui/DismissibleError'
import { useMemo, useState } from 'react'
import { Columns2, ImagePlus, ListTree, PanelsTopLeft } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { QuickBarPopoverButton } from '../editing/quickbar/SelectionQuickBar'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import { applyArticleMedia, articleColumns, articleKind, articleLayout, articleParagraphs, articleRef, articleWidth,
  type ArticleFigure, type ArticleLayout, type ArticleMedia } from './glxArticleLayoutSource'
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
  return <div className="glx-article-layout">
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
        <GlxTextBoxPanel writingMode={layout.writingMode} onApply={patch => apply(() => articleParagraphs(layout, patch))} />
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

export function GlxTextBoxPanel({ writingMode, single, onApply }: {
  writingMode?: string; single?: boolean; onApply(patch: Record<string, string>): void
}) {
  const [align, setAlign] = useState(''), [line, setLine] = useState('')
  const [background, setBackground] = useState(''), [overflow, setOverflow] = useState('')
  const [mode, setMode] = useState(''), [emphasis, setEmphasis] = useState(''), [vertical, setVertical] = useState('')
  const direction = mode || writingMode
  const upright = direction?.startsWith('vertical')
  // Keep the controls physical. In a vertical writing mode text-align acts on
  // the top/bottom axis and align-content distributes whole columns.
  const across = align === 'center' ? 'center' : (align === 'left') === (direction === 'vertical-lr') ? 'start' : 'end'
  const patch: Record<string, string> = {
    ...(mode && { 'writing-mode': mode }),
    ...(line && { 'line-height': line }),
    ...(background && { 'background-color': background }),
    ...(emphasis && { 'text-emphasis-style': emphasis, 'text-emphasis-position': 'under right' }),
    ...(align && (upright ? { 'align-content': across } : { 'text-align': align })),
    ...(vertical && (upright ? { 'text-align': vertical } : { 'align-content': vertical })),
    ...(overflow === 'grow' ? { height: 'auto', 'max-height': 'none', overflow: 'visible', 'overflow-wrap': 'anywhere' }
      : overflow === 'widen' ? { width: 'max-content', 'max-width': 'none', overflow: 'visible', 'overflow-wrap': 'anywhere' }
      : overflow === 'fill' ? { width: '100%', height: '100%', 'box-sizing': 'border-box' }
      : overflow && { overflow }),
  }
  return <>
    <div className="glx-article-layout-row">
      <label>文字方向<select aria-label="文字方向" value={mode} onChange={e => {
        setMode(e.target.value)
        if (align === 'justify' && (e.target.value || writingMode)?.startsWith('vertical')) setAlign('')
      }}>
        <option value="">保持原值</option><option value="horizontal-tb">横排</option>
        <option value="vertical-rl">竖排，向左换列</option><option value="vertical-lr">竖排，向右换列</option>
      </select></label>
      <label>着重号<select aria-label="着重号" value={emphasis} onChange={e => setEmphasis(e.target.value)}>
        <option value="">保持原值</option><option value="filled circle">实心圆点</option>
        <option value="open circle">空心圆点</option><option value="none">无</option>
      </select></label>
    </div>
    <div className="glx-article-layout-row">
      <label>水平对齐<select aria-label="段落对齐" value={align} onChange={e => setAlign(e.target.value)}>
        <option value="">保持原值</option><option value="left">左对齐</option><option value="center">居中</option>
        <option value="right">右对齐</option>{!upright && <option value="justify">两端对齐</option>}
      </select></label>
      <label>垂直对齐<select aria-label="垂直对齐" value={vertical} onChange={e => setVertical(e.target.value)}>
        <option value="">保持原值</option><option value="start">顶部</option><option value="center">居中</option>
        <option value="end">底部</option>
      </select></label>
    </div>
    <div className="glx-article-layout-row">
      <label>行距<select aria-label="段落行距" value={line} onChange={e => setLine(e.target.value)}>
        <option value="">保持原值</option>{[1, 1.25, 1.5, 1.75, 2].map(v => <option key={v} value={v}>{v} 倍</option>)}
      </select></label>
      <label>底色<select aria-label="段落底色" value={background} onChange={e => setBackground(e.target.value)}>
        <option value="">保持原值</option><option value="transparent">无底色</option>
        <option value="#fff4c2">浅黄</option><option value="#dff6e8">浅绿</option><option value="#e2efff">浅蓝</option>
      </select></label>
    </div>
    <label>文字框大小与溢出<select aria-label="段落溢出" value={overflow} onChange={e => setOverflow(e.target.value)}>
      <option value="">保持原值</option><option value="grow">随内容增高</option><option value="widen">随内容增宽</option>
      <option value="fill">填满父容器</option><option value="auto">保留框高并滚动</option><option value="hidden">保留框高并裁切</option>
    </select></label>
    <button type="button" className="secondary-button" disabled={!Object.keys(patch).length}
      onClick={() => onApply(patch)}>{single ? '应用到文字框' : '应用到选中段落'}</button>
  </>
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
      patch({ src, kind, ...(kind !== data.kind && { track: '', alt: '' }) })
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
    {data.placement === 'both' && <small>选段中的文字从两侧绕过，空间不足时图片单独占一行。</small>}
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
    <label>题注<input value={data.caption} disabled={current?.richCaption}
      placeholder={current?.richCaption ? '富文本题注请在原文修改' : '显示在媒体下方'} onChange={e => patch({ caption: e.target.value })} /></label>
    <label>{data.kind === 'img' ? '替代文字' : '媒体标题'}<input value={data.alt} placeholder="描述内容或用途"
      onChange={e => patch({ alt: e.target.value })} /></label>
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
