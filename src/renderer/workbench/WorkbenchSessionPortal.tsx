import { createContext, useContext, useState, type ReactNode } from 'react'

const SessionDockContext = createContext<{
  target: HTMLElement | null
  setTarget(target: HTMLElement | null): void
} | null>(null)

/** One assistant owns conversation state; only its list is displayed in the workspace rail. */
export function WorkbenchSessionPortalProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  return <SessionDockContext.Provider value={{ target, setTarget }}>{children}</SessionDockContext.Provider>
}

export function WorkbenchSessionDock() {
  const context = useContext(SessionDockContext)
  return <div className="workbench-session-dock" ref={context?.setTarget} />
}

export function useWorkbenchSessionDock() {
  const context = useContext(SessionDockContext)
  return { target: context?.target ?? null, inWorkspace: Boolean(context) }
}
