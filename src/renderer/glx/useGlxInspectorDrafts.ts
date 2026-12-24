import { useImperativeHandle, useReducer, useRef, useState, type Ref, type KeyboardEvent, type FormEvent } from 'react'
import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { rememberField, useGlxInspectorRecovery, type InspectorRecoveryOwner } from './useGlxInspectorRecovery'

type Operations = ProjectEditInput['operations']
type Block = ProjectData['canvas']['blocks'][number]
export interface Draft {
  key: string
  pageId: string
  blockId?: string
  selection?: string[]
  pages?: string[]
  label: string
  data: FormData
  unconfirmed?: boolean
  input?: { bindingKey: string; fields: Set<string>; restored?: boolean }
  recovered?: boolean
  prepare(data: FormData, project: ProjectData): Operations
  onSaved?(): void
  advance?(accepted: Operations): void
}

interface Props {
  recovery?: InspectorRecoveryOwner
  project: ProjectData
  onEdit(operations: Operations): Promise<void>
  onError(message: string): void
  onDirtyChange?(dirty: boolean): void
}
export interface GlxInspectorHandle { flush(): Promise<boolean> }

export const decimal = /^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i
export function readNumber(data: FormData, field: string) {
  const text = String(data.get(field) ?? '').trim()
  if (!decimal.test(text) || !Number.isFinite(Number(text)))
    throw new Error('数字尚未填完')
  return Number(text)
}

export function readRect(data: FormData) {
  const x = readNumber(data, 'x'), y = readNumber(data, 'y'), w = readNumber(data, 'w'), h = readNumber(data, 'h')
  if (w <= 0 || h <= 0) throw new Error('宽高必须大于零')
  return { x, y, w, h }
}

export function blockDraft(block: Block, kind: 'frame' | 'clip', data: FormData, editingPage = block.pageId): Draft {
  const { id, pageId, path } = block
  const frame = { ...block.frame }
  let clip = block.clip
  return {
    key: kind + ':' + id, pageId: editingPage, blockId: id, data,
    label: kind === 'frame' ? '位置与尺寸' : '播放片段',
    // If typing continued on the same block, the acknowledged value becomes
    // the baseline for the newer input. It must not look like an external edit.
    advance(accepted) {
      for (const op of accepted) {
        if (op.op === 'block.resize' && op.blockId === id) { frame.w = op.w; frame.h = op.h }
        if (op.op === 'block.move' && op.blockId === id) { frame.x = op.x; frame.y = op.y }
        if (op.op === 'block.trim' && op.blockId === id) clip = op.clip ?? undefined
      }
    },
    prepare(fields, project) {
      const current = project.canvas.blocks.find(b => b.id === id && b.pageId === pageId && b.path === path && blockOnPage(b, editingPage))
      if (!current) throw new Error('原对象已移除或更换，请核对后处理这份输入')
      if (current.locked || current.hidden) throw new Error('请先解锁或显示原对象')
      if (kind === 'clip') {
        const start = readNumber(fields, 'start')
        const end = fields.get('end') === '' ? undefined : readNumber(fields, 'end')
        if (start < 0 || (end !== undefined && end <= start)) throw new Error('入点不能为负，出点须晚于入点')
        if (current.clip?.start === start && current.clip.end === end) return []
        if (current.clip?.start !== clip?.start || current.clip?.end !== clip?.end)
          throw new Error('原片段已变更，请先核对')
        return [{ op: 'block.trim', blockId: id, clip: { start, end } }]
      }
      const next = readRect(fields)
      // Preserve changes on untouched axes. Never overwrite a concurrent edit to the same axis.
      for (const k of ['x', 'y', 'w', 'h'] as const) {
        if (next[k] === frame[k]) next[k] = current.frame[k]
        else if (current.frame[k] !== frame[k] && next[k] !== current.frame[k])
          throw new Error('原对象的同一项已变更，请核对后再处理')
      }
      const ops: Operations = []
      const { x, y, w, h } = next
      if (current.frame.x !== x || current.frame.y !== y) ops.push({ op: 'block.move', blockId: id, x, y })
      if (current.frame.w !== w || current.frame.h !== h) ops.push({ op: 'block.resize', blockId: id, w, h })
      return ops
    },
  }
}

