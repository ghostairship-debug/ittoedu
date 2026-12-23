import { createContext, useContext, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { StudioSection } from '../../workbench/studio/WorkflowStudio'

/** View placement only. Tabs, conversations and Studio each retain their own state. */
export interface WorkbenchSurface {
  mode: 'home' | 'document' | 'studio'
  hasDocument: boolean
  offlineDelivery?: { name: string; open(): void }
  section: StudioSection | null
  studioTabs: readonly StudioSection[]
  studioReference: RefObject<(() => string) | null>
  composerRef?: RefObject<HTMLTextAreaElement | null>
  openSearch?(): void
  fileSearch?: RefObject<((query?: string) => void) | null>
  addMaterialsRef?: RefObject<HTMLButtonElement | null>
  studioEdit?: RefObject<((instruction: string) => void) | null>
  canvasReference?: RefObject<(() => string) | null>
  studioTitle?: string
  setStudioTitle?(name: string): void
  studioMenuHost?: HTMLElement | null
  mountStudioMenu?(element: HTMLDivElement | null): void
  inspectorHost?: HTMLElement | null
  storyboardInspectorHost?: HTMLElement | null
  boardInspectorHost?: HTMLElement | null
  inspectorVisible?: boolean
  showInspector?(): void
  toggleInspector?(): void
  assistantDock?: 'bottom' | 'right'
  setAssistantDock?(dock: 'bottom' | 'right'): void
  studioHost: HTMLElement | null
  mountStudio(element: HTMLDivElement | null): void
  openStudio(section: StudioSection): void
  closeStudio(section?: StudioSection): void
  showChat(): void
  showDocument(): void
  expand(): void
  expanded: boolean
  setExpanded(open: boolean): void
  welcomeActions: ReactNode
}
export const WorkbenchSurfaceContext = createContext<WorkbenchSurface | null>(null)
export function useWorkbenchSurface() { return useContext(WorkbenchSurfaceContext) }

// Only move the visible controls. The original card still owns its in-flight decision.
export const ApprovalHostContext = createContext<HTMLElement | null>(null)
export function ApprovalSurface({ children }: { children: ReactNode }) {
  const host = useContext(ApprovalHostContext)
  return host ? createPortal(children, host) : children
}
