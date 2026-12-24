import { useEffect, useReducer, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { Page } from './glxPageOperations'
import { viewRepresentative } from './glxRepresentative'

// Never persist a screenshot or retain a program after the document closes.
// Each rail card only asks its already-mounted, acknowledged view. Scrolling
// another page into the rail does not cause a navigation or take a picture.
const pictures = new WeakMap<ProjectData['files'], WeakMap<Page, string>>()
export function useGlxViewThumbnail(ref: RefObject<HTMLSpanElement | null>, enabled: boolean,
  files: ProjectData['files'], page: Page) {
  const [, redraw] = useReducer(n => n + 1, 0)
  const seen = pictures.get(files)?.get(page)
  useEffect(() => {
    const view = page.view, rail = ref.current?.closest('.glx-page-rail')
    const host = rail?.closest<HTMLElement>('.glx-workspace')
    if (!enabled || !view || !host || seen || view.kind === 'slide' || view.kind === 'reveal') return
    let timer = 0, port: MessagePort | undefined
    const clear = () => { window.clearTimeout(timer); port?.close(); port = undefined }
    const queue = (event?: Event) => {
      const frame = event?.target ?? host.querySelector('.glx-page-session:not([hidden]) iframe[data-view-page-id]')
      if (!(frame instanceof HTMLIFrameElement) || frame.dataset.viewPageId !== page.id) return
      const revision = host.dataset.revision
      const current = () => frame.isConnected && frame.dataset.viewPageId === page.id &&
        host.dataset.activePage === page.id && host.dataset.revision === revision && host.dataset.active === 'true' &&
        !frame.closest('[hidden],[data-syncing],[data-stale],[data-awaiting]')
      clear()
      timer = window.setTimeout(() => {
        if (!current() || !frame.contentWindow) return
        const display = viewRepresentative(files, page)
        if (display?.projection) return
        const { port1, port2 } = new MessageChannel()
        port = port1
        port1.onmessage = ({ data }) => {
          if (port !== port1) return
          clear()
          if (!current() || typeof data !== 'string' || data.length > 100000 || !/^data:image\/(?:webp|png);base64,/.test(data)) return
          let group = pictures.get(files)
          if (!group) pictures.set(files, group = new WeakMap())
          group.set(page, data)
          redraw()
        }
        timer = window.setTimeout(clear, 1500)
        frame.contentWindow.postMessage({ type: 'glx.edit.thumbnail', index: view.index,
          labels: [page.title, display?.summary, display?.labels].filter(Boolean).join('\n') }, '*', [port2])
      }, 200)
    }
    host.addEventListener('glx-view-ready', queue)
    queue()
    return () => { host.removeEventListener('glx-view-ready', queue); clear() }
  }, [enabled, ref, files, page, seen])
  return enabled ? seen : undefined
}
