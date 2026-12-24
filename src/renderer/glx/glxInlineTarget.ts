import { z } from 'zod'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { readerWorkbookField } from '../../shared/html/readerWorkbook'
import { editorHit, elementAt, externalTextField, fieldAt, formulaFields, listFieldsAt, observedField, liveTextField,
  type EditorHit, type EffectiveText } from './glxSourceEditing'
import { surfaceLocalPoint } from './glxSurfaceGeometry'

export type GlxInlineHit = { path: string; blockId?: string; revision: number; hit: EditorHit
  confirmedField?: { path: string; from: number; to: number; record?: string; key?: string }
  hint?: string; spot?: { x: number; y: number } }
export type InlinePlacement = {
  frame: HTMLIFrameElement; host: HTMLElement; source: string; revision: number
  path: string; pageId?: string; blockId?: string; x: number; y: number
  left: number; top: number; sx: number; sy: number; candidate?: number
}

export function inlinePlacement(viewport: HTMLElement, blockId: string | undefined,
  point: { clientX: number; clientY: number }, path: string, source: string, revision: number): InlinePlacement | undefined {
  const container = blockId ? '.glx-surface-block[data-block-id="' + CSS.escape(blockId) + '"]' : '.glx-surface-page'
  const frame = viewport.querySelector<HTMLIFrameElement>(container + ' > .glx-surface-original iframe.glx-frame')
  const host = frame?.closest<HTMLElement>('.glx-live-host, .glx-surface-page')
  if (!frame || !host) return
  const rect = frame.getBoundingClientRect(), page = host.getBoundingClientRect()
  if (!rect.width || !rect.height || !frame.clientWidth || !frame.clientHeight) return
  const sx = rect.width / frame.clientWidth, sy = rect.height / frame.clientHeight
  const { x, y } = surfaceLocalPoint(frame, point)
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return
  return { frame, host, path, source, revision, blockId, x, y, sx, sy,
    left: (rect.left - page.left) / sx, top: (rect.top - page.top) / sy }
}

export function canWriteFrame(frame: HTMLIFrameElement) {
  return frame.isConnected && frame.contentWindow && !frame.closest('[hidden], [data-awaiting=true]') &&
    frame.dataset.stale !== 'true' && frame.dataset.syncing !== 'true'
}

let serial = 0
export function scrollOriginal({ frame, x, y }: InlinePlacement, event: WheelEvent, fallback?: () => void) {
  const { deltaX, deltaY, deltaMode } = event
  const target = frame.contentWindow, request = --serial
  if (fallback) {
    const timer = window.setTimeout(() => window.removeEventListener('message', reply), 1000)
    function reply(message: MessageEvent) {
      if (message.source !== target || message.data?.type !== 'glx.edit.scrolled' || message.data.request !== request) return
      window.clearTimeout(timer)
      window.removeEventListener('message', reply)
      if (message.data.moved === false && canWriteFrame(frame)) fallback?.()
    }
    window.addEventListener('message', reply)
  }
  target?.postMessage({ type: 'glx.edit.scroll', request, x, y, deltaX, deltaY, deltaMode }, '*')
}

export function requestInlineHit({ frame, x, y, candidate }: Pick<InlinePlacement, 'frame' | 'x' | 'y' | 'candidate'>,
  signal: AbortSignal, verify?: number, hover?: boolean, address?: EditorHit['path'], reveal?:boolean) {
  return observeFrame(frame, signal, { type: 'glx.edit.activate', x, y, verify, hover, candidate, address, reveal }, editorHit)
}

const inlineBox = z.object({ type: z.literal('glx.edit.box.result'),
  hits: z.array(z.object({ x: z.number(), y: z.number(), hit: editorHit, field: z.boolean().optional() })) })

export function requestInlineBox(p: InlinePlacement, rect: EditorHit['rect'], signal: AbortSignal) {
  return observeFrame(p.frame, signal, { type: 'glx.edit.box', left: rect.x, top: rect.y,
    right: rect.x + rect.width, bottom: rect.y + rect.height }, inlineBox)
}

function observeFrame<T>(frame: HTMLIFrameElement, signal: AbortSignal, message: object, schema: z.ZodType<T>) {
  const target = frame.contentWindow, request = --serial
  return new Promise<T | undefined>((resolve, reject) => {
    const stop = () => {
      window.clearTimeout(timer)
      window.removeEventListener('message', receive)
      signal.removeEventListener('abort', cancel)
      frame.removeEventListener('load', cancel)
    }
    function cancel() {
      stop()
      reject(new Error('画面已变化，请重新选择要修改的位置。'))
    }
    function receive(event: MessageEvent) {
      if (event.source !== target || event.data?.request !== request) return
      if (target !== frame.contentWindow || !canWriteFrame(frame)) return cancel()
      if (event.data.type === 'glx.edit.miss') { stop(); resolve(undefined); return }
      const result = schema.safeParse(event.data)
      if (result.success) { stop(); resolve(result.data) }
    }
    const timer = window.setTimeout(() => {
      stop()
      reject(new Error('暂时无法定位画面中的内容，请稍后重试。'))
    }, 1500)
    if (signal.aborted || !target || !canWriteFrame(frame)) return cancel()
    frame.addEventListener('load', cancel)
    signal.addEventListener('abort', cancel)
    window.addEventListener('message', receive)
    target.postMessage({ ...message, request }, '*')
  })
}

