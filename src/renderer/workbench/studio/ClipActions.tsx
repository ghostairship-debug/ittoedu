import { MessageSquarePlus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { StudioObjectAi, studioSelectionSnapshot } from './StudioObjectAi'
import type { MediaEditContext } from '../../editing/media/MediaEditContext'
import { trimClip } from './storyboardStorage'
import type { readVtt } from './storyboardCaptions'
import './clipActions.css'

/** Draft steps end at the GLX write. The enclosing document owns every step after that. */
export function useClipHistory<T>() {
  const [draft, setDraft] = useState<T>()
  type Stacks = { undo: (T | undefined)[]; redo: (T | undefined)[] }
  const { current: steps } = useRef<Stacks & { field?: Stacks & { name: string } }>({ undo: [], redo: [] })
  function reset(next?: T) {
    steps.undo = []; steps.redo = []; steps.field = undefined
    setDraft(next)
  }
  function record(next: T, field?: string) {
    if (!field || steps.field?.name !== field) {
      // Esc can cancel a focused edit without consuming a prior undo or redo.
      steps.field = field ? { name: field, undo: steps.undo, redo: steps.redo } : undefined
      steps.undo = [...steps.undo.slice(-24), draft]
      steps.redo = []
    }
    setDraft(next)
  }
  function cancelField(name: string) {
    if (steps.field?.name !== name) return
    const previous = steps.undo.at(-1)
    steps.undo = steps.field.undo
    steps.redo = steps.field.redo
    steps.field = undefined
    setDraft(previous)
    return { draft: previous }
  }
  function undo(redo: boolean) {
    const source = redo ? steps.redo : steps.undo, target = redo ? steps.undo : steps.redo
    if (!source.length) return draft
    target.push(draft)
    steps.field = undefined
    const next = source.pop()
    setDraft(next)
    return next
  }
  return { draft, record, reset, undo, cancelField, endField: () => { steps.field = undefined },
    canUndo: !!steps.undo.length, canRedo: !!steps.redo.length }
}

type Track = ReturnType<typeof readVtt>
type Clip = { start: number; end?: number; offset?: number; rate?: number; volume?: number; muted?: boolean }
type Props = {
  evidence?: MediaEditContext['capture']
  assistant?: boolean
  scope: string; name: string; duration?: number; clip: Clip; disabled?: boolean
  track?: Track; edits: Record<number, string>; selected?: number; deselect(): void
  onInsert?(snapshot: string): void | Promise<void>
  reopen?(): void
  onError(reason: unknown): void
  apply(patch: Partial<Clip>): void
  setCaption(index: number, raw: string): void
  removeCaption(index: number): void
}

export function ClipActions({ scope, name, duration, clip, disabled, track, edits, selected, deselect, evidence, assistant,
  onInsert, reopen, onError, apply, setCaption, removeCaption }: Props) {
  const index = selected !== undefined && track?.cues[selected] ? selected : undefined
  const cue = index !== undefined ? track!.cues[index] : undefined
  const values: Record<string, number | string | boolean> = {}
  const offset = clip.offset ?? 0
  if (cue) values.caption = edits[index!] ?? track!.parts[index!].raw
  else {
    for (const [key, value] of Object.entries(clip)) if (value !== undefined) values[key] = value
    if (clip.end == null && duration) values.end = duration
  }
  const first = index ?? track?.cues.findIndex(c => c.end + offset > clip.start) ?? -1
  const nearby = first < 0 ? [] : track!.cues.slice(Math.max(0, first - 1), first + 2).map((c, i) => {
    const n = Math.max(0, first - 1) + i
    return { start: c.start + offset, end: c.end + offset, text: (edits[n] ?? c.text).slice(0, 160) }
  })
  const label = cue ? '当前字幕' : '音视频片段'
  const item = { id: cue ? 'cue-' + index : 'range', label: cue ? '第 ' + (index! + 1) + ' 条字幕' : name,
    values, context: { name, duration, nearby, ...(cue && { clip, start: cue.start + offset, end: cue.end + offset }) } }
  const selection = { scope, label, items: [item] }
  const insert = async () => {
    try { await onInsert?.(studioSelectionSnapshot(selection)) } catch (reason) { onError(reason) }
  }
  return <div className="clip-actions" role="group" aria-label={label + '操作'}>
    <div>
      <strong>{cue ? item.label : '当前片段'}</strong>
      {onInsert && <button type="button" disabled={disabled} title="仅引用片段信息、时间码和字幕，不发送音视频" onClick={() => void insert()}>
        <MessageSquarePlus size={14} aria-hidden="true" />加入对话</button>}
      {!assistant && <StudioObjectAi tool="storyboard" selectionReference={false} reopenClip={reopen} {...selection} evidence={evidence}
        disabled={disabled || (!cue && !duration)}
        hint={cue ? '只修改当前字幕 caption。保留 WebVTT 行内标记。' :
          'start 和 end 是原片入点和出点（秒）。offset 为字幕整体偏移（秒）。rate 为播放倍速 0.25 至 4，volume 为音量 0 至 1。仅修改已有字段。'}
        apply={([{ patch }]) => {
          if (index !== undefined) {
            const text = String(patch.caption)
            track!.edit({ [index]: text })
            setCaption(index, text)
            return
          }
          const next = { ...clip, ...patch } as Clip
          trimClip({ duration: duration!, trimStart: next.start, trimEnd: next.end ?? duration!,
            rate: next.rate, volume: next.volume, muted: next.muted })
          apply(patch)
        }} />}
      {index !== undefined && <>
        <button type="button" disabled={disabled} onClick={() => removeCaption(index)}>
          <Trash2 size={14} aria-hidden="true" />删除此句</button>
        <button type="button" onClick={deselect}>返回片段</button>
      </>}
    </div>
    {!assistant && !evidence && <small>仅引用片段信息、时间码和字幕，不发送音视频。</small>}
  </div>
}
