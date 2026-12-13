import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface CourseEditorChrome {
  documentId: string | null
  workbench?: { documentStatus: ReactNode }
}
export const CourseEditorChromeContext = createContext<CourseEditorChrome>({ documentId: null })
export const useCourseEditorChrome = () => useContext(CourseEditorChromeContext)

/** Surface navigation stays with the runtime and renders in the single course toolbar. */
const CourseToolbarSlot = createContext<{
  generating: boolean
  inlineView: boolean
  target: HTMLSpanElement | null
  register(element: HTMLSpanElement | null): void
} | null>(null)
export const useCourseNavigationToolbarSlot = () => useContext(CourseToolbarSlot)

export function CourseNavigationToolbarHost() {
  const slot = useCourseNavigationToolbarSlot()
  return <span ref={slot?.register} className="course-navigation-toolbar-host" />
}

export function CourseEditorFrame({ children, toolbar, readOnly }: {
  children: ReactNode; toolbar: ReactNode; readOnly?: boolean
}) {
  const { documentId } = useCourseEditorChrome()
  const frame = useRef<HTMLDivElement>(null)
  const [inlineView, setInlineView] = useState(false)
  const [target, register] = useState<HTMLSpanElement | null>(null)
  // The file tree and docked assistant can resize the toolbar without a window resize.
  useLayoutEffect(() => {
    const element = frame.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const update = () => setInlineView(element.clientWidth >= 1120)
    const observer = new ResizeObserver(update)
    observer.observe(element)
    update()
    return () => observer.disconnect()
  }, [])
  const slot = useMemo(() => ({ target, register, inlineView, generating: readOnly === true }), [target, inlineView, readOnly])
  return <CourseToolbarSlot.Provider value={slot}>
    <div ref={frame} className={`app-shell course-editor-frame${readOnly ? ' course-editor-frame--generating' : ''}`} data-document-id={documentId ?? undefined}>
      {toolbar}
      {children}
    </div>
  </CourseToolbarSlot.Provider>
}
