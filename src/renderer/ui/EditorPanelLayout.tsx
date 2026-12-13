import { Children, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { useCourseEditorChrome } from '../documents/CourseEditorChromeContext'
import { proEditorRailController, useProEditorRailState } from './proEditorRailController'
import './proEditorRail.css'
import './properties/propertyPanels.css'

/** Keep the canvas and panel drafts mounted when a tool is collapsed or the window resizes. */
export function EditorPanelLayout({ children, className = '' }: { children: ReactNode; className?: string }) {
  const { documentId } = useCourseEditorChrome()
  const { activePanel } = useProEditorRailState()
  const root = useRef<HTMLDivElement>(null)
  const slots = Children.toArray(children)
  useLayoutEffect(() => () => proEditorRailController.close(), [documentId])

  const closeStructure = () => {
    proEditorRailController.close('structure')
    root.current?.closest('.course-editor-frame')
      ?.querySelector<HTMLButtonElement>('[aria-controls="embedded-editor-structure"]')?.focus()
  }

  return <div ref={root} className={`${className} editor-panel-layout`}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || !activePanel) return
      event.preventDefault()
      if (activePanel === 'structure') closeStructure()
      else proEditorRailController.close(activePanel)
    }}>
    <div id="embedded-editor-structure" className="editor-panel-slot editor-panel-slot--structure" hidden={activePanel !== 'structure'}>
      {slots[0]}
      <button type="button" className="editor-structure-close" aria-label="收起页面面板" onClick={closeStructure}><X size={16} /></button>
    </div>
    {slots[1]}
    <div id="embedded-editor-properties" className="editor-panel-slot editor-panel-slot--properties">{slots[2]}</div>
    {slots.slice(3)}
  </div>
}
