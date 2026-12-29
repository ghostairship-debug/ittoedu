import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DOMAttributes, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { WorkbenchSplitter } from './WorkbenchSplitter'
import { DEFAULT_PREFS, LAYOUT_LIMITS, type WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { ApprovalHostContext, useWorkbenchSurface } from './WorkbenchSurface'

function ConversationHandle({ expanded, layout }: { expanded: boolean; layout: WorkbenchLayoutController }) {
  const surface = useWorkbenchSurface()
  const drag = useRef<{ id: number; y: number; initial: number; expanded: boolean; moved: boolean } | null>(null)
  const setExpanded = (open: boolean) => surface?.setExpanded(open)
  const cardFor = (handle: HTMLElement) => handle.closest<HTMLElement>('.workspace-region--assistant')!
  const resize = (card: HTMLElement, requested: number) => {
    // Match the floating card's max-height, keeping the grip inside the window.
    const height = Math.min(card.parentElement!.clientHeight - 32, Math.max(LAYOUT_LIMITS.assistantMinHeight, requested))
    if (height !== card.offsetHeight) layout.setAssistantHeight(height)
  }
  const finish = (id: number, click = false) => {
    if (drag.current?.id !== id) return
    if (drag.current.moved) layout.endResize()
    else if (click) setExpanded(!expanded)
    drag.current = null
  }
  const dragEvents = (toggleOnClick: boolean): DOMAttributes<HTMLElement> => ({
    onPointerDown: event => {
      if (event.button !== 0 || !event.isPrimary) return
      const card = cardFor(event.currentTarget)
      // Keep a draft's caret, but allow keyboard adjustment from the toggle.
      if (toggleOnClick && !card.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true })
      drag.current = { id: event.pointerId, y: event.clientY, moved: false, initial: card.offsetHeight, expanded }
      event.currentTarget.setPointerCapture(event.pointerId)
      event.preventDefault()
    },
    onPointerMove: event => {
      const start = drag.current
      if (!start || start.id !== event.pointerId) return
      const delta = start.y - event.clientY
      if (!start.moved) {
        if (Math.abs(delta) < 4) return
        start.moved = true
        layout.beginResize()
      }
      const next = start.initial + delta
      const open = start.expanded ? next >= 145 : delta >= 12
      setExpanded(open)
      if (open) resize(cardFor(event.currentTarget), next)
    },
    onPointerUp: event => finish(event.pointerId, toggleOnClick),
    onPointerCancel: event => finish(event.pointerId),
    onLostPointerCapture: event => finish(event.pointerId),
  })
  const toggleLabel = expanded ? '收起对话' : '展开对话'
  return <>
    <div className="assistant-resize-edge" aria-hidden="true" title="拖动调整对话高度" {...dragEvents(false)} />
    <button type="button" className="assistant-grip" title={toggleLabel + ' · 按上下键调节高度'} aria-label={toggleLabel} aria-expanded={expanded}
      {...dragEvents(true)}
      onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        event.stopPropagation()
        const up = event.key === 'ArrowUp'
        const card = cardFor(event.currentTarget)
        if (!expanded || !up && card.offsetHeight <= LAYOUT_LIMITS.assistantMinHeight) setExpanded(up)
        else resize(card, card.offsetHeight + (up ? 16 : -16))
      }}
      onClick={event => { if (event.detail === 0) setExpanded(!expanded) }}>
      {expanded ? <ChevronDown size={19} strokeWidth={3}/> : <ChevronUp size={19} strokeWidth={3}/>}
    </button>
  </>
}

