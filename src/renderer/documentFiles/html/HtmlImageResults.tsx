import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useState } from 'react'
import { assetSourceDetail } from '../../../shared/contracts/media-v1'
import type { ImageResultsDesktopAPI, WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import './htmlImageResults.css'

const labels = { generate: '生成图', edit: '改图', search: '检索图', agent: '原生 Agent 图片' }
const pageSize = 4

export function WorkspaceImageThumbnail({ source, read, alt = '' }: {
  source: WorkspaceImageChoice['ref']
  read: NonNullable<ImageResultsDesktopAPI['readChoice']>
  alt?: string
}) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let live = true, url: string | undefined
    void read(source, true).then(image => {
      if (!live) return
      url = URL.createObjectURL(new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType }))
      setSrc(url)
    }).catch(() => { if (live) setSrc('') })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [source, read])
  return src ? <img alt={alt} src={src} style={{ maxWidth: '100%' }} /> : <span>{src === undefined ? '读取中…' : '无法预览'}</span>
}

type ImageResultsProps = (
  | { directory: string | null; workspaceId?: never }
  | { workspaceId: string; directory?: never }
) & {
  busy: boolean
  choose(item: WorkspaceImageChoice): void
  dragChoice?(transfer: DataTransfer, item: WorkspaceImageChoice): void
  usage?: string
}

export function HtmlImageResults(props: ImageResultsProps) {
  // A switched workspace must never offer a previous workspace's thumbnails
  // or original actions while waiting for the new directory.
  return <WorkspaceResults key={JSON.stringify([props.workspaceId, props.directory])} {...props} />
}

/** Only the visible page requests thumbnails. The original is read on explicit selection. */
function WorkspaceResults({ directory, workspaceId, busy, choose, dragChoice, usage }: ImageResultsProps) {
  const [items, setItems] = useState<WorkspaceImageChoice[]>()
  const [group, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [issue, setIssue] = useState('')
  const { execution, imageResults } = window.desktopAPI
  const read = imageResults?.readChoice
  useEffect(() => {
    if (!imageResults?.choices) return
    let live = true, serial = 0
    let unsubscribe: (() => void) | undefined, stopNative: (() => void) | undefined
    const refresh = async (workspaceId: string) => {
      const request = ++serial
      try {
        const choices = await imageResults.choices!(workspaceId)
        if (!live || request !== serial) return
        setIssue('')
        setItems(choices)
      } catch (error) {
        if (live && request === serial) setIssue(error instanceof Error ? error.message : String(error))
      }
    }
    const load = async () => {
      const id = workspaceId ?? (await execution?.workspace(directory ?? null))?.workspace.workspaceId
      if (!id) throw new Error('无法读取当前工作空间。')
      if (!live) return
      // A job can finish while this picker is open. Only the author selects the
      // result. Do not apply it to a frame just because it arrived last.
      unsubscribe = imageResults.subscribe?.(event => {
        if (event.workspaceId === id && event.job.resources.length &&
            (event.job.status === 'ready' || event.job.status === 'unapplied')) void refresh(id)
      })
      // Native reply images have no generation job. Reload through the same workspace-scoped reader.
      stopNative = execution?.subscribe?.(event => {
        if (event.type === 'image' && event.source === 'external-mcp'
          && event.data.resourceIds?.some(value => value.startsWith('workspace-image:'))) void refresh(id)
      })
      await refresh(id)
    }
    void load().catch(error => { if (live) setIssue(error instanceof Error ? error.message : String(error)) })
    return () => { live = false; unsubscribe?.(); stopNative?.() }
  }, [directory, workspaceId, execution, imageResults])
  if (issue) return <DismissibleError message={issue} />
  if (!items || !read) return <p role="status">正在读取图片成果…</p>
  if (!items.length) return <p role="status">当前工作空间还没有生成、修改、下载或由 Agent 交回的图片。</p>
  const term = query.trim().toLowerCase()
  const matches = term ? items.filter(item => [item.source?.title, item.source?.author, labels[item.kind], item.kind]
    .some(value => value?.toLowerCase().includes(term))) : items
  const groups = Math.ceil(matches.length / pageSize), page = Math.max(0, Math.min(group, groups - 1))
  return <div className="html-image-results" role="group" aria-label="工作空间图片成果">
    {(items.length > pageSize || query) && <input type="search" className="html-image-results__search" aria-label="筛选图片成果"
      placeholder="搜名称、作者或类型" value={query} disabled={busy}
      onChange={event => { setQuery(event.target.value); setPage(0) }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation() } }} />}
    {!matches.length && <p className="html-image-results__empty" role="status">未找到匹配图片。</p>}
    {matches.slice(page * pageSize, (page + 1) * pageSize).map((item, index) => {
      const label = `${labels[item.kind]} ${page * pageSize + index + 1}`
      return <button className="html-image-results__item" key={JSON.stringify(item.ref)} type="button" disabled={busy}
        aria-label={`使用${label} ${item.source?.title ?? ''}`.trim()}
        draggable={dragChoice ? !busy : undefined}
        onDragStart={dragChoice && (event => dragChoice(event.dataTransfer, item))}
        title={item.source ? assetSourceDetail(item.source) : usage ?? (workspaceId ? '添加这张图片的原图' : `用这张${labels[item.kind]}替换当前图片`)}
        onClick={() => choose(item)}>
        <WorkspaceImageThumbnail source={item.ref} read={read} />
        {item.source?.title && <small>{item.source.title}</small>}
        <small>{labels[item.kind]} · {item.width}×{item.height}</small>
        {item.source?.license && <small>{[item.source.license.id, item.source.author].filter(Boolean).join(' · ')}</small>}
      </button>
    })}
    {groups > 1 && <div className="html-image-results__pages">
      <button type="button" disabled={busy || !page} onClick={() => setPage(page - 1)}>上一组</button>
      <span>{page + 1} / {groups}</span>
      <button type="button" disabled={busy || page + 1 >= groups} onClick={() => setPage(page + 1)}>下一组</button>
    </div>}
  </div>
}
