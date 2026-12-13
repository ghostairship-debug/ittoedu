import { useSyncExternalStore } from 'react'
import { useEditorStore } from '../store/editorStore'
import type { SidebarTab } from '../store/slices/editorShellSlice'

/** Only GLX panels share this switch. Files, conversations and the assistant belong to the workbench. */
export type ProEditorPanel = SidebarTab | 'structure' | null
export interface ProEditorRailState { activePanel: ProEditorPanel }

const listeners = new Set<() => void>()
let visible: 'structure' | 'tool' | null = null

// The editor store owns which tool is selected. A canvas selection may change
// the selected tool without opening a closed panel or replacing the page tree.
function currentPanel(): ProEditorPanel {
  return visible === 'tool' ? useEditorStore.getState().activeTab : visible
}

function setActivePanel(activePanel: ProEditorPanel) {
  if (currentPanel() === activePanel) return
  if (isProEditorTool(activePanel)) {
    const editor = useEditorStore.getState()
    if (editor.activeTab !== activePanel) editor.setActiveTab(activePanel)
    if (visible === 'tool') return // The store already notified subscribers of this tab change.
    visible = 'tool'
  } else visible = activePanel
  for (const listener of listeners) listener()
}

export const proEditorRailController = {
  getSnapshot: (): ProEditorRailState => ({ activePanel: currentPanel() }),
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (visible === 'tool' && state.activeTab !== previous.activeTab) listener()
    })
    return () => { listeners.delete(listener); unsubscribe() }
  },
  open(panel: Exclude<ProEditorPanel, null>) { setActivePanel(panel) },
  toggle(panel: Exclude<ProEditorPanel, null>) {
    setActivePanel(currentPanel() === panel ? null : panel)
  },
  close(expected?: Exclude<ProEditorPanel, null>) {
    if (expected && currentPanel() !== expected) return
    setActivePanel(null)
  },
}

export function useProEditorRailState(): ProEditorRailState {
  const activePanel = useSyncExternalStore(proEditorRailController.subscribe, currentPanel)
  return { activePanel }
}

export function isProEditorTool(panel: ProEditorPanel): panel is SidebarTab {
  return panel !== null && panel !== 'structure'
}