/** Workspace navigation never changes owners when a Studio inspector opens. */
export function WorkspaceGrid({ layout, mobilePane, inspectors, resources, content, assistant }: {
 layout: WorkbenchLayoutController; mobilePane: 'navigation' | 'chat' | 'workbench';
 selectPane(pane: 'navigation' | 'chat' | 'workbench'): void; inspectors?: ReactNode; resources: ReactNode; content: ReactNode; assistant: ReactNode;
}) {
 const surface = useWorkbenchSurface()
 const host = useRef<HTMLDivElement>(null)
 const { availableWidth: width, setAvailableWidth } = layout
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
 const panelHeight = bottom && expanded ? layout.prefs.assistantHeight : undefined
 const { nav } = sizes
 const chat = right ? sizes.chat : 0
 const drawer = sizes.drawer && navVisible
 const navSplitter = nav > 0 && (sizes.content || visible)
 const chatSplitter = right && sizes.content
 const beforeDrawer = useRef<HTMLElement | null>(null)
 const cancelDrawer = useCallback(() => {
   const previous = beforeDrawer.current
   const leaving = document.activeElement
   dismissDrawer()
   // The covered composer is no longer inert after commit. Chromium can still
   // report the hidden search field as active until it lays out this frame.
   requestAnimationFrame(() => {
     if (document.activeElement === leaving || document.activeElement === document.body) previous?.focus({ preventScroll: true })
   })
 }, [dismissDrawer])
 useLayoutEffect(() => {
   if (!drawer) return
   const panel = host.current?.querySelector<HTMLElement>('.workspace-region--resources')
   const previous = document.activeElement
   beforeDrawer.current = previous instanceof HTMLElement ? previous : null
   if (panel && !panel.contains(previous)) {
     const search = panel.querySelector<HTMLElement>('input:enabled:not([hidden] *)')
     const target = search ?? panel.querySelector<HTMLElement>('button:enabled:not([hidden] *)')
     target?.focus({ preventScroll: true })
   }
   const escape = (event: KeyboardEvent) => {
     if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented ||
         document.querySelector('[aria-modal=true]:not([hidden]), details[open] [role=menu]')) return
     event.preventDefault()
     cancelDrawer()
   }
   window.addEventListener('keydown', escape)
   return () => window.removeEventListener('keydown', escape)
 }, [drawer, cancelDrawer])
 const canvasWidth = width - nav - chat - (navSplitter ? 5 : 0) - (chatSplitter ? 5 : 0)
 const spare = Math.max(0, canvasWidth - sizes.editorWidth)
 // resolveWorkbenchWidths gives spare room back to the right pane first. Moving the
 // left divider back must be able to reclaim that room down to the right pane minimum.
 const navRoom = spare + Math.max(0, chat - LAYOUT_LIMITS.chat.min)
 const pinned = Boolean(surface?.inspectorVisible && canvasWidth >= 510 + 255)
 const inspectorWidth = pinned ? 255 : 0
 const tracks = [nav + 'px', navSplitter ? '5px' : '0px', 'minmax(0,1fr)', ...(pinned ? [inspectorWidth + 'px'] : []), chatSplitter ? '5px' : '0px', chat + 'px']
 return <div ref={host} className="lesson-workspace-columns workspace-grid" data-active-pane={mobilePane}
   data-floating={bottom} data-chat-expanded={bottom && expanded}
   data-drawer={drawer} data-nav-collapsed={!navVisible} data-content-closed={!sizes.content} data-chat-closed={!visible}
   data-pinned={pinned} style={{ gridTemplateColumns: tracks.join(' '),
     '--assistant-panel-height': panelHeight && panelHeight + 'px' } as CSSProperties}>
   {drawer && <button type="button" className="workspace-sidebar-backdrop" aria-label="收起侧边栏"
     onMouseDown={event => event.preventDefault()} onClick={cancelDrawer} />}
   <div className="workspace-region workspace-region--resources">{resources}</div>
   <div className="workspace-grid-splitter workspace-grid-splitter--resources" hidden={!navSplitter}>
     {navSplitter && <WorkbenchSplitter label="调整资源区宽度" orientation="vertical" value={nav}
       min={LAYOUT_LIMITS.nav.min} max={Math.min(LAYOUT_LIMITS.nav.max, nav + navRoom)}
       onReset={() => layout.setNavWidth(DEFAULT_PREFS.navWidth)}
       onResizeStart={layout.beginResize} onResizeEnd={layout.endResize}
       onResizeDelta={delta => layout.setNavWidth(nav + delta)} />}
   </div>
   <div className="workspace-inspectors" hidden={!surface?.inspectorVisible} inert={drawer}>{inspectors}</div>
   <div className="workspace-region workspace-region--content" inert={drawer}>{content}</div>
   <div className="workspace-grid-splitter workspace-grid-splitter--assistant" hidden={!chatSplitter} inert={drawer}>
     {chatSplitter && <WorkbenchSplitter label="调整会话区宽度" orientation="vertical" direction={-1} value={chat}
       min={LAYOUT_LIMITS.chat.min} max={Math.min(LAYOUT_LIMITS.chat.max, chat + spare)}
       onReset={() => layout.setChatWidth(DEFAULT_PREFS.chatWidth)}
       onResizeStart={layout.beginResize} onResizeEnd={layout.endResize}
       onResizeDelta={delta => layout.setChatWidth(chat + delta)} />}
   </div>
   <div className="workspace-region workspace-region--assistant" inert={drawer} data-dock={home ? 'home' : right ? 'right' : 'bottom'}
     data-expanded={expanded} hidden={!visible} style={{ height: panelHeight }}
     onKeyDown={event => {
       if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node) && !event.defaultPrevented
          && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && bottom && expanded
          && !(event.target as HTMLElement).closest('[role="dialog"],[role="menu"],[aria-expanded="true"]:not(.assistant-grip)')) {
         event.preventDefault()
         surface?.setExpanded(false)
       }
     }}>
     {bottom && <ConversationHandle expanded={expanded} layout={layout}/>}
     <ApprovalHostContext.Provider value={visible && expanded ? null : approvalHost}>{assistant}</ApprovalHostContext.Provider>
   </div>
   <div className="workspace-approvals" ref={setApprovalHost} />
 </div>
}
