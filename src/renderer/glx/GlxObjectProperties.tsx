import { useRef, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { blockOnPage, blocksForPage, canAnchorPlacement, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { bounds, changes, rotate, scaled } from './glxSurfaceGeometry'
import { NumberInput, RectFields } from './GlxInspectorFields'
import { decimal, readNumber, readRect, type InspectorForms } from './useGlxInspectorDrafts'

type Block = ProjectData['canvas']['blocks'][number]
type Operations = ProjectEditInput['operations']
type Props = {
  forms: InspectorForms
  pageId: string
  project: ProjectData
  chosen: Block[]
  selectedPages: string[]
  readOnly?: boolean
  onDemonstrate?(id: string): void
}
function common<T>(items: T[]): T | undefined {
  return items.every(item => item === items[0]) ? items[0] : undefined
}

function WebViewControl({ block, commit }: { block: Block; commit: InspectorForms['commit'] }) {
  const current = block.webView ?? { zoom: 1, x: .5, y: .5 }
  const [drag, setDrag] = useState<typeof current>()
  const grab = useRef({ x: 0, y: 0 })
  const view = drag ?? current
  function save(value: typeof view) {
    setDrag(undefined)
    if (value.x === current.x && value.y === current.y && value.zoom === current.zoom) return
    void commit([{ op: 'block.update', blockId: block.id, patch: { webView: value.zoom === 1 ? null : value } }])
  }
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  const fraction = 1 / view.zoom
  function at(event: React.PointerEvent<HTMLDivElement>, start = false) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height
    if (start) grab.current = event.currentTarget === event.target
      ? { x: fraction / 2, y: fraction / 2 }
      : { x: x - view.x * (1 - fraction), y: y - view.y * (1 - fraction) }
    return { zoom: view.zoom, x: clamp((x - grab.current.x) / (1 - fraction)), y: clamp((y - grab.current.y) / (1 - fraction)) }
  }
  return <>
    <label className="glx-setting">局部取景
      <select aria-label="网页局部取景" value={view.zoom} onChange={e => save({ ...current, zoom: Number(e.target.value) })}>
        <option value="1">显示完整网页</option>
        {[1.25, 1.5, 2, 3, 4, 6, 8].map(n => <option value={n} key={n}>{n} 倍</option>)}
      </select>
    </label>
    {view.zoom > 1 && <>
      <div role="group" aria-label="取景位置" tabIndex={0} style={{ position:'relative', cursor:'move', touchAction:'none',
        background:'var(--surface-muted)', aspectRatio: Math.max(1.5, Math.min(4, block.frame.w / block.frame.h)) }}
        onPointerDown={event => {
          if (event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag(at(event, true))
        }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) setDrag(at(event)) }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) save(at(event)) }}
        onPointerCancel={() => setDrag(undefined)}
        onLostPointerCapture={() => setDrag(undefined)}
        onKeyDown={event => {
          const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
          const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
          if (!dx && !dy) return
          event.preventDefault()
          event.stopPropagation()
          save({ zoom: view.zoom, x: clamp(view.x + .05 * dx), y: clamp(view.y + .05 * dy) })
        }}>
        <div style={{ position:'absolute', border:'2px solid var(--glx-focus, currentColor)', boxSizing:'border-box',
          width:fraction * 100 + '%', height:fraction * 100 + '%',
          left:view.x * (1 - fraction) * 100 + '%', top:view.y * (1 - fraction) * 100 + '%' }} />
      </div>
      <small>拖动取景框或按方向键平移。只改变这一处的视野。</small>
    </>}
  </>
}

function SelectionEdges({ rect, draft }: { rect: ReturnType<typeof bounds>; draft?: FormData }) {
  const value = (key: keyof typeof rect) => {
    const text = String(draft?.get(key) ?? rect[key]).trim()
    return decimal.test(text) ? Number(text) : NaN
  }
  const x = value('x'), y = value('y')
  return <div className="glx-inspector__edges" role="group" aria-label="选区边界">
    {[x, y, x + value('w'), y + value('h')].map((n, i) =>
      <small key={i}>{'左上右下'[i]} {Number.isFinite(n) ? Number(n.toFixed(6)) : '—'}</small>)}
  </div>
}

