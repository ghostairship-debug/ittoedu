import { useEffect, useState } from 'react'
import { File, Folder } from 'lucide-react'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'

type Hit = { name: string; path: string; kind: 'folder' | 'file' }
type Page = { id: string; prefix: string; cursor?: string }

/** Walk registered folders only on demand. Paged search doesn't expand the
 * tree, change its save target, or retain whole unopened directory listings. */
export function WorkspaceFileResults({ root, files, term, select }: {
  root: RegisteredWorkspaceRoot; files: WorkspaceFilesAPI; term: string
  select(hit: Hit): void
}) {
  const [hits, setHits] = useState<Hit[]>([])
  const [loading, setLoading] = useState(true)
  const [skipped, setSkipped] = useState(0)
  const [more, setMore] = useState<() => void>()
  useEffect(() => {
    let cancelled = false
    const pending: Page[] = [{ id: root.rootEntryId, prefix: '' }]
    const next = async () => {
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
      setSkipped(count => count + failures)
      setHits(previous => previous.concat(batch))
      setLoading(false)
      if (pending.length) setMore(() => next)
    }
    const timer = window.setTimeout(next, 150)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [root, files, term])
  return <div className="workspace-file-results-list" role="group" aria-label="文件搜索结果">
    {hits.map(hit => <button key={hit.path} type="button" title={hit.path} onClick={() => select(hit)}>
      {hit.kind === 'file' ? <File size={15} /> : <Folder size={15} />}
      <span>{hit.name}<small>{hit.path.slice(0, -hit.name.length) || '/'}</small></span>
    </button>)}
    {loading && <p role="status">正在搜索…</p>}
    {!loading && !hits.length && !more && <p role="status">没有匹配的文件</p>}
    {skipped > 0 && <p role="status">有 {skipped} 个目录未能读取</p>}
    {more && <button type="button" onClick={more}>继续搜索其他目录</button>}
  </div>
}
