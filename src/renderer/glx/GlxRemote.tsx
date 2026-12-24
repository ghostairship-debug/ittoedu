import { useEffect, useRef, type RefObject } from 'react'
import { keySettings, setupPresentationKeys, presentationKey, type PresentationKeys } from '../../shared/workbench/glxPresentation'

type Props = {
  root: RefObject<HTMLElement | null>
  config: PresentationKeys
  turn(step: number, byPage: boolean): void
}

/** The sandbox cannot bubble key events into the workbench. Give it just the
 * selected bindings and accept a direction only from the focused live frame. */
export function GlxRemote({ root, config, turn }: Props) {
  const holder = useRef<HTMLDivElement>(null)
  const current = useRef(turn)
  current.current = turn
  useEffect(() => {
    const host = root.current!, node = holder.current!
    const send = (frame: HTMLIFrameElement, settings?: PresentationKeys) =>
      frame.contentWindow?.postMessage({ type: 'glx.remote.settings', settings }, '*')
    const broadcast = (settings?: PresentationKeys) => {
      for (const frame of host.querySelectorAll<HTMLIFrameElement>('iframe.glx-frame')) send(frame, settings)
    }
    const load = (event: Event) => {
      if (config.enabled && event.target instanceof HTMLIFrameElement && event.target.matches('.glx-frame')) send(event.target, config)
    }
    const ready = () => host.dataset.active === 'true' && !host.inert
    const receive = (event: MessageEvent) => {
      const frame = document.activeElement
      if (!ready() || !config.enabled || config.mode === 'command' || event.data?.type !== 'glx.remote.turn' || !(frame instanceof HTMLIFrameElement)
        || !host.contains(frame) || !frame.matches('iframe.glx-frame:not([inert])') || frame.closest('[hidden]')
        || frame.contentWindow !== event.source || ![1, -1].includes(event.data.step)) return
      current.current(event.data.step, config.mode === 'page')
    }
    const key = (event: KeyboardEvent) => {
      if (!ready() || event.target !== document.body && (!event.target || !host.contains(event.target as Node))) return
      const step = presentationKey(event, config)
      if (!step) return
      if (config.mode === 'command') {
        const frame = host.querySelector<HTMLIFrameElement>('.glx-page-session:not([hidden]) .glx-surface-original iframe.glx-frame:not([inert])')
        frame?.contentWindow?.postMessage({ type: 'glx.remote.command', step }, '*')
      } else current.current(step, config.mode === 'page')
    }
    node.innerHTML = keySettings
    setupPresentationKeys(node, config, () => broadcast(config))
    window.addEventListener('message', receive)
    host.addEventListener('load', load, true)
    host.addEventListener('keydown', key)
    const outside = (e: KeyboardEvent) => { if (e.target === document.body) key(e) }
    window.addEventListener('keydown', outside, true)
    return () => {
      window.removeEventListener('message', receive)
      host.removeEventListener('load', load, true)
      host.removeEventListener('keydown', key)
      window.removeEventListener('keydown', outside, true)
      if (config.enabled) broadcast()
      node.replaceChildren()
    }
  }, [root, config])
  return <div ref={holder} />
}
