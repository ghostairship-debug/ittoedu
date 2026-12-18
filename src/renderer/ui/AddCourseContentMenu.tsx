import { ChevronDown, Plus } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { CommandMenuItems, moveMenuFocus } from '../editing/commands/CommandMenu'
import { pageLayoutCommands, type NewPageKind } from '../editing/commands/pageCommands'
import './courseToolbar.css'

export interface AddCourseContentMenuProps {
  compact?: boolean
  disabled?: boolean
  onAdd(kind: NewPageKind): void
}

export function AddCourseContentMenu({ compact, disabled = false, onAdd }: AddCourseContentMenuProps) {
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null), panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom')
  const items = pageLayoutCommands(onAdd)

  useEffect(() => {
    if (!open || !panelRef.current) return
    const panel = panelRef.current
    const rect = panel.getBoundingClientRect()
    const viewportPadding = 8
    const overflowBottom = rect.bottom > window.innerHeight - viewportPadding
    const overflowTop = rect.top < viewportPadding
    setPlacement(overflowBottom && !overflowTop ? 'top' : 'bottom')
    panel.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return <div ref={rootRef} className="add-content-menu__cluster" data-testid={compact ? undefined : 'add-content-menu'}>
    <button type="button" className={compact ? 'bottom-scene-nav__add-button' : 'secondary-button add-content-menu__primary'}
      data-testid={compact ? undefined : 'add-content-primary'} aria-label="新建页面" title="新建空白页" disabled={disabled}
      onClick={() => { setOpen(false); onAdd('scene') }}>
      <Plus size={compact ? 18 : 14} aria-hidden="true" />{!compact && '新建页面'}
    </button>
    <div className="add-content-menu">
      <button type="button" className="secondary-button add-content-menu__toggle"
        aria-label="更多排版方式" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} title="更多排版方式" disabled={disabled}
        onClick={() => { setPlacement(compact ? 'top' : 'bottom'); setOpen(value => !value) }}><ChevronDown size={14} aria-hidden="true" /></button>
      {open && <div ref={panelRef} id={menuId} className={`add-content-menu__panel add-content-menu__panel--${placement}`}
        role="menu" aria-label="更多排版方式" onKeyDown={moveMenuFocus}>
        <CommandMenuItems items={items} onRun={item => { setOpen(false); if (!disabled) item.run() }} />
      </div>}
    </div>
  </div>
}
