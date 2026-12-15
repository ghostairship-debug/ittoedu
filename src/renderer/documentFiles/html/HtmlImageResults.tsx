import { useEffect, useState } from 'react'
import { assetSourceDetail } from '../../../shared/contracts/media-v1'
import type { ImageResultsDesktopAPI, WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import './htmlImageResults.css'

const labels = { generate: '生成图', edit: '改图', search: '检索图' }
const pageSize = 4

function ImageThumbnail({ item, read }: {
  item: WorkspaceImageChoice
  read: NonNullable<ImageResultsDesktopAPI['readChoice']>
}) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let live = true, url: string | undefined
    void read(item.ref, true).then(image => {
      if (!live) return
      url = URL.createObjectURL(new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType }))
      setSrc(url)
    }).catch(() => { if (live) setSrc('') })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [item, read])
  return src ? <img alt="" src={src} /> : <span>{src === undefined ? '读取中…' : '无法预览'}</span>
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
    let unsubscribe: (() => void) | undefined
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
      await refresh(id)
    }
    void load().catch(error => { if (live) setIssue(error instanceof Error ? error.message : String(error)) })
    return () => { live = false; unsubscribe?.() }
  }, [directory, workspaceId, execution, imageResults])
  if (issue) return <p role="alert">{issue}</p>
  if (!items || !read) return <p role="status">正在读取图片成果…</p>
  if (!items.length) return <p role="status">当前工作空间还没有生成、修改或下载的图片。可用“{workspaceId ? '添加附件' : '替换图片'}”选择本地文件。</p>
  return <div className="html-image-results" role="group" aria-label="工作空间图片成果">
    {items.slice(page * pageSize, (page + 1) * pageSize).map((item, index) => {
      const label = `${labels[item.kind]} ${page * pageSize + index + 1}`
      return <button className="html-image-results__item" key={JSON.stringify(item.ref)} type="button" disabled={busy}
        aria-label={`使用${label} ${item.source?.title ?? ''}`.trim()}
        title={item.source ? assetSourceDetail(item.source) : workspaceId ? '添加这张图片的原图' : `用这张${labels[item.kind]}替换当前图片`}
        onClick={() => choose(item)}>
        <ImageThumbnail item={item} read={read} />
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
