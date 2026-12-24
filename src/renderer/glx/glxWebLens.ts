import { useLayoutEffect, useState, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { webLens } from '../../shared/workbench/glxLens'

type Lens = ProjectData['canvas']['cameras'][number]
type Box = NonNullable<Lens['viewport']>

export function useWebLens(viewport: RefObject<HTMLElement | null>, lens?: Lens, block?: ProjectData['canvas']['blocks'][number]) {
  const [reading, update] = useState<{lens: Lens; rect: Box}>()
  useLayoutEffect(() => {
    const host = viewport.current
    if (!host || !lens?.follow) return
    const parent = lens.blockId ? '.glx-surface-block[data-block-id="' + CSS.escape(lens.blockId) + '"]' : '.glx-surface-page'
    const selector = parent + ' > .glx-surface-original iframe.glx-frame'
    let port: MessagePort | undefined
    const subscribe = () => {
      port?.postMessage('end')
      port?.close()
      const frame = host.querySelector<HTMLIFrameElement>(selector)
      if (!frame?.contentWindow) return
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = ({data}) => {
        if (!data || !Number.isFinite(data.x + data.y + data.w + data.h) || data.w <= 0 || data.h <= 0) update(undefined)
        else update({lens,rect:data})
      }
      frame.contentWindow.postMessage({type:'glx.edit.follow',selector:lens.follow!.selector}, '*', [channel.port2])
    }
    const load = (event: Event) => { if (event.target instanceof HTMLIFrameElement && event.target.matches(selector)) subscribe() }
    host.addEventListener('load', load, true)
    subscribe()
    return () => {
      host.removeEventListener('load', load, true)
      port?.postMessage('end')
      port?.close()
    }
  }, [viewport, lens])
  if (lens?.follow && (!lens.blockId || block))
    return webLens(reading?.lens === lens ? reading.rect : lens.follow.rect, lens.follow.factor, block)
}
