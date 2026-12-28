import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Brush, ChevronDown, Smartphone, SquareDashed } from 'lucide-react'
import { officeFocus } from '../officeFocus'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import type { RegionFrame } from './captureRegionFrame'
import { RegionPicker, type RegionCallbacks, type RegionCapture, type RegionTool } from './RegionPicker'
import './visualRegion.css'

export { RegionPicker, type RegionCapture } from './RegionPicker'
export type VisualRegionHandle = { open(updateId?: string): void; close(): void }
interface Availability { canReceiveImage?: boolean; canLocate?: boolean; canCapture?: boolean }

export function regionCapability({ canCapture = !!window.desktopAPI?.captureAuthoringObservation, canReceiveImage, canLocate }: Availability) {
  if (!canCapture) return { delivery: 'unavailable', message: '当前环境无法截取画面，请在桌面版打开文档。' } as const
  if (canReceiveImage) return { delivery: 'image', message: '将截图和位置加入输入框' } as const
  if (canLocate) return { delivery: 'location', message: '仅文字定位，不含截图' } as const
  return { delivery: 'unavailable', message: '当前助手无法接收选区，请切换至支持图片的内置助手。' } as const
}

type Props = RegionCallbacks & Availability & {
  documents: readonly ExecutionDocumentReference[]
  report(message: string): void
  draftKey?: string
  shortcut?: boolean
}
type Session = { frame: RegionFrame; updateId?: string; delivery: 'image' | 'location'; pending: Set<RegionCapture['result']> }