export function GlxObjectProperties({ forms, pageId, project, chosen, selectedPages, readOnly, onDemonstrate }: Props) {
  const [reset, clear] = useState(0)
  const { drafts, bindForm, put, commit } = forms
  const items = chosen.filter(b => !b.locked && !b.hidden)
  const single = chosen.length === 1 ? chosen[0] : undefined
  const zoom = common(items.map(b => b.zoomBand ? b.zoomBand.side + ':' + b.zoomBand.at : 'all'))
  const hasMany = chosen.length > 1
  const rect = hasMany && items.length ? bounds(items) : undefined
  const selection = chosen.map(b => b.id).sort()
  const groupKey = JSON.stringify([pageId, selection])
  const style = 'appearance:' + groupKey
  const styleData = drafts.get(style)?.data
  const opacity = common(items.map(b => b.opacity ?? 1))
  const initial = common(items.map(b => !!b.initiallyHidden))
  const fit = common(items.map(b => b.fit ?? 'reflow'))
  const anchor = common(items.map(b => b.anchorId ?? ''))
  const frames = blocksForPage(project, pageId).reverse()
  const anchors = frames.filter(b => items.every(item => canAnchorPlacement(project, item, b)))

  function edit() {
    return bindForm(style, form => put({
      key: style, label: '选区属性', pageId, blockId: items[0].id, selection, data: new FormData(form),
      prepare(data, latest) {
        const current = items.map(b => {
          const now = latest.canvas.blocks.find(c => c.id === b.id && c.path === b.path && blockOnPage(c, pageId))
          if (!now || now.locked || now.hidden) throw new Error('可编辑对象已变化，请核对选区')
          if (hasMany && JSON.stringify(now.frame) !== JSON.stringify(b.frame))
            throw new Error('原选区位置或尺寸已变更，请核对')
          if (now.opacity !== b.opacity || now.rotation !== b.rotation)
            throw new Error('原外观已变更，请核对')
          return now
        })
        return applyAppearance(data, current)
      },
    }))
  }

  function applyAppearance(data: FormData, current: Block[]): Operations {
    const amount = opacity === undefined && data.get('opacity') === '' ? undefined : readNumber(data, 'opacity') / 100
    const angle = readNumber(data, 'rotation')
    if (amount !== undefined && (amount < 0 || amount > 1)) throw new Error('不透明度在 0 到 100 之间')
    const delta = single ? angle - (single.rotation ?? 0) : angle
    // Apply translation/size before rotation so the two fields share one pivot and one history entry.
    const positioned = hasMany ? scaled(current, readRect(data), bounds(current)) : current
    const result = changes(current, delta ? rotate(positioned, delta) : positioned)
    if (amount !== undefined) for (const b of current) if (amount !== (b.opacity ?? 1))
      result.push({ op: 'block.update', blockId: b.id, patch: { opacity: amount } })
    return result
  }

  function actions(key: string, title: string, allowReset = true) {
    return <div className="glx-inspector__row">
      <small>{title}</small>
      {allowReset && drafts.has(key) && <button type="button" onClick={() => { forms.discard(key); clear(n => n + 1) }}>放弃输入</button>}
      <button type="submit" aria-label={'应用' + title} title={'应用' + title}><Check size={14} /></button>
    </div>
  }
  function restore(b: Block, axis: 'x' | 'y' | 'w' | 'h') {
    const value = b.adjusted?.[axis]
    if (value === undefined) return
    const { x, y, w, h } = b.frame
    void commit(axis === 'x' || axis === 'y' ? [{ op: 'block.move', blockId: b.id, x, y, [axis]: value }]
      : [{ op: 'block.resize', blockId: b.id, w, h, [axis]: value }])
  }

  const stamp = JSON.stringify([selection, reset, drafts.get(style)?.input?.restored, items.map(b => [b.frame, b.rotation, b.opacity])])
  return <>
    {hasMany && <p>选中 {chosen.length} 项　可改 {items.length} 项　跳过 {chosen.length - items.length} 项</p>}
    {!items.length ? <p>在图层中解锁或显示对象后可修改属性。</p> : <div className="glx-object-controls" inert={readOnly}>
      {single?.adjusted && <details className="glx-position-history">
        <summary>手动调整 · 恢复单项</summary>
        {([['x', 'X'], ['y', 'Y'], ['w', '宽'], ['h', '高']] as const).map(([axis, title]) => {
          const original = single.adjusted?.[axis]
          return original === undefined ? null : <button key={axis} type="button" aria-label={'恢复' + title}
            onClick={() => restore(single, axis)}><RotateCcw size={12} />{title}　{Number(single.frame[axis].toFixed(2))} → {Number(original.toFixed(2))}</button>
        })}
      </details>}
      {single?.adjusted && onDemonstrate && <button type="button" className="glx-demonstrate" onClick={() => onDemonstrate(single.id)}>
        用这次调整作示范</button>}
      <form key={style + stamp} {...edit()}>
        {rect && <>
          {actions(style, '选区位置与尺寸')}
          <RectFields label="选区" rect={rect} draft={styleData} />
          <SelectionEdges rect={rect} draft={styleData} />
        </>}
        {actions(style, '旋转与不透明度', !hasMany)}
        <div className="glx-inspector__actions">
          <label>{hasMany ? '整体旋转 Δ°' : '旋转 °'}<NumberInput name="rotation" aria-label={hasMany ? '整体旋转' : '旋转角度'}
            defaultValue={String(styleData?.get('rotation') ?? single?.rotation ?? 0)} /></label>
          <label>不透明度 %<NumberInput name="opacity" aria-label="不透明度" min={0} max={100}
            placeholder={opacity === undefined ? '混合' : ''}
            defaultValue={String(styleData?.get('opacity') ?? (opacity === undefined ? '' : Number((opacity * 100).toFixed(6))))} /></label>
        </div>
      </form>
      <label className="glx-setting">读者初始<select aria-label="读者初始显示" value={initial === undefined ? '' : initial ? 'hide' : 'show'}
        onChange={event => {
          const initiallyHidden = event.currentTarget.value === 'hide'
          void commit(items.map(b => ({ op: 'block.update', blockId: b.id, patch: { initiallyHidden } })))
        }}>
        {initial === undefined && <option value="" disabled>混合</option>}<option value="show">显示</option><option value="hide">隐藏</option>
      </select></label>
      <label className="glx-setting">镜头层级
        <select aria-label="按缩放显示" value={zoom ?? ''} onChange={event => {
          const [side, at] = event.currentTarget.value.split(':')
          const zoomBand = side === 'near' || side === 'far' ? {side,at:Number(at)} as const : null
          void commit(items.map(b => ({op:'block.update',blockId:b.id,patch:{zoomBand}})))
        }}>
          {zoom === undefined && <option value="" disabled>混合</option>}
          <option value="all">全部倍率</option>
          {[1.5,2,3,4].map(n => <option key={n} value={'near:'+n}>{n} 倍起显示细节</option>)}
          {[1.5,2,3,4].map(n => <option key={n} value={'far:'+n}>{n} 倍前显示概览</option>)}
        </select>
      </label>
      {items.every(b => /\.html?$/i.test(b.path)) && <label className="glx-setting">网页缩放
        <select aria-label="网页缩放" value={fit ?? ''} onChange={event => {
          const mode = event.currentTarget.value === 'scale' ? 'scale' : 'reflow'
          void commit(items.filter(b => (b.fit ?? 'reflow') !== mode).map(b => ({ op: 'block.update', blockId: b.id,
            patch: mode === 'scale' ? { fit: mode, sourceWidth: b.frame.w, sourceHeight: b.frame.h }
              : { fit: mode, sourceWidth: null, sourceHeight: null } })))
        }}>
          {fit === undefined && <option value="" disabled>混合</option>}
          <option value="reflow">适应宽度重排</option><option value="scale">整体缩放</option>
        </select></label>}
      {single && /\.html?$/i.test(single.path) && <small>{fit === 'scale'
        ? `布局视口 ${single.sourceWidth ?? single.frame.w} × ${single.sourceHeight ?? single.frame.h}。选择重排可按外框宽度重新排版。`
        : '拖动缩放手柄可改变排版，按住 Shift 缩放可保留当前排版。'}</small>}
      {single && /\.html?$/i.test(single.path) && <WebViewControl key={single.id} block={single} commit={commit} />}
      {(anchors.length > 0 || items.some(b => b.anchorId)) && <label className="glx-setting">跟随框
        <select aria-label="跟随框" value={anchor === undefined ? '' : 'id:' + anchor} onChange={event => {
          const id = event.currentTarget.value.slice(3)
          void commit(items.map(b => ({ op: 'block.update', blockId: b.id, patch: { anchorId: id || null } })))
        }}>
          {anchor === undefined && <option value="" disabled>混合</option>}
          <option value="id:">不跟随</option>
          {anchors.map(b => <option key={b.id} value={'id:' + b.id}>{frames.indexOf(b) + 1} · {b.name || b.path}</option>)}
        </select>
      </label>}
      <GlxScope forms={forms} items={items} project={project} pageId={pageId} selectedPages={selectedPages} />
    </div>}
  </>
}

