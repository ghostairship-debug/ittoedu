import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'

/** Keep file actions visible and preserve partially entered values in collapsed groups. */
export function OfficeRibbon({ header, expanded, onToggle, children }: {
  header: ReactNode
  expanded: boolean
  onToggle(): void
  children: ReactNode
}) {
  const tools = useId()
  const Icon = expanded ? ChevronUp : ChevronDown
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const panel = content.current
    if (!panel) return
    const reveal = (event: Event) => {
      const group = event.target
      if (!(group instanceof HTMLDetailsElement) || !group.open) return
      const top = group.getBoundingClientRect().top - panel.getBoundingClientRect().top
      if (top < 0 || top + group.offsetHeight > panel.clientHeight) panel.scrollTop += top
    }
    // The native details toggle event doesn't bubble.
    panel.addEventListener('toggle', reveal, true)
    return () => panel.removeEventListener('toggle', reveal, true)
  }, [])
  return <div className="office-ribbon">
    <div className="office-ribbon__head">
      <header className="office-leaf-toolbar">{header}</header>
      <button type="button" title={expanded ? '收起工具栏' : '展开工具栏'}
        aria-label={expanded ? '收起工具栏' : '展开工具栏'} aria-expanded={expanded} aria-controls={tools}
        onClick={onToggle}><Icon size={16} aria-hidden="true" /></button>
    </div>
    <div ref={content} id={tools} className="office-ribbon__tools" hidden={!expanded}>
      {children}
    </div>
  </div>
}
