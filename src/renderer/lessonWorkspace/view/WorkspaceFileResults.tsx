import { useEffect, useMemo, useRef, useState, type KeyboardEventHandler, type RefObject } from 'react'
import { Braces, File, FileCode2, FileText, Folder, FolderOpen, Image, Layers, Palette, Presentation, Table2, type LucideIcon } from 'lucide-react'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import { distinguishFileFolders } from './workspaceFileLabels'

type Hit = { name: string; path: string; kind: 'folder' | 'file' }
type Page = { id: string; prefix: string; cursor?: string }

function fileIcon(name: string): [LucideIcon, string] {
  switch (fileCapabilities(name).openKind) {
    case 'project': return [Layers, 'accent']
    case 'presentation': return [Presentation, 'apricot']
    case 'spreadsheet': return [Table2, 'success']
    case 'word': return [FileText, 'info']
    case 'media': return /\.pdf$/i.test(name) ? [FileText, 'apricot'] : [Image, 'violet']
  }
  if (/\.html?$/i.test(name)) return [FileCode2, 'violet']
  if (/\.(m?js|cjs|ts|jsx|tsx|json)$/i.test(name)) return [Braces, 'info']
  if (/\.css$/i.test(name)) return [Palette, 'violet']
  return /\.(txt|md|markdown)$/i.test(name) ? [FileText, 'text-secondary'] : [File, 'text-secondary']
}

export function WorkspaceEntryIcon({ name, folder, expanded }: { name: string; folder: boolean; expanded?: boolean }) {
  const [Icon, tone]: [LucideIcon, string] = folder ? [expanded ? FolderOpen : Folder, 'accent'] : fileIcon(name)
  return <Icon aria-hidden="true" className="workspace-entry-icon" size={16} strokeWidth={1.75}
    color={`var(--${tone})`} fill={folder ? 'var(--accent-soft)' : 'none'} />
}

/** Keep the edition suffix and extension visible when adjacent files have the same long prefix. */
export function WorkspaceEntryName({ name, folder }: { name: string; folder: boolean }) {
  const dot = folder ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  // A short stem and a long extension can fit as one label but overflow the capped suffix.
  const tail = name.length > 8 && stem.length > 5 ? Array.from(stem).slice(-3).join('') : ''
  const split = stem.length - tail.length
  return <span className="workspace-entry-name">
    {tail && split ? <><span>{name.slice(0, split)}</span><span>{name.slice(split)}</span></> : name}
  </span>
}

/** Walk registered folders only on demand. Paged search doesn't expand the
 * tree, change its save target, or retain whole unopened directory listings. */
export function WorkspaceFileResults({ root, files, term, revision, isCurrentFile, searchInput, earlyEnter, select, onKeyDown }: {
  root: RegisteredWorkspaceRoot; files: WorkspaceFilesAPI; term: string
  revision: string
  isCurrentFile(path: string): boolean
  searchInput: RefObject<HTMLInputElement | null>
  earlyEnter: boolean
  select(hit: Hit): void
  onKeyDown: KeyboardEventHandler<HTMLDivElement>
}) {
  const [hits, setHits] = useState<Hit[]>([])
  const folders = useMemo(() => distinguishFileFolders(hits, '工作空间根目录'), [hits])
  const list = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(true)
  const [skipped, setSkipped] = useState(0)
  const [more, setMore] = useState<() => void>()
  useEffect(() => {
    let cancelled = false, firstPage = true
    const pending: Page[] = [{ id: root.rootEntryId, prefix: '' }]
    const next = async () => {
      if (cancelled) return
      setLoading(true)
      setMore(undefined)
      const batch: Hit[] = []
      let failures = 0
      for (let pages = 0; pending.length && pages < 24 && batch.length < 40; pages++) {
        const { id, prefix, cursor } = pending.shift()!
        try {
          const page = await files({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: id,
            ...(cursor ? { cursor } : {}), limit: 100 })
          if (cancelled) return
          if (page.nextCursor) pending.unshift({ id, prefix, cursor: page.nextCursor })
          for (const entry of page.entries) {
            if (entry.status !== 'accessible') continue
            const path = prefix + entry.name
            if (entry.kind === 'directory') pending.push({ id: entry.entryId, prefix: path + '/' })
            if (path.toLocaleLowerCase().includes(term)) {
              batch.push({ name: entry.name, path, kind: entry.kind === 'directory' ? 'folder' : 'file' })
            }
          }
        } catch {
          if (cancelled) return
          failures++
        }
      }
      if (firstPage) {
        // A watcher refresh must not unmount a focused match that still exists.
        const focused = list.current?.querySelector<HTMLButtonElement>('button:focus')
        if (focused && !batch.some(hit => hit.path === focused.title)) searchInput.current?.focus({ preventScroll: true })
        setSkipped(failures)
        setHits(batch)
        firstPage = false
      } else {
        setSkipped(count => count + failures)
        setHits(previous => previous.concat(batch))
      }
      setLoading(false)
      if (pending.length) setMore(() => next)
    }
    const timer = window.setTimeout(next, 150)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [root, files, term, revision, searchInput])
  return <div ref={list} className="workspace-file-results-list" role="group" aria-label="文件搜索结果" aria-busy={loading} onKeyDown={onKeyDown}>
    {hits.map((hit, index) => {
      const parent = hit.path.slice(0, -hit.name.length) || '工作空间根目录'
      const current = hit.kind === 'file' && isCurrentFile(hit.path)
      const folder = folders[index]!, split = folder.indexOf(' / ')
      const action = hit.kind === 'folder' ? '定位' : '打开'
      return <button key={hit.path} type="button" title={hit.path} aria-label={hit.name + ' ' + parent}
        aria-current={current ? 'page' : undefined} onClick={() => select(hit)}>
        <WorkspaceEntryIcon name={hit.name} folder={hit.kind === 'folder'} />
        <span className="workspace-file-match">
          <span className="workspace-file-match-title">
            <WorkspaceEntryName name={hit.name} folder={hit.kind === 'folder'} />
            {current && <span className="workspace-tree-current" aria-hidden="true">当前</span>}
            {earlyEnter && index === 0 && <kbd title={'回车' + action} aria-label={'回车' + action}>↵{action}</kbd>}
          </span>
          {folder ? <small className="workspace-file-match-folders">
            <WorkspaceEntryName name={split < 0 ? folder : folder.slice(0, split)} folder />
            {split >= 0 && <span dir="rtl"><bdi dir="ltr">{folder.slice(split + 1)}</bdi></span>}
          </small> : <small dir="rtl"><bdi dir="ltr">{parent}</bdi></small>}
        </span>
      </button>
    })}
    {loading && <p role="status">{earlyEnter ? '搜索完成后再按回车' : '正在搜索…'}</p>}
    {!loading && !hits.length && !more && <p role="status">没有匹配的文件</p>}
    {skipped > 0 && <p role="status">有 {skipped} 个目录未能读取</p>}
    {more && <button type="button" onClick={more}>{earlyEnter && !hits.length ? '按回车继续搜索' : '继续搜索其他目录'}</button>}
  </div>
}
