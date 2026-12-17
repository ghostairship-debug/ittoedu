import { useEffect, useState } from 'react'
import { layerKinds, type DesignLayer } from '../../../shared/workbench/designArchive'
import type { EmbeddedDesignSnapshot } from '../../composition/embeddedDesign'

type Page = { id: string; number: number; title: string }
export interface EmbeddedDesignJumpsContext {
  pages: Page[]
  layerJumps: Record<string, string>
  inspect(): Promise<EmbeddedDesignSnapshot>
  apply(layerId: string, pageId: string | null, version: string): Promise<void>
}

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const visible = (layer: DesignLayer) => !layer.hidden && layer.opacity > 0
function pageLabel(page: Page) {
  const number = '第 ' + page.number + ' 页'
  return page.title && page.title !== number ? number + ' · ' + page.title : number
}

export function EmbeddedDesignJumps({ context }: { context: EmbeddedDesignJumpsContext }) {
  const [expanded, expand] = useState(false)
  const count = Object.keys(context.layerJumps).length
  return <details className="controller-property-details" onToggle={e => expand(e.currentTarget.open)}>
    <summary>图层跳转{count > 0 && ' · ' + count + ' 处'}</summary>
    {expanded && <JumpSettings context={context} />}
  </details>
}

function JumpSettings({ context }: { context: EmbeddedDesignJumpsContext }) {
  const { inspect, pages, layerJumps } = context
  const [design, setDesign] = useState<EmbeddedDesignSnapshot>()
  const [selected, select] = useState('')
  const [draft, edit] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [issue, report] = useState('')
  useEffect(() => {
    let active = true
    setDesign(undefined)
    edit(undefined)
    report('')
    void Promise.resolve().then(inspect).then(value => { if (active) setDesign(value) },
      reason => { if (active) report(message(reason)) })
    return () => { active = false }
  }, [inspect])

  if (!design) return <p className="property-hint" role={issue ? 'alert' : 'status'}>{issue || '正在读取图层…'}</p>
  const layers = design.board.layers.slice().reverse()
  const layer = layers.find(item => item.id === selected) ?? layers.find(item => layerJumps[item.id]) ?? layers.find(visible) ?? layers[0]
  if (!layer) return <p className="property-hint">双击画板添加图层后，即可设置跳转。</p>
  const current = layerJumps[layer.id]
  const target = draft ?? current ?? ''
  const valid = pages.some(page => page.id === target)
  const { version } = design

  async function apply(pageId: string | null) {
    setBusy(true)
    report('')
    try {
      await context.apply(layer.id, pageId, version)
      select(layer.id)
      edit(undefined)
    } catch (reason) { report(message(reason)) }
    finally { setBusy(false) }
  }

  return <>
    <p className="property-hint">试运行或播放时，点击图层跳到指定演示页。设置仅对当前展示位置生效。</p>
    <label className="form-field">点击图层
      <select className="form-input" value={layer.id} disabled={busy}
        onChange={e => { select(e.target.value); edit(undefined); report('') }}>
        {layers.map((item, index) => <option key={item.id} value={item.id}>
          {index + 1} · {item.name.trim() || layerKinds[item.type]}
          {!visible(item) && '（不可见）'}{layerJumps[item.id] && ' · 已设置'}
        </option>)}
      </select>
    </label>
    {!visible(layer) && <p className="property-hint">图层隐藏或完全透明，重新显示后才可点击。</p>}
    {layer.type === 'image' && <p className="property-hint">图片按图层范围响应点击，包含透明的部分。</p>}
    {pages.length ? <label className="form-field">目标演示页
      <select className="form-input" value={target} disabled={busy} onChange={e => { edit(e.target.value); report('') }}>
        {!valid && <option value={target} disabled>{target ? '目标页已移除，请重新选择' : '选择演示页'}</option>}
        {pages.map(page => <option key={page.id} value={page.id}>{pageLabel(page)}</option>)}
      </select>
    </label> : <p className="property-hint">请先在工程中新建演示页。</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {!!pages.length && <button type="button" className="secondary-button" disabled={busy || !valid || current === target}
        onClick={() => void apply(target)}>设置跳转</button>}
      {current && <button type="button" className="secondary-button" disabled={busy}
        onClick={() => void apply(null)}>移除跳转</button>}
    </div>
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </>
}
