import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Crosshair, Flag } from 'lucide-react'
import { chapterMembers } from '../../core/v2/chapterOperations'
import type { ProjectData } from '../../core/v2/guolingProject'

type Props = {
  deck: ProjectData['deck']
  current: string
  entryId: string
  select(id: string): void
  focus(ids: string[]): void
}

export function GlxFlowOutline({ deck, current, entryId, select, focus }: Props) {
  const [folded, setFolded] = useState<string[]>([])
  const pages = new Map(deck.pages.map((p, i) => [p.id, { ...p, number: i + 1 }]))
  function row(id: string) {
    const p = pages.get(id)
    return p && <button type="button" key={id} data-selected={id === current} onClick={() => select(id)}
      title={p.title}><small>{p.number}</small><span>{p.title}</span>{entryId === id && <Flag size={12}/>}</button>
  }
  function tree(nodes: typeof deck.toc, path = ''): ReactNode {
    return nodes.map((node, i) => {
      const { chapter, children, pageIds } = node
      const key = path + '/' + i
      if (!chapter) return pageIds.map(row)
      const open = !folded.includes(key)
      const Icon = open ? ChevronDown : ChevronRight
      return <section key={key}>
        <div>
          <button type="button" aria-expanded={open} title={chapter}
            onClick={() => setFolded(open ? [...folded, key] : folded.filter(k => k !== key))}>
            <Icon size={13}/><span>{chapter}</span></button>
          <button type="button" title={'聚焦整章 · ' + chapter} aria-label={'聚焦整章 · ' + chapter}
            onClick={() => focus(chapterMembers(node))}><Crosshair size={14}/></button>
        </div>
        {open && (children ? tree(children, key) : pageIds.map(row))}
      </section>
    })
  }
  return <nav className="glx-flow-outline" aria-label="页序与章节">
    <button type="button" onClick={() => select(entryId)}><Flag size={14}/>定位入口页</button>
    {deck.toc.length ? tree(deck.toc) : deck.pages.map(p => row(p.id))}
  </nav>
}
