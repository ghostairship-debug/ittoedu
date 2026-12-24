import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { InnerAction, InnerItem } from '../../../shared/html/preview/htmlInnerPages'

const kinds = ['program', 'reveal', 'tab', 'menu', 'slide', 'heading', 'segment']
function request(frame: HTMLIFrameElement, command: InnerAction) {
  return new Promise<unknown>(resolve => {
    const { port1, port2 } = new MessageChannel()
    const timer = window.setTimeout(() => finish(false), 2200)
    function finish(value: unknown) {
      clearTimeout(timer)
      port1.close()
      resolve(value)
    }
    port1.onmessage = event => finish(event.data)
    frame.contentWindow!.postMessage(command, { targetOrigin: '*', transfer: [port2] })
  })
}

export function useHtmlInnerPages(frame: RefObject<HTMLIFrameElement | null>, loadId: string,
  enabled: boolean, revision: number, report: (message: string) => void) {
  const [list, show] = useState<{ loadId: string; items: InnerItem[] }>()
  const items = enabled && list?.loadId === loadId ? list.items : []
  const generation = useRef(0)
  const read = useCallback(async () => {
    const current = frame.current
    if (!enabled || !current?.contentWindow) return
    const version = ++generation.current
    const result = await request(current, { type: 'html-preview.inner', loadId })
    if (current === frame.current && generation.current === version && Array.isArray(result) &&
      result.every(item => item && kinds.includes(item.kind) && typeof item.title === 'string')) show({ loadId, items: result })
  }, [frame, loadId, enabled])
  useEffect(() => {
    if (!enabled) { show(undefined); return }
    function ready(event: MessageEvent) {
      if (event.source === frame.current?.contentWindow && event.data?.type === 'html-preview.inner-ready' &&
        event.data.loadId === loadId) void read()
    }
    window.addEventListener('message', ready)
    const tick = requestAnimationFrame(() => { void read() })
    return () => {
      generation.current++
      window.removeEventListener('message', ready)
      cancelAnimationFrame(tick)
    }
  }, [read, frame, enabled, revision, loadId])
  async function locate(index: number) {
    const current = frame.current, item = items[index]
    if (!enabled || !item || item.disabled || !current?.contentWindow) return false
    const version = ++generation.current
    const ok = await request(current, { type: 'html-preview.inner', loadId, target: { index, item } })
    if (current !== frame.current || generation.current !== version) return false
    // Read back the actual view. A setter or a menu action must never be
    // replayed on a timeout, reload or change to the source revision.
    void read()
    if (ok !== true) report('原网页未确认切换，请核对当前画面和翻页条件。')
    return ok === true
  }
  return { items, locate }
}