export const VisualRegionButton = forwardRef<VisualRegionHandle, Props>(function VisualRegionButton({
  documents, draftKey, shortcut, report, canReceiveImage, canLocate, canCapture, ...callbacks
}, ref) {
  const [session, setSession] = useState<Session>()
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState<RegionTool>('rectangle')
  const [menu, setMenu] = useState<DOMRect>()
  const holder = useRef<HTMLDivElement>(null), popup = useRef<HTMLDivElement>(null)
  const token = useRef(0)
  const capability = regionCapability({ canReceiveImage, canLocate, canCapture })
  const close = () => {
    ++token.current
    setLoading(false)
    setSession(undefined)
    setMenu(undefined)
  }
  useLayoutEffect(() => {
    close()
    return () => { ++token.current }
  }, [draftKey, capability.delivery])
  // Finishing the gesture shouldn't invalidate hits still being read from its frozen frame.
  useEffect(() => () => {
    if (!session?.frame.release) return
    if (session.pending.size) void Promise.allSettled(session.pending).then(session.frame.release)
    else session.frame.release()
  }, [session])
  const open = async (updateId?: string) => {
    setMenu(undefined)
    if (capability.delivery === 'unavailable') return report(capability.message)
    if (callbacks.disabled || loading) return
    const ticket = ++token.current
    setLoading(true)
    setSession(undefined)
    try {
      const { captureRegionFrame } = await import('./captureRegionFrame')
      if (ticket !== token.current) return
      const frame = await captureRegionFrame(documents)
      if (ticket !== token.current) { frame.release?.(); return }
      if (capability.delivery === 'location' && !frame.location.surfaceId) {
        frame.release?.()
        return report('当前画面不能单独引用位置。请打开工程页面，或切换到能接收截图的助手。')
      }
      setSession({ frame, updateId, delivery: capability.delivery, pending: new Set() })
    } catch (error) {
      if (ticket === token.current) report(error instanceof Error ? error.message : '读取选区画面失败。')
    } finally {
      if (ticket === token.current) setLoading(false)
    }
  }
  useImperativeHandle(ref, () => ({ open, close }))
  useLayoutEffect(() => {
    if (!loading && !menu && !session) return
    function away(event: PointerEvent) {
      const el = event.target
      if (!(el instanceof Element) || holder.current?.contains(el) || popup.current?.contains(el)) return
      setMenu(undefined)
      if ((session || loading) && !el.closest('.visual-region-dialog, .media-region-ai, .execution-assistant__composer, .element-ai-card')) close()
    }
    const esc = (event: KeyboardEvent) => {
      if ((!menu && !loading) || event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (loading) close()
      else setMenu(undefined)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('resize', close)
    }
  }, [loading, menu, session])
  useEffect(() => {
    if (!shortcut || callbacks.disabled || session || loading) return
    const ready = () => holder.current?.isConnected && !holder.current.closest('[hidden], [inert]') &&
      !document.querySelector('dialog[open], .visual-region-dialog, .visual-region-capturing')
    const key = (event: KeyboardEvent) => {
      if (!event.repeat && !event.isComposing && (event.ctrlKey || event.metaKey) && event.shiftKey &&
          !event.altKey && event.code === 'KeyX' && ready()) {
        event.preventDefault()
        event.stopPropagation()
        void open()
      }
    }
    const message = (event: MessageEvent) => {
      if (event.data?.type !== 'glx.edit.regionShortcut' || !ready()) return
      const active = document.activeElement
      if (active instanceof HTMLIFrameElement && active.matches('.glx-frame') && active.contentWindow === event.source &&
          active.closest('.glx-workspace[data-active="true"]') && !active.closest('[hidden], [inert]')) void open()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('message', message)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('message', message)
    }
  })
  const Tool = mode === 'brush' ? Brush : SquareDashed
  const trial = menu && capability.delivery === 'image' && callbacks.onCapture ? officeFocus.current() : undefined
  const description = (mode === 'brush' ? '自由涂抹' : '自由框选') + (shortcut ? ' · Ctrl+Shift+X' : '') + ' · ' + capability.message
  return <div className="visual-region-entry" ref={holder}>
    <button type="button" className="visual-region-trigger" disabled={callbacks.disabled || loading}
      title={description} aria-label="选区" aria-pressed={!!session} aria-busy={loading}
      aria-keyshortcuts={shortcut ? 'Control+Shift+X Meta+Shift+X' : undefined}
      onClick={() => session ? close() : void open()}><Tool size={15} /><span>选区</span></button>
    <button type="button" title="选择选区工具" aria-label="选择选区工具" aria-haspopup="menu" aria-expanded={!!menu}
      disabled={callbacks.disabled || loading}
      onClick={event => setMenu(menu ? undefined : event.currentTarget.getBoundingClientRect())}><ChevronDown size={13} /></button>
    {menu && createPortal(<div ref={popup} role="menu" aria-label="选区工具" className="visual-region-menu"
      style={{ left: Math.max(6, Math.min(menu.x - 46, innerWidth - 202)),
        ...(menu.top > 166 ? { bottom: innerHeight - menu.top + 6 } : { top: menu.bottom + 6 }) }}>
      {(['rectangle', 'brush'] as const).map(tool => <button key={tool} type="button" role="menuitemradio"
        aria-checked={mode === tool} onClick={() => { setMode(tool); setMenu(undefined); if (!session) void open() }}>
        {tool === 'rectangle' ? <><SquareDashed size={16} />自由框选</> : <><Brush size={16} />自由涂抹</>}
      </button>)}
      {trial?.documentId && /^html?$/.test(trial.format) && <button type="button" role="menuitem"
        title="加入试用窗当前画面与最近一次触摸位置" onClick={() => {
          const id = crypto.randomUUID()
          close()
          callbacks.onCapture?.({ id, delivery: 'image', result: import('./captureTouchTrial')
            .then(({ captureTouchTrial }) => captureTouchTrial({ ...trial, documentId: trial.documentId! })) })
          callbacks.onFinish?.()
        }}><Smartphone size={16} />截取触摸试用</button>}
      <small>{capability.message}</small>
    </div>, document.body)}
    {session && createPortal(<RegionPicker {...callbacks} {...session} close={close} tool={mode} onTool={setMode}
      onCapture={callbacks.onCapture && (request => {
        const done = () => session.pending.delete(request.result)
        session.pending.add(request.result)
        void request.result.then(done, done)
        callbacks.onCapture?.(request)
      })} />, document.body)}
  </div>
})
