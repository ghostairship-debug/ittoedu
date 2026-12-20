import { ArrowDown, ArrowUp, Camera, Crosshair, Play, Trash2 } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { componentIsLocked, type ProgramCamera } from '../../shared/contracts/component-platform/project'
import { equalComponentValue } from '../../shared/componentValue'
import { useEditorStore } from '../store/editorStore'
import { readRuntimeAuthorSpots, runtimeAuthorWorld, useRuntimeAuthorSpots } from '../composition/runtime/runtimeLightEditCommands'
import { selectionMatchesSpot } from '../documents/interactionSelection'
import { programCameraEdits, programCameraOrder } from '../course/programCameras'
import { captureProgramTarget, currentPageProgram } from '../course/currentPageProgram'
import './programCamera.css'

const noTrial = () => () => {}

export function ProgramCameraPanel({ documentId, rootInstanceId, programs, otherPageId }: {
  documentId: string | null; rootInstanceId: string; programs: readonly { id: string; name: string }[]; otherPageId?: string
}) {
  const view = useEditorStore(state => state.courseView)
  const project = view.editingProject
  if (!project || !documentId) return null
  const focused = !otherPageId && currentPageProgram(project, rootInstanceId, view.selectedInstanceId)
  return programs.map(({ id, name }) => id === focused || project.instances[id]?.authoring?.programCameras?.length
    ? <CameraList key={id} documentId={documentId} instanceId={id} name={programs.length > 1 ? name : undefined} otherPageId={otherPageId} />
    : null)
}

