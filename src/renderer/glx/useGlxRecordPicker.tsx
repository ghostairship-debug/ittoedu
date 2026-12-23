import { DismissibleError } from '../ui/DismissibleError'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { SelectionQuickBar } from '../editing/quickbar/SelectionQuickBar'
import { inlineCommitTarget } from './glxInlineEdit'
import type { GlxInlineHit, InlinePlacement } from './glxInlineTarget'
import type { EditorHit } from './glxSourceEditing'
import type { GlxSurfaceProps } from './GlxSurface'
import { currentRecord, editRecord, recordChoices, type RecordChoice } from './glxRecordChoices'
import './glxRecordPicker.css'

type Options = {
  active: boolean; readOnly?: boolean; pageId?: string; revision?: number; project?: ProjectData
  onCommit(path: string, source: string, revision: number, placement: ReturnType<typeof inlineCommitTarget>): Promise<void>
  onDirtyChange(dirty: boolean): void; onError(message: string): void
  onOpen: GlxSurfaceProps['onOpen']; onAsk?(target: GlxInlineHit): void
  onLocateSource?(path: string, range: { from: number; to: number }, blockId?: string): void
}
type Session = {
  placement: InlinePlacement; hit: EditorHit; issue?: string
  files: ProjectData['files']; initial: ReturnType<typeof recordChoices>
}
type Draft = { session: Session; selected?: RecordChoice; base?: string; value: string; composing?: boolean; error?: string }
const modified = (draft: Draft) => !!draft.composing || !!draft.selected && draft.value !== draft.selected.value
const changed = '原稿中的记录或文字已变化。请核对新内容并重新选择，输入已保留。'

