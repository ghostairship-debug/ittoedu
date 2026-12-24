import { useState } from 'react'
import { Copy, Crosshair, FileCode2, MousePointerClick, Play, Power, Trash2, X } from 'lucide-react'
import { blocksForPage, canDropPlacement, type ProjectData } from '../../core/v2/guolingProject'
import { flowTriggers, type FlowEdge, type FlowEdit, type FlowSource } from './glxFlowSource'
import { existingResponse } from './glxFlowWrite'

export type FlowDraft = { from: string; to?: string; sourceId?: string; copy?: boolean; moving?: boolean; retarget?: boolean }
type Props = {
  project: ProjectData
  sources: FlowSource[]
  edges: FlowEdge[]
  onExisting(edge: FlowEdge): void
  edge?: FlowEdge
  draft?: FlowDraft
  readOnly?: boolean
  busy: boolean
  onClose(): void
  onCopy(): void
  onFocus(): void
  onWrite(edit: FlowEdit): void
  onOpenSource?(path: string, pageId: string, blockId?: string): void
  onOpenTrigger?(edge: FlowEdge): void
  onPlay?(pageId: string): void
}

export function GlxFlowConnection({ project, edge, edges, onExisting, sources: allSources, draft, busy, readOnly, onClose, onCopy, onWrite, onPlay, onOpenSource, onOpenTrigger, onFocus }: Props) {
  const { pages } = project.deck
  const canMove = !edge || !!edge.canMove
  const [from, setFrom] = useState(draft?.from ?? edge!.from)
  const [sourceId, setSource] = useState(draft ? draft.sourceId ?? '' : edge!.sourceId)
  const sources = allSources.filter(s => s.from === from)
  const same = !!edge && edge.from === from && edge.sourceId === sourceId && !draft?.copy
  const source = same ? edge : sources.find(s => s.id === sourceId)
  const [trigger, setTrigger] = useState(edge?.trigger)
  const [to, setTo] = useState(draft?.to ?? edge?.to ?? '')
  const [back, setBack] = useState(!!edge?.back && !draft?.to)
  const [camera, setCamera] = useState(draft?.retarget ? '' : edge?.cameraId ?? '')
  const [state, setState] = useState(draft?.retarget ? '' : edge?.stateId ?? '')
  const [dropId, setDropId] = useState(same ? edge.dropBlockId ?? '' : '')
  const [seconds, setSeconds] = useState(String(edge?.seconds ?? 0))
  const [name, setName] = useState(edge?.name ?? '')
  const [threshold, setThreshold] = useState(String(edge?.threshold ?? ''))
  const [waitMs, setWaitMs] = useState(String(edge?.waitMs ?? ''))
  const triggers = source ? flowTriggers(source) : []
  const gesture = triggers.some(t => t.value === trigger) ? trigger : triggers[0]?.value
  const adding = source && gesture && (!same || gesture !== edge.trigger)
  const existing = adding && existingResponse(edges, source, gesture, edge?.id)
  const computed = adding && source.computed?.includes(gesture)
  const targets = sources.filter(s => s.path === source?.path && s.blockId === source?.blockId && s.id !== sourceId && s.kind === 'element')
  const placement = source?.kind === 'block' && gesture === 'drop' && project.canvas.blocks.find(b => b.id === source.blockId)
  const blocks = placement ? blocksForPage(project, from).filter(b => canDropPlacement(project, placement, b)) : []
  const oldDrop = same && source?.kind === 'element' && gesture === edge?.trigger && edge?.target
  const dropReady = source?.kind === 'block' ? blocks.some(b => b.id === dropId) : !!dropId || !!oldDrop
  const fixed = !!edge?.readonly || !!readOnly
  const program = edge?.readonly && edge.relative !== undefined
  const cameras = project.canvas.cameras.filter(c => c.pageId === to)
  const states = project.canvas.states.filter(s => s.pageId === to)
  const entries = project.canvas.states.filter(s => s.pageId === from)
  const targetReady = back ? source?.canBack !== false : pages.some(p => p.id === to) &&
    (!camera || source?.canCamera !== false && cameras.some(c => c.id === camera))
  const ready = !!source && (same || !source.issue) && targetReady && !existing && !computed &&
    (edge?.program ? (edge.program !== 'camera' || !!camera) && (edge.threshold === undefined || !!threshold)
      && (edge.waitMs === undefined || !!waitMs && Number(waitMs) >= 0)
      : (gesture !== 'drop' || dropReady) && (gesture !== 'event' || !!name.trim())
        && (gesture !== 'state' || entries.some(s => s.id === name || s.sourceIds?.includes(name)))
        && (gesture !== 'time' || seconds.trim() !== '' && Number(seconds) >= 0))
  function write() {
    if (!source || !ready || fixed || busy) return
    const edit: FlowEdit = {
      from, sourceId, edgeId: edge?.id, copy: draft?.copy,
      ...(edge?.threshold !== undefined && { threshold: Number(threshold) }),
      ...(edge?.waitMs !== undefined && { waitMs: Number(waitMs) }),
      ...(back ? { back: true } : { to, ...(camera && { cameraId: camera }), ...(state && { stateId: state }) }),
    }
    if (gesture && (!same || edge?.canTrigger)) {
      edit.trigger = gesture
      if (gesture === 'drop') {
        if (source.kind === 'block') edit.dropBlockId = dropId
        else if (dropId) edit.targetId = dropId
        else if (oldDrop) edit.target = oldDrop
      }
      if (gesture === 'time') edit.seconds = Number(seconds)
      if (gesture === 'event' || gesture === 'state') edit.name = name.trim()
    }
    onWrite(edit)
  }
  const pagesList = pages.map((p, i) => <option key={p.id} value={p.id}>{i + 1} · {p.title}</option>)
  return <div className="glx-flow-form">
    <div className="glx-flow-row"><strong>{draft?.copy ? '复制连接' : draft?.moving ? '改接来源' : draft?.retarget ? '改接目标' : draft ? '添加连接' : '互动连接'}</strong>
      {edge?.to && !draft && <button type="button" onClick={onFocus}><Crosshair size={14}/>聚焦两端</button>}
      <button type="button" onClick={onClose} aria-label="关闭连接设置" title="关闭连接设置"><X size={15}/></button>
    </div>
    <fieldset disabled={busy || fixed}>
      <label>来源页<select aria-label="来源页" value={from} disabled={!canMove}
        onChange={e => { setFrom(e.target.value); setSource(''); setDropId('') }}>{pagesList}</select></label>
      <label>触发对象<select aria-label="触发对象" value={sourceId} disabled={!canMove}
        onChange={e => { setSource(e.target.value); setDropId('') }}>
        <option value="" disabled>选择实际对象或出口</option>
        {same && !sources.some(s => s.id === sourceId) && <option value={sourceId}>{edge.source}</option>}
        {sources.map(s => <option key={s.id} value={s.id} disabled={!!s.issue || !!draft?.copy && s.id === edge?.sourceId}>
          {s.source}{s.issue && ' · ' + s.issue}</option>)}
      </select></label>
      {!sources.length && !same && <p>该页没有可直接连接的对象，可在原件中添加互动或出口。</p>}
      {source && <>
        <label>触发方式<select aria-label="触发方式" value={gesture ?? ''} disabled={same && !edge.canTrigger || triggers.length <= 1}
          onChange={e => setTrigger(e.target.value)}>
          {triggers.length ? triggers.map(t => <option key={t.value} value={t.value}>{t.label}</option>)
            : <option value="">{edge?.triggerLabel ?? '原件决定'}</option>}
        </select></label>
        {existing && <button type="button" onClick={() => onExisting(existing)}>查看已有互动 · {existing.source} · {existing.triggerLabel}</button>}
        {computed && <p>该动作由原程序决定去向，可试走或从源码修改。</p>}
        {edge?.condition && <p>{edge.condition}</p>}
        {edge?.threshold !== undefined && <label>条件阈值<input type="number" step="any" value={threshold}
          onChange={e => setThreshold(e.target.value)} /></label>}
        {edge?.sharedThreshold && <small>两个分支共用此阈值，修改会同时影响两条路径。</small>}
        {edge?.waitMs !== undefined && <label>等待（毫秒）<input type="number" min={0} step="any" value={waitMs}
          onChange={e => setWaitMs(e.target.value)} /></label>}
        {!edge?.program && gesture === 'drop' && <label>拖至<select aria-label="拖至对象" value={dropId} onChange={e => setDropId(e.target.value)}>
          <option disabled={!oldDrop} value="">{oldDrop || '选择落点'}</option>
          {source.kind === 'block' ? blocks.map(b => <option key={b.id} value={b.id}>{b.name || b.path}</option>)
            : targets.map(s => <option key={s.id} value={s.id}>{s.source}</option>)}
        </select></label>}
        {!edge?.program && gesture === 'time' && <label>时间（秒）<input type="number" min={0} step="any" value={seconds} onChange={e => setSeconds(e.target.value)} /></label>}
        {!edge?.program && gesture === 'event' && <label>事件名<input value={name} onChange={e => setName(e.target.value)} /></label>}
        {!edge?.program && gesture === 'state' && <label>触发状态<select value={entries.find(s => s.sourceIds?.includes(name))?.id ?? name}
          onChange={e => setName(e.target.value)}>
          <option value="">{entries.length ? '选择状态' : '本页还没有状态'}</option>
          {entries.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>}
      </>}
      <div className="glx-flow-separator" />
      {(source?.canBack !== false && !program || back) && <label className="glx-flow-check"><input type="checkbox" checked={back}
        onChange={e => setBack(e.target.checked)} />返回实际来处</label>}
      {!back && <>
        <label>目标页<select aria-label="目标页" value={to} onChange={e => { setTo(e.target.value); setCamera(''); setState('') }}>
          <option disabled value="">选择目标页</option>{pagesList}
        </select></label>
        {to && source?.canState !== false && !!states.length &&
          <label>状态<select aria-label="目标状态" value={state} onChange={e => { setState(e.target.value); setCamera('') }}>
            <option value="">按页面设置</option>
            {states.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>}
        {to && source?.canCamera !== false && !!cameras.length && <label>镜头<select aria-label="目标镜头" value={camera}
          onChange={e => { setCamera(e.target.value); setState('') }}>
          <option value="" disabled={edge?.program === 'camera'}>{edge?.program === 'camera' ? '选择该页镜头' : '进入该页'}</option>
          {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>}
        {edge?.program === 'camera' && to && !cameras.length && <p>该页没有镜头，请另选目标页。</p>}
      </>}
      {!!source?.issue && <p>{source.issue}</p>}
      {source && source.shared > 1 && <p>共用原件 · {source.shared} 处{source.kind === 'element' ? '会同步修改' : ''}</p>}
      {!fixed && <button type="button" className="glx-flow-primary" disabled={!ready} onClick={write}>
        {draft?.copy ? '创建副本' : draft?.moving || draft?.retarget ? '确认改接' : draft ? '添加连接' : '应用修改'}</button>}
    </fieldset>
    {source && onOpenSource && <button className="glx-flow-path" type="button" title={source.path}
      onClick={() => onOpenSource(source.path, from, source.blockId)}><FileCode2 size={14}/><span>{source.path}</span></button>}
    {edge && !draft && <>
      {edge.readonly && <p>{program ? '按作品中的页序动作定位，调序后实际去向随之变化。' : '请在原件中修改这条互动。'}</p>}
      {onOpenTrigger && !fixed && (edge.kind === 'element' || edge.kind === 'block') &&
        <button type="button" onClick={() => onOpenTrigger(edge)} title="定位到触发对象，编辑条件与动作">
          <MousePointerClick size={14}/>编辑互动</button>}
      <div className="glx-flow-tools">
        {onPlay && <button type="button" onClick={() => onPlay(edge.from)}><Play size={14}/>从此处试走</button>}
        {!fixed && edge.canCopy && <button type="button" disabled={busy} onClick={onCopy}><Copy size={14}/>复制连接</button>}
        {!fixed && edge.canDisable && <button type="button" disabled={busy}
          onClick={() => onWrite({ edgeId: edge.id, from: edge.from, disabled: !edge.disabled })}>
          <Power size={14}/>{edge.disabled ? '启用连接' : '停用连接'}</button>}
        {!fixed && edge.canRemove && <button className="glx-flow-danger" type="button" disabled={busy}
          onClick={() => onWrite({ edgeId: edge.id, from: edge.from, remove: true })}><Trash2 size={14}/>删除连接</button>}
      </div>
    </>}
  </div>
}