// Reacquire a moved object from the live frame after its source patch has been
// acknowledged. Never use the old rectangle to author the next operation.
export function restoreInlineSelection(p: InlinePlacement, before: EditorHit, signal: AbortSignal, select: (hit: EditorHit) => void,
  textChanged = false) {
  const observer = new MutationObserver(check)
  function check() {
    if (signal.aborted || !p.host.isConnected) return observer.disconnect()
    // Changed dependencies replace an unstarted frame. Only follow a frame in
    // this same original, then recheck the record and value with the caller.
    if ((before.observedText || before.programWrite || before.jsxSite || textChanged && before.live) && !p.frame.isConnected) {
      const frame = p.host.querySelector<HTMLIFrameElement>('iframe.glx-frame')
      if (!frame) return
      p.frame = frame
    }
    if (!p.frame.isConnected || p.frame.dataset.stale === 'true') return observer.disconnect()
    if (!canWriteFrame(p.frame) || p.frame.dataset.editRevision !== String(p.revision)) return
    // Restoring the toolbar can re-index an entire program. Let the new
    // text paint and the save settle first. An explicit new pick still
    // runs immediately and cancels this optional restoration.
    if (textChanged && p.host.dataset.savingInline === 'true') return
    observer.disconnect()
    // A shorter label can move entirely away from the original pointer.
    // Read its current box by path, without scrolling, clicking or navigating.
    const address = textChanged && before.live?.isolated ? before.path : undefined
    void requestInlineHit(address ? { ...p, candidate: undefined } : p, signal, undefined, false, address).then(hit => {
      if (signal.aborted || !hit || JSON.stringify(hit.box) !== JSON.stringify(before.box) || hit.list?.key !== before.list?.key) return
      if (address && hit.inline) {
        p.x = (hit.inline.x + hit.inline.width / 2) / p.frame.clientWidth
        p.y = (hit.inline.y + hit.inline.height / 2) / p.frame.clientHeight
      }
      select(hit)
    }).catch(() => { /* Selection is optional. A successful edit must never be retried here. */ })
  }
  observer.observe(p.host, { subtree: true, childList: true, attributes: true,
    attributeFilter: ['data-awaiting', 'data-syncing', 'data-stale', 'data-edit-revision', 'data-saving-inline'] })
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  check()
}

export function blankHit(frame: HTMLIFrameElement, hit: EditorHit) {
  if (hit.modal || hit.text || hit.latex || hit.coverage) return false
  const tag = hit.box.at(-1)?.name
  return tag === 'html' || tag === 'body' || (['div', 'section', 'main', 'article'].includes(tag ?? '') &&
    hit.rect.width >= frame.clientWidth - 1 && hit.rect.height >= frame.clientHeight - 1)
}

export function canPickRecord(hit: EditorHit) {
  return hit.staticRun === undefined && !hit.observedText?.invalid && (!hit.observedText || hit.observedText.shared)
}

export function effectiveTextField(path: string, source: string, files: Record<string, string | Uint8Array>,
  hit: EditorHit): EffectiveText {
  const external = externalTextField(path, source, files, hit)
  // A matching authored placeholder can be hidden by a runtime write,
  // including a write of exactly the same text. Never edit that placeholder.
  if (external) return external
  const field = inlineField(source, hit, files)
  return { path, field, ...field?.program }
}

// Selection, confirmation and commit inspect the same source. Retain only
// immutable syntax for that project snapshot, never a previous hit or value.
const inspected = new WeakMap<object, { source: string; tree: ReturnType<typeof inspectHtmlSource>; formulas: ReturnType<typeof formulaFields> }>()
export function inlineField(source: string, hit: EditorHit, files?: Record<string, string | Uint8Array>) {
  if (!hit.text || hit.latex !== undefined) return
  if (hit.live?.workbookCell && hit.text === hit.live.text) {
    const cell = readerWorkbookField(source, hit.live)
    if (cell) return cell
  }
  const row = listFieldsAt(source, hit)
  if (row?.text) return row.text
  if (hit.observedText) return observedField(source, hit) ?? liveTextField(source, hit)
  if (hit.staticRun === false || row) return liveTextField(source, hit)
  let analysis = files && inspected.get(files)
  if (!analysis || analysis.source !== source) {
    analysis = { source, tree: inspectHtmlSource(source), formulas: formulaFields(source) }
    if (files) inspected.set(files, analysis)
  }
  const { tree, formulas } = analysis
  // A rendered data row can change places without changing its text or DOM shape.
  // For static markup, also check the key instead of matching by sibling index.
  if (hit.list && !hit.origin) {
    const host = hit.path.findIndex(s => s.id === hit.list!.host)
    const item = host >= 0 ? elementAt(tree, hit.path.slice(0, host + 2)) : undefined
    if (item?.attributes['data-' + hit.list.attribute] !== hit.list.key) return liveTextField(source, hit)
  }
  return fieldAt(source, tree, hit, formulas)
}