export function useGlxRecordPicker(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const current = useRef<Draft | null>(null), pending = useRef<Promise<boolean> | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null), [busy, setBusy] = useState(false)
  const update = useCallback((next: Draft | null) => {
    current.current = next
    setDraft(next)
    latest.current.onDirtyChange(!!next && modified(next))
  }, [])
  const close = useCallback(() => { if (!pending.current) update(null) }, [update])
  function open(placement: InlinePlacement, hit: EditorHit, issue?: string) {
    const files = latest.current.project?.files
    if (!files || !hit.text) return latest.current.onError(issue || '请重新选中文字。')
    const initial = recordChoices(placement.path, files, hit)
    update({ session: { placement, hit, files, initial, issue }, value: '' })
  }
  const flush = useCallback(() => {
    if (pending.current) return pending.current
    const edit = current.current
    if (!edit) return
    if (edit.composing) { latest.current.onError('请先完成输入法选字。'); return Promise.resolve(false) }
    if (!modified(edit)) { update(null); return Promise.resolve(true) }
    setBusy(true)
    const result = Promise.resolve().then(async () => {
      const { project, revision, onCommit } = latest.current
      const { selected, base, value, session: { placement, hit } } = edit
      const target = inlineCommitTarget(placement, latest.current)
      if (!project || revision === undefined || !selected || base === undefined) throw new Error(changed)
      const next = editRecord(placement.path, project.files, hit, selected, base, value)
      if (next === undefined) throw new Error(changed)
      await onCommit(selected.path, next, revision, target)
      update(null)
      return true
    }).catch(error => {
      update({ ...edit, error: error instanceof Error ? error.message : '未提交，输入已保留。' })
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    pending.current = result
    return result
  }, [update])
  return { open, close, flush, editing: !!draft, overlay: options.active && draft &&
    <RecordPanel draft={draft} options={options} busy={busy} update={update} close={close} submit={() => void flush()} /> }
}

function RecordPanel({ draft, options, busy, update, close, submit }: {
  draft: Draft; options: Options; busy: boolean; update(next: Draft): void; close(): void; submit(): void
}) {
  const { session, selected, value, base } = draft
  const { placement: p, hit, initial, issue } = session
  const { project, onAsk, onOpen, onLocateSource, revision } = options
  const files = project?.files
  const view = useMemo(() => {
    if (!files) return { choices: [] }
    if (files === session.files && (!selected || initial.choices.includes(selected))) return initial
    return recordChoices(p.path, files, hit, selected ? [...initial.choices, selected] : initial.choices)
  }, [files, session, initial, p, hit, selected])
  const fresh = selected && currentRecord(view.choices, selected)
  const conflict = selected && (!fresh || fresh.value !== selected.value || selected.positional && files?.[selected.path] !== base)
  const confirmed = conflict ? undefined : fresh
  const dirty = modified(draft)
  const input = useRef<HTMLTextAreaElement>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const [box, measure] = useState<DOMRect>()
  useLayoutEffect(() => {
    const refresh = () => measure(anchor.current?.getBoundingClientRect())
    refresh()
    window.addEventListener('resize', refresh)
    window.addEventListener('scroll', refresh, true)
    return () => {
      window.removeEventListener('resize', refresh)
      window.removeEventListener('scroll', refresh, true)
    }
  }, [session])
  useLayoutEffect(() => { if (selected) input.current?.focus() }, [selected])
  useLayoutEffect(() => {
    if (busy) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [busy, close])
  function choose(choice: RecordChoice) {
    const source = files?.[choice.path]
    if (typeof source !== 'string') return
    update({ session, selected: choice, base: source, value: dirty ? value : choice.value })
  }
  function locate() {
    const target = confirmed ?? view.location
    close()
    if (target && onLocateSource) onLocateSource(target.path, { from: target.from, to: target.to }, p.blockId)
    else onOpen(p.path, { x: p.x, y: p.y, blockId: p.blockId, width: p.frame.clientWidth, height: p.frame.clientHeight })
  }
  function ask() {
    if (!onAsk || revision === undefined) return
    const hint = confirmed ? [confirmed.path, confirmed.name, confirmed.title, confirmed.key, confirmed.value, confirmed.context]
      : [p.path, '画面文字，未确认来源', hit.text]
    onAsk({ path: p.path, blockId: p.blockId, revision, hit, hint: hint.filter(Boolean).join(' · ').slice(0, 380),
      confirmedField: confirmed && { path: confirmed.path, from: confirmed.from, to: confirmed.to,
        record: confirmed.id, key: confirmed.key } })
    close()
  }
  const rect = hit.inline ?? hit.rect
  return <>
    {createPortal(<div className="glx-inline-outline" ref={anchor} style={{ left: p.left + rect.x, top: p.top + rect.y,
      width: rect.width, height: rect.height }} />, p.host)}
    <SelectionQuickBar label="动态文字" anchor={box ?? null}
      bounds={{ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }}>
      <section className="glx-record-picker" role="dialog" aria-label="选择记录和字段">
        <header><strong>{view.choices.length ? '选择要修改的记录和字段' : '查看文字来源'}</strong>
          <button type="button" disabled={busy} onClick={close}>取消</button></header>
        {(!view.choices.length || view.choices.some(c => c.value.trim() !== hit.text?.trim())) &&
          <div className="glx-record-quote">画面原句　{hit.text}</div>}
        {issue ? <small>{issue}</small> : !view.choices.length && <small>无法确定可单独修改的字段。</small>}
        {view.choices.length > 0 && <div className="glx-record-list">
          {view.choices.map(choice => <button type="button" key={choice.identity}
            disabled={busy || draft.composing || dirty && selected?.identity !== choice.identity}
            aria-pressed={choice === confirmed} onClick={() => choose(choice)}>
            <strong>{choice.title} · {choice.key}</strong>
            <small>{choice.path} · {choice.name} · 第 {choice.index + 1} 项</small>
            <span>{choice.value}</span>
            {choice.context && <small>{choice.context}</small>}
          </button>)}
        </div>}
        {conflict ? <div role="alert">{changed}<div>原先选中的是“{selected.value}”</div></div>
          : <DismissibleError message={draft.error} onDismiss={() => update({ ...draft, error: undefined })} />}
        {selected && <label>{selected.title} · {selected.key}
          <textarea aria-label="编辑所选字段" rows={3} value={value} disabled={busy || options.readOnly}
            onChange={event => update({ ...draft, value: event.target.value, error: undefined })}
            onCompositionStart={() => update({ ...draft, composing: true })}
            onCompositionEnd={e => update({ ...draft, composing: false, value: e.currentTarget.value })}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !conflict) {
                e.preventDefault(); submit()
              }
            }} ref={input} /></label>}
        <footer>
          <button type="button" disabled={busy || dirty} onClick={locate}>定位源码</button>
          {onAsk && <button type="button" disabled={busy || dirty || revision === undefined} onClick={ask}>引用到 AI</button>}
          {selected && <button type="button" className="glx-record-apply" disabled={busy || !dirty || conflict || draft.composing || options.readOnly}
            onClick={submit}>应用修改</button>}
        </footer>
      </section>
    </SelectionQuickBar>
  </>
}
