import { useCallback, useEffect, useRef, useState } from 'react'

const inspectorTools = ['design', 'storyboard', 'board'] as const
type InspectorTool = typeof inspectorTools[number]
export interface WorkbenchLayoutPrefs {
  navWidth: number
  openInspectors: InspectorTool[]
  chatWidth: number
  assistantDock: 'bottom' | 'right'
  assistantHeight?: number
  navCollapsed: boolean
  contentClosed: boolean
  chatClosed: boolean
  explorerOpen: boolean
  conversationsOpen: boolean
  sessionsHeight: number
  sessionsRatio: number
}
export const STORAGE_KEY = 'guoling-workbench-layout-v2'
export type LayoutPreset = 'standard' | 'content' | 'developer' | 'content-ai'
export const DEFAULT_PREFS: WorkbenchLayoutPrefs = {
  navWidth: 194, openInspectors: [], chatWidth: 344, assistantDock: 'bottom', navCollapsed: false, contentClosed: false,
  chatClosed: false, explorerOpen: true, conversationsOpen: true, sessionsHeight: 260, sessionsRatio: 0.5,
}
export const LAYOUT_LIMITS = {
  nav: { min: 180, max: 440 }, chat: { min: 280, max: 640 }, sessions: { min: 160, max: 500 },
  sessionsRatio: { min: 0.15, max: 0.85 }, assistantMinHeight: 280, content: 520,
} as const
const sessionRatio = (value: number) => Math.max(LAYOUT_LIMITS.sessionsRatio.min, Math.min(LAYOUT_LIMITS.sessionsRatio.max, value))
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)))
export function parseLayoutPrefs(raw: string | null): WorkbenchLayoutPrefs {
  try {
    const input: unknown = raw ? JSON.parse(raw) : null
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...DEFAULT_PREFS }
    const record = input as Record<string, unknown>
    const prefs = { ...DEFAULT_PREFS }
    if (record.assistantDock === 'right') prefs.assistantDock = 'right'
    if (typeof record.assistantHeight === 'number' && Number.isFinite(record.assistantHeight) && record.assistantHeight >= LAYOUT_LIMITS.assistantMinHeight)
      prefs.assistantHeight = Math.round(record.assistantHeight)
    if (typeof record.sessionsRatio === 'number' && Number.isFinite(record.sessionsRatio)) prefs.sessionsRatio = sessionRatio(record.sessionsRatio)
    const opened = record.openInspectors
    if (Array.isArray(opened)) prefs.openInspectors = inspectorTools.filter(tool => opened.includes(tool))
    else if (record.inspectorPinned === true) prefs.openInspectors = [...inspectorTools]
    for (const key of ['navCollapsed', 'contentClosed', 'chatClosed', 'explorerOpen', 'conversationsOpen'] as const) {
      if (typeof record[key] === 'boolean') prefs[key] = record[key]
    }
    for (const [key, limits] of [['navWidth', LAYOUT_LIMITS.nav], ['chatWidth', LAYOUT_LIMITS.chat], ['sessionsHeight', LAYOUT_LIMITS.sessions]] as const) {
      if (typeof record[key] === 'number' && Number.isFinite(record[key])) prefs[key] = clamp(record[key], limits.min, limits.max)
    }
    return prefs
  } catch { return { ...DEFAULT_PREFS } }
}
export function resolveWorkbenchWidths(prefs: WorkbenchLayoutPrefs, available: number) {
  const content = !prefs.contentClosed
  // A narrow window borrows the bottom dock and a flyout. Never overwrite
  // the user's desktop split or shrink type and hit targets with CSS zoom.
  const editorWidth = content ? LAYOUT_LIMITS.content : 400
  const canDockRight = available >= editorWidth + LAYOUT_LIMITS.chat.min + 5
  const dock = canDockRight ? prefs.assistantDock : 'bottom'
  let chat = content && !prefs.chatClosed && dock === 'right' ? prefs.chatWidth : 0
  const drawer = available < editorWidth + LAYOUT_LIMITS.nav.min + 5 + (chat ? LAYOUT_LIMITS.chat.min + 5 : 0)
  let nav = prefs.navCollapsed || drawer ? 0 : prefs.navWidth
  const gaps = (nav ? 5 : 0) + (chat ? 5 : 0)
  let excess = Math.max(0, nav + chat + gaps + editorWidth - available)
  const shrinkChat = Math.min(excess, Math.max(0, chat - LAYOUT_LIMITS.chat.min)); chat -= shrinkChat; excess -= shrinkChat
  const shrinkNav = Math.min(excess, Math.max(0, nav - LAYOUT_LIMITS.nav.min)); nav -= shrinkNav
  return { nav, chat, dock, canDockRight, drawer, editorWidth, content, navSplitter: nav > 0, chatSplitter: chat > 0 }
}
export function useWorkbenchLayoutPrefs(hasContent = true) {
  const [availableWidth, setAvailableWidth] = useState(() => window.innerWidth)
  const [prefs, setPrefs] = useState<WorkbenchLayoutPrefs>(() => {
    try { return parseLayoutPrefs(window.localStorage.getItem(STORAGE_KEY)) } catch { return { ...DEFAULT_PREFS } }
  })
  // A deep editor can supply its own assistant, or dock the document chat.
  // Neither choice should rewrite the user's saved desktop layout.
  const [editorChat, setEditorChat] = useState<Pick<WorkbenchLayoutPrefs, 'chatClosed' | 'assistantDock'>>()
  const display = editorChat ? { ...prefs, ...editorChat } : prefs
  const sizes = resolveWorkbenchWidths({ ...display, contentClosed: display.contentClosed || !hasContent }, availableWidth)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const dismissDrawer = useCallback(() => setDrawerOpen(false), [])
  useEffect(() => { if (!sizes.drawer) dismissDrawer() }, [sizes.drawer, dismissDrawer])
  const setGroup = useCallback((group: 'explorerOpen' | 'conversationsOpen', open: boolean) => {
    if (open && sizes.drawer) setDrawerOpen(true)
    setPrefs(prev => ({ ...prev, [group]: open, navCollapsed: open && !sizes.drawer ? false : prev.navCollapsed }))
  }, [sizes.drawer])
  const setExplorerOpen = useCallback((open: boolean) => setGroup('explorerOpen', open), [setGroup])
  const current = useRef(prefs); current.current = prefs
  const dragging = useRef(false)
  const persist = useCallback(() => {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current.current)) } catch { /* Preferences must not block files or editing. */ }
  }, [])
  useEffect(() => { if (!dragging.current) persist() }, [prefs, persist])
  const set = useCallback(<K extends keyof WorkbenchLayoutPrefs>(key: K, value: WorkbenchLayoutPrefs[K]) => {
    setPrefs(prev => { const next = { ...prev, [key]: value }; current.current = next; return next })
  }, [])
  const toggle = useCallback((key: 'navCollapsed' | 'contentClosed' | 'chatClosed') => {
    setPrefs(prev => ({ ...prev, [key]: !prev[key] }))
  }, [])
  return {
    prefs: display, availableWidth, setAvailableWidth, sizes, dismissDrawer, setEditorChat,
    navVisible: sizes.drawer ? drawerOpen : !prefs.navCollapsed,
    beginResize: () => { dragging.current = true },
    endResize: () => { dragging.current = false; persist() },
    setNavWidth: (width: number) => set('navWidth', clamp(width, LAYOUT_LIMITS.nav.min, LAYOUT_LIMITS.nav.max)),
    setInspectorOpen: (tool: InspectorTool, open: boolean) => setPrefs(prev => ({
      ...prev, openInspectors: inspectorTools.filter(item => item === tool ? open : prev.openInspectors.includes(item)),
    })),
    setAssistantDock: (dock: WorkbenchLayoutPrefs['assistantDock']) => editorChat
      ? setEditorChat(prev => prev && { ...prev, assistantDock: dock }) : set('assistantDock', dock),
    setAssistantHeight: (height: number) => set('assistantHeight', Math.max(LAYOUT_LIMITS.assistantMinHeight, Math.round(height))),
    setChatWidth: (width: number) => set('chatWidth', clamp(width, LAYOUT_LIMITS.chat.min, LAYOUT_LIMITS.chat.max)),
    setSessionsHeight: (height: number) => set('sessionsHeight', clamp(height, LAYOUT_LIMITS.sessions.min, LAYOUT_LIMITS.sessions.max)),
    setSessionsRatio: (ratio: number) => set('sessionsRatio', sessionRatio(ratio)),
    applyPreset: (preset: LayoutPreset) => {
      dismissDrawer()
      setPrefs(prev => ({ ...prev,
        assistantDock: preset === 'content-ai' || preset === 'developer' ? 'right' : 'bottom',
        navCollapsed: preset === 'content-ai' || preset === 'content',
        openInspectors: [], contentClosed: false, chatClosed: preset === 'content',
        explorerOpen: true, conversationsOpen: preset !== 'developer' }))
    },
    toggleNav: () => sizes.drawer ? setDrawerOpen(open => !open) : toggle('navCollapsed'),
    toggleContentClosed: () => toggle('contentClosed'),
    setContentClosed: (closed: boolean) => set('contentClosed', closed),
    toggleChatClosed: () => editorChat ? setEditorChat(prev => prev && { ...prev, chatClosed: !prev.chatClosed }) : toggle('chatClosed'),
    setChatClosed: (closed: boolean) => editorChat
      ? setEditorChat(prev => prev && prev.chatClosed !== closed ? { ...prev, chatClosed: closed } : prev) : set('chatClosed', closed),
    setExplorerOpen,
    setConversationsOpen: (open: boolean) => setGroup('conversationsOpen', open),
    resetLayout: () => { dismissDrawer(); setPrefs({ ...DEFAULT_PREFS }) },
  }
}
export type WorkbenchLayoutController = ReturnType<typeof useWorkbenchLayoutPrefs>
