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

/** Only the visible page requests thumbnails. The original is read on explicit selection. */
export function HtmlImageResults({ directory, workspaceId, busy, choose }: (
  | { directory: string | null; workspaceId?: never }
  | { workspaceId: string; directory?: never }
) & {
  busy: boolean
  choose(item: WorkspaceImageChoice): void
}) {
  const [items, setItems] = useState<WorkspaceImageChoice[]>()
  const [page, setPage] = useState(0)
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
        setPage(0)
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
  if (issue) return <p role="alert">{issue}</p>
  if (!items || !read) return <p role="status">正在读取图片成果…</p>
  if (!items.length) return <p role="status">当前工作空间还没有生成、修改、下载或由 Agent 交回的图片。</p>
  return <div className="html-image-results" role="group" aria-label="工作空间图片成果">
    {items.slice(page * pageSize, (page + 1) * pageSize).map((item, index) => {
      const label = `${labels[item.kind]} ${page * pageSize + index + 1}`
      return <button className="html-image-results__item" key={JSON.stringify(item.ref)} type="button" disabled={busy}
        aria-label={`使用${label} ${item.source?.title ?? ''}`.trim()}
        title={item.source ? assetSourceDetail(item.source) : workspaceId ? '添加这张图片的原图' : `用这张${labels[item.kind]}替换当前图片`}
        onClick={() => choose(item)}>
        <WorkspaceImageThumbnail source={item.ref} read={read} />
        <small>{labels[item.kind]} · {item.width}×{item.height}</small>
        {item.source?.license && <small>{[item.source.license.id, item.source.author].filter(Boolean).join(' · ')}</small>}
      </button>
    })}
    {items.length > pageSize && <div className="html-image-results__pages">
      <button type="button" disabled={busy || !page} onClick={() => setPage(page - 1)}>上一组</button>
      <span>{page + 1} / {Math.ceil(items.length / pageSize)}</span>
      <button type="button" disabled={busy || (page + 1) * pageSize >= items.length} onClick={() => setPage(page + 1)}>下一组</button>
    </div>}
  </div>
}
