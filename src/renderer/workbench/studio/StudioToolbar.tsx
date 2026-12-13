import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import './studioToolbar.css'

type Group = { id: string; content: ReactNode; priority?: number; right?: boolean }
type Props = { className?: string; groups: Group[]; more?: ReactNode; primary: ReactNode }

/** The native invoker anchors the menu even inside a horizontally clipped tab strip. */
export function StudioPopover({ label, title, className = '', button, children, disabled }: {
  label: string; title?: string; className?: string; button: ReactNode; children: ReactNode; disabled?: boolean
}) {
  const id = useId()
  return <>
    <button type="button" className={`studio-tool-toggle ${className}`} popoverTarget={id} disabled={disabled}
      title={title ?? label} aria-label={label} onKeyDown={event => {
        if (event.key === 'Escape' && 'hidePopover' in event.currentTarget && document.getElementById(id)?.matches(':popover-open')) event.stopPropagation()
      }}>{button}</button>
    <div id={id} popover="auto" className={`studio-tool-popover ${className}`} aria-label={label}
      onKeyDown={event => event.stopPropagation()}
      onClick={event => {
        if (event.target instanceof Element && event.target.closest('button:not([popovertarget])')) event.currentTarget.hidePopover?.()
      }}>{children}</div>
  </>
}

/** Measure each group in the row at its natural size. Keep that width while the
 * group lives in More so inputs and commands never need duplicate DOM nodes. */
export function StudioToolbar({ className = '', groups, more, primary }: Props) {
  const row = useRef<HTMLDivElement>(null)
  const widths = useRef(new Map<string, number>())
  const [folded, setFolded] = useState<string[]>([])
  const signature = groups.map(group => group.id + ':' + group.priority).join(',')
  const hasMore = Boolean(more)
  useLayoutEffect(() => {
    const node = row.current!
    const children = [...node.querySelectorAll<HTMLElement>(':scope > .studio-tool-group')]
    const optional = groups.filter(group => group.priority != null).sort((a, b) => a.priority! - b.priority!)
    const measure = () => {
      if (!node.clientWidth) return
      const style = getComputedStyle(node), gap = parseFloat(style.columnGap)
      const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const width = (id: string) => (widths.current.get(id) ?? 0) + gap
      for (const item of children) widths.current.set(item.dataset.group!, item.getBoundingClientRect().width)
      let used = width('primary') - gap + groups.reduce((sum, group) => sum + width(group.id), 0)
      if (hasMore || used > available) used += width('overflow')
      const next: string[] = []
      for (const group of optional) {
        if (used <= available) break
        next.push(group.id)
        used -= width(group.id)
      }
      if (next.join() !== folded.join()) setFolded(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const item of children) observer.observe(item)
    return () => observer.disconnect()
  }, [signature, folded, hasMore])
  const render = ({ id, content, right }: Group) =>
    <div className="studio-tool-group" data-group={id} key={id} data-right={right || undefined}>{content}</div>
  return <div ref={row} className={`studio-toolbar studio-tool-row ${className}`}>
    {groups.filter(group => !folded.includes(group.id)).map(render)}
    <div className="studio-tool-group" data-group="overflow" data-right="true" data-empty={!hasMore && !folded.length}>
      <StudioPopover label="更多" button={<Ellipsis size={17}/>}>
        {groups.filter(group => folded.includes(group.id)).map(render)}
        {more && render({ id: 'more', content: more })}
      </StudioPopover>
    </div>
    {render({ id: 'primary', right: true, content: primary })}
  </div>
}
