import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useCourseNavigationToolbarSlot } from '../../documents/CourseEditorChromeContext'
import type { TeacherControllerDisplayPort } from '../../../shared/teacherControllerViewportGeometry'

/** Keep the page stationary when the first click of a double click changes selection. */
export function ExpandRegionButton({ region, onExpand }: {
  region: { id: string; container?: { kind: string } }
  onExpand?(id: string): void
}) {
  const spatial = region.container?.kind === 'spatial'
  return <button type="button" className="canvas-label__hidden" data-testid="container-edit-enter"
    title={spatial ? '单独展开空间区，平移画布和调整镜头' : '单独展开正文区，调整阅读宽度和布局'}
    onClick={() => onExpand?.(region.id)}>{spatial ? '展开空间' : '展开正文'}</button>
}

/** One host chrome for the existing runtime/navigation owner on each presentation surface. */
export function CourseNavigationControls({ canvasMode, onCanvasModeChange, navigation, beforeNavigate, resetPlayback, report, runTitle = '从当前位置试运行', children }: {
  canvasMode: 'edit' | 'run'
  onCanvasModeChange(mode: 'edit' | 'run'): void
  navigation?: TeacherControllerDisplayPort
  beforeNavigate?(): Promise<unknown>
  resetPlayback?(playing: boolean): Promise<void>
  report(message: string): void
  runTitle?: string
  children?: ReactNode
}) {
  const slots = useCourseNavigationToolbarSlot()
  const generating = slots?.generating === true
  const [, refresh] = useState(0), [busy, setBusy] = useState(false)
  useEffect(() => navigation?.subscribe(() => refresh(value => value + 1)), [navigation])
  const state = canvasMode === 'run' ? navigation?.read() : undefined
  const order = state?.lessonOrder
  const index = state?.locationId && order?.some((id, i) => id !== state.scenes[i]?.id) ? order.indexOf(state.locationId) : -1
  const stepTitle = (delta: -1 | 1) => {
    const label = delta < 0 ? '上一步' : '下一步'
    if (!order || index < 0 || state?.progress?.stepCount !== 1) return label
    const target = state.scenes.find(scene => scene.id === order[index + delta])
    return target ? `${label} · ${target.name}` : label
  }
  const perform = async (action: 'step.previous' | 'step.next' | 'scene.replay') => {
    if (busy) return
    setBusy(true)
    try {
      if (action === 'scene.replay' && resetPlayback) await resetPlayback(canvasMode === 'run')
      else {
        if (!generating && await beforeNavigate?.() === false) { report('当前编辑未能应用，请完成编辑后重试'); return }
        // A lesson veto already explains the missing task in the work itself.
        // A generic status would outlive that prompt even after a successful retry.
        if (!await navigation?.execute?.({ type: action }) && !order) report('当前不能完成导航')
      }
    } catch (error) { report(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const controls = <div className="canvas-mode-switch" role="group" aria-label="画布模式" data-testid="course-try-run-chrome">
    {generating ? <span role="status" className="canvas-mode-switch__generating" data-generation-readonly="true">生成中 · 只读预览</span> : <>
      <button type="button" disabled={busy} className={canvasMode === 'edit' ? 'canvas-mode-switch__active' : ''} aria-pressed={canvasMode === 'edit'} onClick={() => onCanvasModeChange('edit')}>编辑</button>
      <button type="button" disabled={busy} className={canvasMode === 'run' ? 'canvas-mode-switch__active' : ''} aria-pressed={canvasMode === 'run'} title={runTitle} onClick={() => onCanvasModeChange('run')}>试运行</button>
    </>}
    <button type="button" aria-label="上一步" title={stepTitle(-1)} data-testid="course-try-run-previous" disabled={busy || !navigation?.execute || navigation.canExecute?.({ type: 'step.previous' }) === false} onClick={() => { void perform('step.previous') }}><ChevronLeft size={16} /></button>
    {order && index >= 0 && <small title="按演示顺序翻页">演示 {index + 1}/{order.length}</small>}
    <button type="button" aria-label="下一步" title={stepTitle(1)} data-testid="course-try-run-next" disabled={busy || !navigation?.execute || navigation.canExecute?.({ type: 'step.next' }) === false} onClick={() => { void perform('step.next') }}><ChevronRight size={16} /></button>
    <button type="button" aria-label="回到初始画面" title="回到初始画面" disabled={busy || !(resetPlayback || navigation?.execute) || navigation?.canExecute?.({ type: 'scene.replay' }) === false} onClick={() => { void perform('scene.replay') }}><RotateCcw size={15} /></button>
    {children}
  </div>
  if (!slots) return controls
  const target = slots.target
  return target ? createPortal(controls, target) : null
}