/** Only unsubmitted fields live here. Original block IDs and baselines survive page changes. */
export function useGlxInspectorDrafts({ project, onEdit, onDirtyChange, onError, recovery }: Props, ref: Ref<GlxInspectorHandle>,
  onViewSaved: () => void) {
  const entries = useRef(new Map<string, Draft>())
  const composing = useRef<string | null>(null)
  const pending = useRef<Promise<boolean> | null>(null)
  const [busy, setBusy] = useState(false)
  const [, redraw] = useReducer(n => n + 1, 0)
  const drafts = entries.current
  function refresh() {
    onDirtyChange?.(drafts.size > 0)
    redraw()
  }
  const inputs = useGlxInspectorRecovery(recovery, drafts, project, refresh, onError)
  function changed() {
    refresh()
    inputs.current?.schedule()
  }
  function put(next: Draft) {
    const old = drafts.get(next.key)
    drafts.set(next.key, old?.recovered ? { ...next, input: old.input } :
      old ? { ...old, data: next.data, unconfirmed: false } : next)
    changed()
  }
  function discard(key: string) {
    if (composing.current === key) composing.current = null
    if (drafts.delete(key)) changed()
  }
  function issue(draft: Draft, reason: string) {
    const page = project.deck.pages.find(p => p.id === draft.pageId)
    const item = project.canvas.blocks.find(b => b.id === draft.blockId)
    return [page?.title, item?.path, draft.label, reason].filter(Boolean).join(' · ') + '。输入已保留。'
  }

  // A blur and a save/close request can arrive before React has re-rendered.
  // They must wait for the same host receipt, including a rejection.
  function write(operations: Operations, submitted: Draft[], after?: () => void, disable = true) {
    if (disable) setBusy(true)
    const run = async () => {
      try {
        if (operations.length) await onEdit(operations)
        for (const entry of submitted) {
          if (drafts.get(entry.key) === entry) {
            drafts.delete(entry.key)
            entry.onSaved?.()
            if (entry.key === 'view') onViewSaved()
          } else entry.advance?.(operations)
        }
        if (submitted.length) changed()
        after?.()
        return true
      } catch (e) {
        for (const entry of submitted) entry.unconfirmed = true
        onError(e instanceof Error ? e.message : String(e))
        return false
      }
    }
    pending.current = run().finally(() => {
      pending.current = null
      if (disable) setBusy(false)
    })
    return pending.current
  }
  function send(mode: 'leave' | 'flush' | 'apply', key?: string, after?: () => void, command?: Operations) {
    // An object-only action on B must neither commit nor be blocked by a
    // parked input on A. Document saves still prepare every pending field.
    const relevant = (draft: Draft) => !command || !draft.blockId || command.some(op =>
      !('blockId' in op) || !op.blockId || (draft.selection ?? [draft.blockId]).includes(op.blockId))
    const complete = (ok: boolean) => {
      if (ok && mode === 'flush' && [...drafts.values()].some(relevant)) {
        onError('提交期间检查器有新输入，已保留，请确认后重试。')
        return false
      }
      return ok
    }
    if (pending.current) return pending.current.then(complete)
    const operations: Operations = []
    const ready: Draft[] = []
    for (const d of drafts.values()) {
      if (key && key !== d.key || !relevant(d)) continue
      try {
        if (composing.current === d.key) throw new Error('请先完成输入法选字')
        const changes = d.prepare(d.data, project)
        if (changes.length && d.unconfirmed && mode !== 'apply') throw new Error('上次写入未确认，请核对后重新应用')
        operations.push(...changes)
        ready.push(d)
      } catch (e) {
        if (mode === 'leave') continue
        onError(issue(d, e instanceof Error ? e.message : String(e)))
        return Promise.resolve(false)
      }
    }
    // A command inside this panel doesn't blur it. Save its fields and the command in
    // one revision. Moving layers sends x/y too, so preserve the newly typed axes.
    if (command) for (const op of command) {
      if (op.op === 'block.move' || op.op === 'block.resize') {
        const last = operations.findLast(item => item.op === op.op && item.blockId === op.blockId)
        const frame = project.canvas.blocks.find(b => b.id === op.blockId)?.frame
        if (frame && op.op === 'block.move' && last?.op === op.op) {
          operations.push({ ...op, x: op.x === frame.x ? last.x : op.x, y: op.y === frame.y ? last.y : op.y })
          continue
        }
        if (frame && op.op === 'block.resize' && last?.op === op.op) {
          operations.push({ ...op, w: op.w === frame.w ? last.w : op.w, h: op.h === frame.h ? last.h : op.h })
          continue
        }
      }
      operations.push(op)
    }
    if (!ready.length && !command) return Promise.resolve(!drafts.size)
    return write(operations, ready, after, !!command || mode === 'apply' || ready.some(d => d.key === 'view')).then(complete)
  }
  useImperativeHandle(ref, () => ({ async flush() {
    const active = inputs.current
    if (active) await active.ready
    const ok = await send('flush')
    if (active) await active.persist()
    return ok
  } }))
  async function commit(operations: Operations, after?: () => void) {
    if (busy || !operations.length) return
    if (pending.current) return onError('正在应用上一笔修改，请稍后重试。')
    await send('flush', undefined, after, operations)
  }
  function bindForm(key: string, capture: (form: HTMLFormElement) => void, after?: (data: FormData) => void) {
    function captureField(event: FormEvent<HTMLFormElement> | KeyboardEvent<HTMLFormElement>) {
      capture(event.currentTarget)
      const field = event.target, draft = drafts.get(key)
      if (recovery && draft && field instanceof HTMLInputElement && field.getAttribute('role') === 'spinbutton')
        rememberField(draft, field.name, project, recovery)
    }
    return {
      noValidate: true,
      onKeyDownCapture: (event: KeyboardEvent<HTMLFormElement>) => {
        const input = event.target
        if (event.nativeEvent.isComposing || !(input instanceof HTMLInputElement) ||
          input.type !== 'text' || input.getAttribute('role') !== 'spinbutton' ||
          (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !decimal.test(input.value)) return
        event.preventDefault()
        const value = Number(input.value) + (event.key === 'ArrowUp' ? 1 : -1)
        input.value = String(input.min ? Math.max(Number(input.min), value) : value)
        captureField(event)
      },
      onChange: captureField,
      onCompositionStart: (event: FormEvent<HTMLFormElement>) => {
        composing.current = key
        captureField(event)
      },
      onCompositionEnd: (event: FormEvent<HTMLFormElement>) => {
        composing.current = null
        captureField(event)
      },
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        capture(event.currentTarget)
        const data = drafts.get(key)?.data
        void send('apply', key, data && after ? () => after(data) : undefined)
      },
    }
  }

  return { drafts, put, discard, send, busy, commit, bindForm }
}
export type InspectorForms = ReturnType<typeof useGlxInspectorDrafts>