function CameraList({ documentId, instanceId, name, otherPageId }: {
  documentId: string; instanceId: string; name?: string; otherPageId?: string
}) {
  const view = useEditorStore(state => state.courseView)
  const editing = useEditorStore(state => state.canvasMode === 'edit')
  const spots = useRuntimeAuthorSpots(otherPageId ? null : documentId, instanceId)
  const world = editing || otherPageId ? undefined : runtimeAuthorWorld(documentId)
  const currentId = useSyncExternalStore(world?.subscribeProgramCamera ?? noTrial, () => world?.currentProgramCamera(instanceId))
  const [rename, setRename] = useState<{ id: string; title: string; previous: string } | null>(null)
  const project = view.editingProject
  const instance = project?.instances[instanceId]
  if (!project || !instance) return null
  const frames = instance.authoring?.programCameras ?? []
  const currentIndex = frames.findIndex(frame => frame.id === currentId)
  const position = currentIndex < 0 ? frames.length : `${currentIndex + 1}/${frames.length}`
  const blocked = !!otherPageId || !editing || view.snapshot?.humanEditingBlocked || componentIsLocked(project, instanceId)
  const selected = spots.find(spot => selectionMatchesSpot(view.interactionSelection, spot) && spot.readingState !== 'hidden')
  const canFollow = selected?.authorKey && selected.bindingStatus === 'bound' && !selected.scope?.['document:path']
  const visit = (frame: ProgramCamera) => {
    const state = useEditorStore.getState()
    void state.navigateCourseView(async doc => {
      if (doc !== documentId || state.courseBridge.read().snapshot?.epoch !== view.snapshot?.epoch) return
      if (otherPageId) {
        if (!editing || !state.courseBridge.read().editingProject?.rootIds.includes(otherPageId)) return
        state.courseBridge.selectSurface(doc, otherPageId)
        state.setEditingScope('scene')
        await new Promise<number>(resolve => requestAnimationFrame(resolve))
      }
      const world = runtimeAuthorWorld(doc)
      const current = () => {
        const v = state.courseBridge.read()
        return v.activeDocumentId === doc && v.snapshot?.epoch === view.snapshot?.epoch && runtimeAuthorWorld(doc) === world
          && v.rootInstanceId === (otherPageId ?? view.rootInstanceId) && !v.snapshot?.humanEditingBlocked
          && useEditorStore.getState().canvasMode === (editing ? 'edit' : 'run')
      }
      if (!current()) return
      const reached = await world?.revealAuthorLocation(instanceId, { cameraId: frame.id })
      if (!current()) return
      if (!reached) throw new Error('当前画面无法定位这个镜头。')
      world?.targetElement(instanceId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (editing) state.setCanvasMode('run')
    })
  }
  const commit = (next: ProgramCamera[] | ProgramCamera['kind'], replace?: ProgramCamera) => {
    const state = useEditorStore.getState()
    void state.navigateCourseView(async doc => {
      const current = state.courseBridge.read(), source = current.editingProject
      if (doc !== documentId || current.rootInstanceId !== view.rootInstanceId || current.snapshot?.epoch !== view.snapshot?.epoch ||
        current.activeStateId !== view.activeStateId || current.surfaceId !== view.surfaceId || current.snapshot?.humanEditingBlocked ||
        useEditorStore.getState().canvasMode !== 'edit' || !source?.instances[instanceId] || componentIsLocked(source, instanceId) ||
        !equalComponentValue(source.instances[instanceId].authoring?.programCameras ?? [], frames))
        throw new Error('镜头目录已变化，请重新选择。')
      const owner = captureProgramTarget(state.courseBridge, doc, instanceId)
      if (typeof next !== 'string') return void await state.courseBridge.editCaptured(state.courseBridge.capture([programCameraOrder(instanceId, next)], owner))
      const target = next !== 'overview' && selected ? readRuntimeAuthorSpots(doc, instanceId).find(spot =>
        spot.id === selected.id && spot.mountGeneration === selected.mountGeneration && selectionMatchesSpot(current.interactionSelection, spot)) : undefined
      const box = runtimeAuthorWorld(doc)?.targetElement(instanceId)
      const viewport = box && { width: box.clientWidth, height: box.clientHeight }
      await state.courseBridge.editCaptured(state.courseBridge.capture(programCameraEdits(source, instanceId, next, target, viewport, replace), owner))
    })
  }
  const move = (from: number, delta: number) => {
    const ordered = [...frames]
    ordered.splice(from + delta, 0, ...ordered.splice(from, 1))
    commit(ordered)
  }
  return <details className="program-cameras" data-testid="program-cameras" data-instance-id={instanceId}>
    <summary><Camera size={14} /> 程序镜头{frames.length ? ' · ' + position : ''}{name && ' · ' + name}</summary>
    <p>点序号试运行此镜头。选中文字或图片可添加近景。</p>
    <div className="program-cameras__actions">
      <button type="button" disabled={blocked} onClick={() => commit('overview')}>加全景</button>
      <button type="button" disabled={blocked || !selected} title="固定在画面中的这个位置" onClick={() => commit('fixed')}>固定近景</button>
      <button type="button" disabled={blocked || !canFollow} title="移动对象后仍以它为中心" onClick={() => commit('follow')}>跟随近景</button>
    </div>
    {selected && !canFollow && <p>此处暂不能唯一跟随，可用固定近景。</p>}
    {frames.map((frame, index) => {
      const title = frame.title
      const ordinal = index + 1
      const missing = !otherPageId && editing && frame.kind === 'follow' && !spots.some(spot => spot.authorKey === frame.authorKey && spot.bindingStatus === 'bound' && spot.readingState !== 'hidden')
      const focus = frame.kind !== 'overview' && (frame.kind === 'fixed' ? Boolean(selected) : Boolean(canFollow))
      return <div key={frame.id} className="program-cameras__row">
        <button type="button" title="试运行此镜头" aria-label={'试运行此镜头 ' + ordinal + ' · ' + title}
          aria-current={index === currentIndex ? 'step' : undefined}
          disabled={view.snapshot?.humanEditingBlocked || (!!otherPageId && !editing)} onClick={() => visit(frame)}>
          <Play size={11} />{ordinal}</button>
        {rename?.id === frame.id ? <input autoFocus aria-label="镜头名称" value={rename.title}
          onChange={event => setRename({ ...rename, title: event.target.value })}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') setRename(null)
            if (event.key === 'Enter') event.currentTarget.blur()
          }} onBlur={() => {
            setRename(null)
            if (title !== rename.previous) { useEditorStore.getState().setError('镜头名称已变化，请重新命名。'); return }
            const value = rename.title.trim()
            if (value && value !== title) commit(frames.map(item => item === frame ? { ...item, title: value } : item))
          }} /> : <button type="button" className="program-cameras__name" title={'重命名 ' + title} disabled={blocked}
            onClick={() => setRename({ id: frame.id, title, previous: title })}>{title}</button>}
        <button type="button" title="前移镜头" aria-label={'前移镜头 ' + ordinal} disabled={blocked || index === 0} onClick={() => move(index, -1)}><ArrowUp size={13} /></button>
        <button type="button" title="后移镜头" aria-label={'后移镜头 ' + ordinal} disabled={blocked || ordinal === frames.length} onClick={() => move(index, 1)}><ArrowDown size={13} /></button>
        <button type="button" title="删除镜头" aria-label={'删除镜头 ' + ordinal} disabled={blocked} onClick={() => commit(frames.filter(item => item !== frame))}><Trash2 size={13} /></button>
        {frame.kind !== 'overview' && <div className="program-cameras__zoom">
          {frame.kind === 'fixed' ? '固定位置' : '跟随对象'}
          <select aria-label={'放大倍数 ' + ordinal} value={frame.zoom} disabled={blocked}
            onChange={event => commit(frames.map(item => item === frame ? { ...frame, zoom: Number(event.target.value) } : item))}>
            {[1.25, 1.5, 2, 2.5, 3, 4].map(value => <option key={value} value={value}>{value}×</option>)}
          </select>
          <button type="button" disabled={blocked || !focus} title="重新对准所选对象" aria-label={'重新对准所选对象 ' + ordinal}
            onClick={() => commit(frame.kind, frame)}><Crosshair size={13} /></button>
        </div>}
        {missing && <p>当前画面未找到跟随对象。请切回对应状态，或选择对象重新对准。</p>}
      </div>
    })}
  </details>
}
