import { useReducer, useRef, useState } from 'react'
import { decimal } from './useGlxInspectorDrafts'

type TimingDraft<T> = { text: string; context: T; unconfirmed?: boolean }

// HTML and placement actions use different sources, but the same numeric
// draft and save semantics. Dragging a track submits only on release.
export function useBehaviorTiming<T>(context: T, seconds: number | undefined, current: (baseline: T) => boolean,
  write: (seconds: number) => void | Promise<void>, setError: (message: string) => void, onDirtyChange?: (dirty: boolean) => void) {
  const draft = useRef<TimingDraft<T> | null>(null)
  const composing = useRef(false)
  const pending = useRef<Promise<boolean> | null>(null)
  const [busy, setBusy] = useState(false)
  const [, redraw] = useReducer(n => n + 1, 0)
  const text = draft.current?.text ?? String(seconds ?? '')
  function record(value: TimingDraft<T> | null) {
    const changed = !!draft.current !== !!value
    draft.current = value
    if (changed) onDirtyChange?.(!!value)
    redraw()
  }
  function typeSeconds(text: string) {
    if (busy || (seconds === undefined && !draft.current)) return
    setError('')
    const base = draft.current?.context ?? context
    record(!composing.current && text === String(seconds) && current(base) ? null : { context: base, text })
  }
  // Enter, blur, save and close all wait on the same source commit. A lost
  // receipt must not turn into a second write when the editor loses focus.
  function update(action: () => void | Promise<void>, submitted?: TimingDraft<T>) {
    if (pending.current) return pending.current
    setError('')
    setBusy(true)
    pending.current = Promise.resolve().then(action).then(() => {
      if (submitted && draft.current === submitted) record(null)
      return !draft.current
    }, e => {
      if (submitted) submitted.unconfirmed = true
      setError((e instanceof Error ? e.message : '互动未写入。') + (submitted ? ' 输入已保留，回车重试或 Esc 取消。' : ''))
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    return pending.current
  }
  function flush(explicit = false): Promise<boolean> {
    if (pending.current) return pending.current
    const item = draft.current
    if (!item) return Promise.resolve(true)
    const value = item.text.trim()
    if (composing.current) setError('请先完成输入法选字。')
    else if (!current(item.context) || seconds === undefined) setError('原件或选择已变化。输入已保留，按 Esc 取消。')
    else if (!decimal.test(value) || !Number.isFinite(Number(value)) || Number(value) < 0)
      setError('请填完非负秒数，或按 Esc 取消。')
    else if (item.unconfirmed && !explicit) return Promise.resolve(false)
    else if (Number(value) === seconds) {
      record(null)
      setError('')
      return Promise.resolve(true)
    } else return update(() => write(Number(value)), item)
    return Promise.resolve(false)
  }
  const field = (label: string, disabled?: boolean) => <input type="text" role="spinbutton" inputMode="decimal" aria-label={label}
    aria-valuemin={0} aria-valuenow={decimal.test(text) && Number.isFinite(+text) ? +text : undefined}
    value={text} readOnly={busy} disabled={disabled}
    onChange={e => typeSeconds(e.currentTarget.value)}
    onCompositionStart={e => { composing.current = true; typeSeconds(e.currentTarget.value) }}
    onCompositionEnd={e => { composing.current = false; typeSeconds(e.currentTarget.value) }}
    onKeyDown={e => {
      if (busy || composing.current || e.nativeEvent.isComposing) return
      if (e.key === 'Escape') { e.stopPropagation(); record(null); setError('') }
      if (e.key === 'Enter') { e.preventDefault(); void flush(true) }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && decimal.test(text)) {
        e.preventDefault()
        typeSeconds(String(Math.max(0, Math.round((Number(text) + (e.key === 'ArrowUp' ? .05 : -.05)) * 1e6) / 1e6)))
      }
    }}
    onBlur={() => void flush()} />
  return { draft, busy, pending, composing, text, typeSeconds, update, flush, field }
}
