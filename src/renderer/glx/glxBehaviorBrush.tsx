import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Paintbrush, X } from 'lucide-react'
import { glxMotionTracks } from '../../shared/html/v2/glxMotion'
import type { glxBehaviorAt } from './glxBehavior'
import type { EditorHit } from './glxSourceEditing'

type Brush = { label: string; copy(name: string): string }
// Keep the brush when switching pages, scoped to this open workspace only.
const brushes = new WeakMap<Element, Brush>()
const workspace = (node: HTMLElement) => node.closest('.glx-workspace') ?? node.ownerDocument.documentElement

export function GlxBehaviorBrush({ source, hit, target, disabled, discover, onApply }: {
  source: string
  hit: EditorHit
  target: NonNullable<ReturnType<typeof glxBehaviorAt>>
  disabled: boolean
  discover: boolean
  onApply(copy: Brush['copy']): void
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [brush, setBrush] = useState<Brush>()
  const [track, setTrack] = useState('')
  useLayoutEffect(() => { setBrush(brushes.get(workspace(anchor.current!))) }, [])
  const choices = useMemo(() => {
    const preset = target.emphasis
    if (preset?.copy) return [{ id: preset.name, label: preset.steps!.map(row => row.join(' + ')).join(' → '), copy: preset.copy }]
    if (!discover) return []
    const path = target.path ?? hit.path
    const pick = path.length === hit.path.length ? hit : { path }
    try {
      return glxMotionTracks(source, pick).flatMap(t => t.copy && (!preset || t.name === preset.name)
        ? [{ id: t.id, label: t.name, copy: t.copy }] : [])
    } catch { return [] } // The timeline reports malformed source when opened.
  }, [discover, hit, source, target])
  const current = choices.find(c => c.id === track) ?? choices[0]
  const save = (value?: Brush) => {
    const root = workspace(anchor.current!)
    if (value) brushes.set(root, value)
    else brushes.delete(root)
    setBrush(value)
  }
  return <div ref={anchor} className="glx-behavior-brush">
    {choices.length > 1 && <select aria-label="选取动画刷来源" value={current.id} disabled={disabled}
      onChange={e => setTrack(e.currentTarget.value)}>
      {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
    </select>}
    {current && <button type="button" disabled={disabled} onClick={() => save({ label: target.label + ' · ' + current.label, copy: current.copy })}
      title="复制动画效果与节奏，保留目标自己的互动"><Paintbrush />复制动画</button>}
    {brush && <>
      <small title={brush.label}>动画刷 · {brush.label}</small>
      <div className="glx-motion-row">
        {target.brush && <button type="button" disabled={disabled} onClick={() => onApply(brush.copy)}
          title="只应用效果与节奏，保留当前对象的单击动作">{target.emphasis ? '替换单击动画' : '应用动画刷'}</button>}
        <button type="button" aria-label="清空动画刷" title="清空动画刷" disabled={disabled} onClick={() => save()}><X /></button>
      </div>
    </>}
  </div>
}
