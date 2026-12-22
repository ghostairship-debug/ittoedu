import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { WorkbenchSplitter } from './WorkbenchSplitter'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { ApprovalHostContext, useWorkbenchSurface } from './WorkbenchSurface'

function ConversationHandle({ expanded, onHeight }: {
  expanded: boolean; onHeight(value: number): void
}) {
  const surface = useWorkbenchSurface()
  const drag = useRef<{ id: number; y: number; initial: number; max: number; moved: boolean } | null>(null)
  const setExpanded = (open: boolean) => surface?.setExpanded(open)
  const toggleLabel = expanded ? '收起对话' : '展开对话'
  return <button type="button" className="assistant-grip" title={toggleLabel + ' · 上下拖动调节高度'} aria-label={toggleLabel} aria-expanded={expanded}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        const card = event.currentTarget.closest('.workspace-region--assistant')!
        // Keep a draft's caret, but move keyboard control here when coming from the canvas.
        if (!card.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true })
        drag.current = { id: event.pointerId, y: event.clientY, moved: false, initial: card.clientHeight, max: card.parentElement!.clientHeight - 24 }
        event.currentTarget.setPointerCapture(event.pointerId)
        event.preventDefault()
      }}
      onPointerMove={event => {
        const start = drag.current
        if (!start || start.id !== event.pointerId) return
        const delta = start.y - event.clientY
        if (!start.moved && Math.abs(delta) < 4) return
        start.moved = true
        const next = Math.min(start.max, start.initial + delta)
        const open = start.initial < 145 ? delta >= 12 : next >= 145
        setExpanded(open)
        if (open) onHeight(Math.max(280, next))
      }}
      onPointerUp={event => {
        if (drag.current?.id === event.pointerId && !drag.current.moved) setExpanded(!expanded)
        drag.current = null
      }}
      onLostPointerCapture={() => { drag.current = null }}
      onKeyDown={event => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault()
          setExpanded(event.key === 'ArrowUp')
        }
      }}
      onClick={event => { if (event.detail === 0) setExpanded(!expanded) }}>
      {expanded ? <ChevronDown size={19} strokeWidth={3}/> : <ChevronUp size={19} strokeWidth={3}/>}
    </button>
}

/** Workspace navigation never changes owners when a Studio inspector opens. */
export function WorkspaceGrid({ layout, mobilePane, inspectors, resources, content, assistant }: {
 layout: WorkbenchLayoutController; mobilePane: 'navigation' | 'chat' | 'workbench';
 selectPane(pane: 'navigation' | 'chat' | 'workbench'): void; inspectors?: ReactNode; resources: ReactNode; content: ReactNode; assistant: ReactNode;
}) {
 const surface = useWorkbenchSurface()
 const host = useRef<HTMLDivElement>(null)
 const { availableWidth: width, setAvailableWidth } = layout
 const [height, setHeight] = useState<number>()
 const [approvalHost, setApprovalHost] = useState<HTMLDivElement | null>(null)
 useEffect(() => {
   const element = host.current
   if (!element || typeof ResizeObserver === 'undefined') return
   const observer = new ResizeObserver(entries => setAvailableWidth(entries[0]?.contentRect.width ?? element.clientWidth))
   observer.observe(element)
   return () => observer.disconnect()
 }, [setAvailableWidth])
 const home = surface?.mode === 'home'
 const visible = assistant != null && assistant !== false && (home || !layout.prefs.chatClosed)
 const { sizes, navVisible, dismissDrawer } = layout
 const right = visible && !home && sizes.dock === 'right'
 const bottom = visible && !home && !right
 const expanded = right || home || Boolean(surface?.expanded)
 const { nav } = sizes
 const chat = right ? sizes.chat : 0
 const drawer = sizes.drawer && navVisible
 const navSplitter = nav > 0 && (sizes.content || visible)
 const chatSplitter = right && sizes.content
 useEffect(() => {
   if (!drawer) return
   const escape = (event: KeyboardEvent) => {
     if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented ||
         document.querySelector('[aria-modal=true]:not([hidden]), details[open] [role=menu]')) return
     dismissDrawer()
   }
   window.addEventListener('keydown', escape)
   return () => window.removeEventListener('keydown', escape)
 }, [drawer, dismissDrawer])
 const canvasWidth = width - nav - chat - (navSplitter ? 5 : 0) - (chatSplitter ? 5 : 0)
 const spare = Math.max(0, canvasWidth - sizes.editorWidth)
 const pinned = Boolean(surface?.inspectorVisible && canvasWidth >= 510 + 255)
 const inspectorWidth = pinned ? 255 : 0
 const tracks = [nav + 'px', navSplitter ? '5px' : '0px', 'minmax(0,1fr)', ...(pinned ? [inspectorWidth + 'px'] : []), chatSplitter ? '5px' : '0px', chat + 'px']
 return <div ref={host} className="lesson-workspace-columns workspace-grid" data-active-pane={mobilePane}
   data-floating={bottom}
   data-drawer={drawer} data-nav-collapsed={!navVisible} data-content-closed={!sizes.content} data-chat-closed={!visible}
   data-pinned={pinned} style={{ gridTemplateColumns: tracks.join(' ') }}>
   {drawer && <button type="button" className="workspace-sidebar-backdrop" aria-label="收起侧边栏"
     onMouseDown={event => event.preventDefault()} onClick={dismissDrawer} />}
   <div className="workspace-region workspace-region--resources">{resources}</div>
   <div className="workspace-grid-splitter workspace-grid-splitter--resources" hidden={!navSplitter}
     onPointerDownCapture={layout.beginResize} onPointerUp={layout.endResize} onPointerCancel={layout.endResize} onLostPointerCapture={layout.endResize}>
     <WorkbenchSplitter label="调整资源区宽度" orientation="vertical" value={nav}
       onResizeDelta={delta => layout.setNavWidth(nav + Math.min(delta, spare))} />
   </div>
   <div className="workspace-inspectors" hidden={!surface?.inspectorVisible}>{inspectors}</div>
   <div className="workspace-region workspace-region--content">{content}</div>
   <div className="workspace-grid-splitter workspace-grid-splitter--assistant" hidden={!chatSplitter}
     onPointerDownCapture={layout.beginResize} onPointerUp={layout.endResize} onPointerCancel={layout.endResize} onLostPointerCapture={layout.endResize}>
     <WorkbenchSplitter label="调整会话区宽度" orientation="vertical" value={chat}
       onResizeDelta={delta => layout.setChatWidth(chat + Math.min(-delta, spare))} />
   </div>
   <div className="workspace-region workspace-region--assistant" data-dock={home ? 'home' : right ? 'right' : 'bottom'}
     data-expanded={expanded} hidden={!visible} style={{ height: bottom && expanded ? height : undefined }}
     onKeyDown={event => {
       if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node) && !event.defaultPrevented && !event.nativeEvent.isComposing && bottom && expanded
          && !(event.target as HTMLElement).closest('[role="dialog"],[role="menu"],[aria-expanded="true"]:not(.assistant-grip)')) {
         event.preventDefault()
         surface?.setExpanded(false)
       }
     }}>
     {bottom && <ConversationHandle expanded={expanded} onHeight={setHeight}/>}
     <ApprovalHostContext.Provider value={visible && expanded ? null : approvalHost}>{assistant}</ApprovalHostContext.Provider>
   </div>
   <div className="workspace-approvals" ref={setApprovalHost} />
 </div>
}
