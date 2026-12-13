import { Image as ImageIcon, MoreHorizontal, Plus, Star, X } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { componentSurface, type ComponentPresentationState } from '../../shared/contracts/component-platform/project'
import { useContextMenu } from '../editing/commands/CommandMenu'
import { stateCommands } from '../editing/commands/pageCommands'
import { interactionBehavior, interactionRules } from '../interactions/componentInteractionAuthoring'
import { selectEditingScope, useEditorStore } from '../store/editorStore'
import { ConfirmDialog } from './ConfirmDialog'

function countStateOverrides(state: ComponentPresentationState): number {
  return Object.keys(state.overrides).length + (state.background === undefined ? 0 : 1) + (state.order === undefined ? 0 : 1)
}

/** The state row belongs to this slide, including a nested slide being edited in its root card. */
export function SceneStateButtons({ documentId, surfaceId, nested }: { documentId: string; surfaceId: string; nested?: boolean }) {
  const view = useEditorStore(state => state.courseView)
  const editingScope = useEditorStore(selectEditingScope)
  const authorBlocked = useEditorStore(state => state.canvasMode === 'run' || state.courseView.snapshot?.humanEditingBlocked === true)
  const surface = view.project ? componentSurface(view.project, surfaceId) : undefined
  const presentation = surface?.presentation
  const states = presentation?.states ?? []
  const rules = view.project ? interactionRules(interactionBehavior(view.project, { kind: 'surface', surfaceId })) : []
  const activeStateId = view.surfaceId === surfaceId ? view.activeStateId : null
  const activeState = states.find(state => state.id === activeStateId) ?? null
  const current = view.surfaceId === surfaceId && editingScope !== 'global'
  const list = useRef<HTMLDivElement>(null)
  const menu = useContextMenu()
  const [editing, setEditing] = useState<{ id: string; target: CapturedCourseTarget } | null>(null)
  const [draftName, setDraftName] = useState('')
  const [pending, setPending] = useState<{ kind: 'delete' | 'reset'; id: string; title: string; target: CapturedCourseTarget } | null>(null)
  useEffect(() => { if (editing && !states.some(state => state.id === editing.id)) setEditing(null) }, [editing, states])
  useEffect(() => {
    if (current) list.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeStateId, current])
  const capture = (): CapturedCourseTarget | null => {
    const state = useEditorStore.getState()
    if (state.courseView.activeDocumentId !== documentId) { state.setError('文档已切换，请重新选择状态。'); return null }
    if (state.canvasMode === 'run' || state.courseView.snapshot?.humanEditingBlocked) return null
    try { const target = state.courseBridge.captureTarget(documentId); return { ...target, surfaceId, activeStateId: null, editingProject: target.project } }
    catch (error) { state.setError(error instanceof Error ? error.message : '状态目标已改变'); return null }
  }
  const select = async (stateId: string | null) => {
    const state = useEditorStore.getState()
    if (state.courseView.activeDocumentId !== documentId) return
    await state.navigateCourseView(() => {
      state.courseBridge.selectPresentationState(documentId, stateId, surfaceId)
      state.setEditingScope('scene')
    })
  }
  const add = () => { const target = capture(); if (target) void useEditorStore.getState().addPresentationState(undefined, target) }
  const duplicate = (stateId: string) => { const target = capture(); if (target) void useEditorStore.getState().duplicatePresentationState(stateId, target) }
  const startRename = (stateId: string, title: string) => { const target = capture(); if (target) { setEditing({ id: stateId, target }); setDraftName(title) } }
  const commitRename = () => {
    if (authorBlocked) return
    const draft = editing; setEditing(null)
    if (draft && draftName.trim()) void useEditorStore.getState().renamePresentationState(draft.id, draftName.trim(), draft.target)
  }
  const request = (kind: 'delete' | 'reset', stateId: string, title: string) => { const target = capture(); if (target) setPending({ kind, id: stateId, title, target }) }
  const openStateMenu = (event: ReactMouseEvent, stateId: string | null, title: string) => {
    event.preventDefault(); event.stopPropagation()
    if (authorBlocked) return
    const commands = stateCommands(stateId === null, {
      add, duplicate: () => { if (stateId) duplicate(stateId) },
      rename: () => { if (stateId) startRename(stateId, title) },
      remove: () => { if (stateId) request('delete', stateId, title) },
    })
    commands.splice(commands.findIndex(item => item.id === 'state.delete'), 0,
      { id: 'state.initial', label: '设为运行初始状态', group: 'presentation',
        disabledReason: stateId === (presentation?.initialStateId ?? null) ? '已是运行初始状态' : null,
        run: () => { const target = capture(); if (target) void useEditorStore.getState().setInitialPresentationState(stateId, target) } },
      { id: 'state.thumbnail', label: '设为场景缩略图状态', group: 'presentation',
        disabledReason: stateId === (presentation?.thumbnailStateId ?? null) ? '已是场景缩略图状态' : null,
        run: () => { const target = capture(); if (target) void useEditorStore.getState().setThumbnailPresentationState(stateId, target) } },
      { id: 'state.reset', label: '清除覆盖', group: 'danger', danger: true,
        disabledReason: stateId === null ? '母版没有状态覆盖' : null,
        run: () => { if (stateId) request('reset', stateId, title) } },
    )
    const rect = event.currentTarget.getBoundingClientRect()
    menu.open({ x: rect.left, y: rect.top - 4, above: true }, '状态操作', commands)
  }
  if (!surface || surface.kind !== 'slide') return null
  const renameField = <input autoFocus disabled={authorBlocked} value={draftName} maxLength={80} className="bottom-scene-card__rename" aria-label="状态名称"
    onChange={event => setDraftName(event.target.value)} onBlur={commitRename} onKeyDown={event => {
      event.stopPropagation(); if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') event.currentTarget.blur()
      if (event.key === 'Escape') setEditing(null)
    }} />
  const buttons = <>
    <button type="button" className="bottom-scene-card__state" aria-pressed={current && activeStateId === null}
      aria-label="母版，所有命名状态的继承源" title="母版 · 所有命名状态继承母版修改"
      onClick={() => select(null)} onContextMenu={event => openStateMenu(event, null, '母版')}>母版</button>
    {states.map(state => {
      const isInitial = state.id === presentation?.initialStateId
      const isThumbnail = state.id === presentation?.thumbnailStateId
      const overrideCount = countStateOverrides(state)
      const overrideSummary = overrideCount === 0 ? '继承母版，无覆盖' : overrideCount + ' 项覆盖'
      const incomingCount = rules.filter(rule => rule.actions.some(step => step.action.type === 'presentation.set' && step.action.stateId === state.id)).length
      const scopedCount = rules.filter(rule => rule.conditions.some(condition => condition.type === 'presentation.in' && condition.stateIds.includes(state.id))).length
      const description = state.title + '，命名状态' + (isInitial ? '，运行初始状态' : '') + (isThumbnail ? '，场景缩略图状态' : '') + '，' + overrideSummary
        + (incomingCount ? '，' + incomingCount + ' 个入口' : '') + (scopedCount ? '，' + scopedCount + ' 条状态映射' : '')
      if (editing?.id === state.id) return <span key={state.id} className="bottom-scene-card__state-edit">{renameField}</span>
      return <button type="button" key={state.id} className="bottom-scene-card__state"
        aria-pressed={current && activeStateId === state.id} aria-label={description}
        title={description} onClick={() => select(state.id)} onContextMenu={event => openStateMenu(event, state.id, state.title)}
        onDoubleClick={() => { select(state.id); startRename(state.id, state.title) }}>
        {isInitial && <Star size={10} aria-hidden="true" />}{isThumbnail && <ImageIcon size={10} aria-hidden="true" />}{state.title}
      </button>
    })}
  </>
  const confirmation = <ConfirmDialog open={pending !== null} title={pending?.kind === 'delete' ? '删除场景状态？' : '清除当前状态的覆盖？'}
    message={pending ? '“' + pending.title + '”' + (pending.kind === 'delete' ? '及其全部覆盖值将被删除，母版不会受影响。' : '将恢复为母版的外观。') + '此操作可以撤销。' : ''}
    confirmLabel={pending?.kind === 'delete' ? '删除状态' : '清除覆盖'} danger={pending?.kind === 'delete'} onCancel={() => setPending(null)} onConfirm={() => {
      const action = pending; setPending(null)
      if (!action) return
      const state = useEditorStore.getState()
      if (state.canvasMode === 'run' || state.courseView.snapshot?.humanEditingBlocked) return
      if (action.kind === 'delete') void state.deletePresentationState(action.id, action.target)
      else void state.clearPresentationStateOverrides(action.id, action.target)
    }} />
  return <div className="bottom-scene-card__states" role="group" aria-label={surface.title + '的呈现状态'}>
    {nested && <small className="bottom-scene-card__nested" title={surface.title}>{surface.title}</small>}
    <div ref={list} className="bottom-scene-card__state-list">{buttons}</div>
    {current && <div className="bottom-scene-card__state-actions" inert={authorBlocked || undefined}>
      <button type="button" className="bottom-scene-card__tool" aria-label="新建场景状态" title="新建场景状态" disabled={authorBlocked} onClick={add}><Plus size={14} /></button>
      <button type="button" className="bottom-scene-card__tool" aria-label="状态操作" title={'状态操作 · ' + (activeState?.title ?? '母版')} aria-haspopup="menu" disabled={authorBlocked}
        onClick={event => openStateMenu(event, activeState?.id ?? null, activeState?.title ?? '母版')}><MoreHorizontal size={14} /></button>
      <button type="button" className="bottom-scene-card__tool bottom-scene-card__tool--delete" aria-label="删除当前状态" title="只删除当前命名状态，保留整页内容和母版" disabled={authorBlocked || !activeState}
        onClick={() => activeState && request('delete', activeState.id, activeState.title)}><X size={13} /></button>
    </div>}
    {menu.element}{confirmation}
  </div>
}
