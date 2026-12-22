import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { editorHit, elementAt, fieldAt, formulaFields, listFieldsAt, type EditorHit } from './glxSourceEditing'

export type GlxInlineHit = { path: string; blockId?: string; revision: number; hit: EditorHit }
export type InlinePlacement = {
  frame: HTMLIFrameElement; host: HTMLElement; source: string; revision: number
  path: string; blockId?: string; x: number; y: number
  left: number; top: number; sx: number; sy: number
}

export function inlinePlacement(viewport: HTMLElement, blockId: string | undefined,
  point: { clientX: number; clientY: number }, path: string, source: string, revision: number): InlinePlacement | undefined {
  const container = blockId ? '.glx-surface-block[data-block-id="' + CSS.escape(blockId) + '"]' : '.glx-surface-page'
  const frame = viewport.querySelector<HTMLIFrameElement>(container + ' > .glx-surface-original iframe.glx-frame')
  const host = frame?.closest<HTMLElement>('.glx-surface-page')
  if (!frame || !host) return
  const rect = frame.getBoundingClientRect(), page = host.getBoundingClientRect()
  if (!rect.width || !rect.height || !frame.clientWidth || !frame.clientHeight) return
  const sx = rect.width / frame.clientWidth, sy = rect.height / frame.clientHeight
  const x = (point.clientX - rect.left) / rect.width, y = (point.clientY - rect.top) / rect.height
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return
  return { frame, host, path, source, revision, blockId, x, y, sx, sy,
    left: (rect.left - page.left) / sx, top: (rect.top - page.top) / sy }
}

export function canWriteFrame(frame: HTMLIFrameElement) {
  return frame.isConnected && frame.contentWindow && !frame.closest('[hidden], [data-awaiting=true]') &&
    frame.dataset.stale !== 'true' && frame.dataset.syncing !== 'true'
}

let serial = 0
export function requestInlineHit({ frame, x, y }: InlinePlacement, signal: AbortSignal, verify?: number) {
  const target = frame.contentWindow, request = --serial
  return new Promise<EditorHit | undefined>((resolve, reject) => {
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
      const result = editorHit.safeParse(event.data)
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
    target.postMessage({ type: 'glx.edit.activate', request, x, y, verify }, '*')
  })
}

export function blankHit(frame: HTMLIFrameElement, hit: EditorHit) {
  if (hit.modal || hit.text || hit.latex) return false
  const tag = hit.box.at(-1)?.name
  return tag === 'html' || tag === 'body' || (['div', 'section', 'main', 'article'].includes(tag ?? '') &&
    hit.rect.width >= frame.clientWidth - 1 && hit.rect.height >= frame.clientHeight - 1)
}

export function inlineField(source: string, hit: EditorHit) {
  if (!hit.text || hit.latex !== undefined) return
  const row = listFieldsAt(source, hit)
  if (row) return row.text
  const tree = inspectHtmlSource(source)
  // A rendered data row can change places without changing its text or DOM shape.
  // For static markup, also check the key instead of matching by sibling index.
  if (hit.list && !hit.origin) {
    const host = hit.path.findIndex(s => s.id === hit.list!.host)
    const item = host >= 0 ? elementAt(tree, hit.path.slice(0, host + 2)) : undefined
    if (item?.attributes['data-' + hit.list.attribute] !== hit.list.key) return
  }
  return fieldAt(source, tree, hit, formulaFields(source))
}
