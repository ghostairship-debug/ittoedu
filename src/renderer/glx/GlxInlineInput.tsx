import { useLayoutEffect, useRef } from 'react'
import type { EditorHit, Field } from './glxSourceEditing'
import type { InlinePlacement } from './glxInlineTarget'

export type InlineDraft = {
  placement: InlinePlacement; hit: EditorHit; field: Field
  value: string; composing: boolean; blurred?: boolean
}

export function GlxInlineInput({ draft, busy, detached, onDirty, onSubmit, onCancel }: {
  draft: InlineDraft; busy: boolean; detached: boolean
  onDirty: (dirty: boolean) => void; onSubmit: () => void; onCancel: () => void
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  const { hit, placement } = draft, run = hit.inline, rect = run ?? hit.rect
  const line = run?.lineHeight || rect.height || 20
  const height = Math.max(line, rect.height)
  useLayoutEffect(() => {
    const el = area.current!
    el.focus({ preventScroll: true })
    const offset = Math.min(run?.offset ?? el.value.length, el.value.length)
    const word = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(el.value)
      .containing(Math.min(offset, el.value.length - 1))
    if (word?.isWordLike) el.setSelectionRange(word.index, word.index + word.segment.length)
    else el.setSelectionRange(offset, offset)
  }, [draft])
  function update(el: HTMLTextAreaElement) {
    draft.value = el.value
    onDirty(draft.value !== draft.field.value || draft.composing)
  }
  return <textarea className="glx-inline-input" data-detached={detached} ref={area}
    aria-label="原位编辑文字" title="Enter 确认，Shift+Enter 换行，Esc 取消"
    defaultValue={draft.value} readOnly={busy} spellCheck={false} rows={1}
    style={detached ? undefined : {
      left: placement.left + rect.x, top: placement.top + rect.y - (height - rect.height) / 2,
      width: Math.max(rect.width + 3, 24), minHeight: height + 1,
      font: run?.font, color: run?.color, backgroundColor: run?.background === 'transparent' ? undefined : run?.background,
      letterSpacing: run?.letterSpacing, lineHeight: line + 'px',
    }}
    onInput={event => update(event.currentTarget)}
    onCompositionStart={() => { draft.composing = true; onDirty(true) }}
    onCompositionEnd={event => {
      draft.composing = false
      update(event.currentTarget)
      if (draft.blurred) { draft.blurred = false; queueMicrotask(onSubmit) }
    }}
    onBlur={() => {
      if (busy) return
      if (draft.composing) draft.blurred = true
      else onSubmit()
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || draft.composing || event.nativeEvent.keyCode === 229 || busy) return
      if (event.key === 'Escape') { event.preventDefault(); onCancel() }
      else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onSubmit() }
    }} />
}