function GlxScope({ forms, items, project, pageId, selectedPages }: Omit<Props, 'chosen'> & { items: Block[] }) {
  const layer = common(items.map(b => b.global?.layer ?? 'page'))
  const mode = common(items.map(b => b.global?.mode))
  const pages = project.deck.pages.filter(p => selectedPages.includes(p.id)).map(p => p.id)
  const affected = project.deck.pages.filter(p => items.some(b => blockOnPage(b, p.id)))
  const update = (next: string) => {
    const operations: Operations = items.map(b => ({
      op: 'block.update', blockId: b.id,
      patch: next === 'page' ? b.global ? { global: null, pageId } : {}
        : { global: { ...b.global, layer: next === 'front' ? 'front' : 'back', mode: b.global?.mode ?? 'all' } },
    }))
    void forms.commit(operations)
  }
  function setMode(next: 'only' | 'except' | 'all') {
    void forms.commit(items.filter(b => b.global).map(b => ({ op: 'block.update', blockId: b.id, patch: {
      global: { layer: b.global!.layer, mode: next, ...(next === 'all' ? {} : { pageIds: pages }) },
    } })))
  }
  return <>
    <label className="glx-setting">所在层<select aria-label="所在层" value={layer ?? ''} onChange={e => update(e.currentTarget.value)}>
      {!layer && <option value="" disabled>混合</option>}
      <option value="front">全局前景</option><option value="page">本页</option><option value="back">全局底层</option>
    </select></label>
    {items.every(b => b.global) && <>
      <p title={affected.map(p => p.title).join('、')}>影响 {affected.length} 页 · 新页{mode === 'only' ? '不继承' : mode ? '继承' : '按各自范围继承'}</p>
      <div className="glx-scope" role="group" aria-label="全局对象范围">
        <button type="button" aria-pressed={mode === 'all'} onClick={() => setMode('all')}>全页</button>
        <button type="button" disabled={!pages.length} aria-pressed={mode === 'only'} onClick={() => setMode('only')}>仅选页</button>
        <button type="button" disabled={!pages.length} aria-pressed={mode === 'except'} onClick={() => setMode('except')}>排除选页</button>
      </div>
      <p>按页带所选 {pages.length} 页设置范围</p>
    </>}
  </>
}
