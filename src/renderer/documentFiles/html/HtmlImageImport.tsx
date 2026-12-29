import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowUp, Folder, Image as Picture } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { WorkspaceListItem, WorkspaceMediaFile } from '../../../shared/workbench/workspaceFiles'
import { acceptsImages, imageFile, ORIGINAL, readImageTransfer } from '../../glx/glxImageTransfer'
import { workspaceMediaKind } from '../../lessonWorkspace/workspaceMediaDrag'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'

type Entry = Extract<WorkspaceListItem, { status: 'accessible' }>
type FolderView = { workspaceId: string; path: Pick<Entry, 'entryId' | 'name'>[]; items: Entry[] }
type ImageFile = Pick<WorkspaceMediaFile, 'name' | 'mimeType' | 'bytes'>

export function HtmlImageImport({ panel, committed, busy, onChoose, onIssue }: {
  panel: RefObject<HTMLDivElement | null>
  committed: DocumentSnapshot
  busy: boolean
  onChoose(image: ImageFile): void
  onIssue(message: string): void
}) {
  const media = useWorkspaceMediaSource()
  const { directory, files } = media
  const [folder, setFolder] = useState<FolderView>()
  const [loading, setLoading] = useState(false)
  const serial = useRef(0)
  useLayoutEffect(() => {
    setFolder(undefined)
    setLoading(false)
    return () => { serial.current++ }
  }, [directory, committed.documentId, committed.epoch, committed.revision, busy])

  async function load(read: () => Promise<ImageFile | FolderView>) {
    if (busy) return
    const request = ++serial.current
    setLoading(true)
    try {
      const result = await read()
      if (serial.current !== request || !panel.current || panel.current.closest('[hidden]')) return
      if ('items' in result) setFolder(result)
      else onChoose(result)
    } catch (error) {
      if (serial.current === request) onIssue(error instanceof Error ? error.message : String(error))
    } finally { if (serial.current === request) setLoading(false) }
  }

  // List only the opened directory and fetch bytes only when a picture is chosen.
  function browse(path?: FolderView['path']) {
    if (!directory || !files) return
    void load(async () => {
      const root = await files({ type: 'root', directory })
      const trail = path ?? [{ entryId: root.rootEntryId, name: '项目图片' }]
      const items: Entry[] = []
      let cursor: string | undefined
      do {
        const page = await files({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: trail.at(-1)!.entryId, limit: 200, cursor })
        for (const item of page.entries) if (item.status === 'accessible' &&
          (item.kind === 'directory' || workspaceMediaKind(item.name) === 'image')) items.push(item)
        cursor = page.nextCursor
      } while (cursor)
      return { workspaceId: root.workspaceId, path: trail, items }
    })
  }

  useEffect(() => {
    const node = panel.current
    if (!node) return
    function receive(event: DragEvent | ClipboardEvent) {
      const transfer = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
      if (!transfer || event.defaultPrevented || transfer.types.includes(ORIGINAL)) return
      if (event.type === 'paste' ? !imageFile(transfer) : !acceptsImages(transfer)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'dragover') { transfer.dropEffect = busy ? 'none' : 'copy'; return }
      void load(async () => {
        const item = await readImageTransfer(transfer, media)
        if ('sourcePath' in item) throw new Error('请从项目选择图片。')
        return { name: item.filename, mimeType: item.mimeType, bytes: item.bytes }
      })
    }
    node.addEventListener('dragover', receive)
    node.addEventListener('drop', receive)
    node.addEventListener('paste', receive)
    return () => {
      node.removeEventListener('dragover', receive)
      node.removeEventListener('drop', receive)
      node.removeEventListener('paste', receive)
    }
  })

  return <>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {files && directory && <button type="button" aria-expanded={!!folder} disabled={busy || loading}
        onClick={() => folder ? setFolder(undefined) : browse()}>从项目选择</button>}
      <small style={{ color: 'var(--text-secondary)' }}>{loading ? '读取中…' : '拖入图片或按 Ctrl+V 粘贴'}</small>
    </div>
    {folder && files && <div role="group" aria-label="项目图片" style={{ display: 'grid', gap: 2, marginTop: 4, maxHeight: 165, overflow: 'auto' }}>
      <button type="button" disabled={loading || folder.path.length === 1} onClick={() => browse(folder.path.slice(0, -1))}>
        {folder.path.length > 1 && <ArrowUp size={12} />} {folder.path.at(-1)!.name}
      </button>
      {!folder.items.length && <small>此文件夹中没有图片。</small>}
      {folder.items.map(item => <button key={item.entryId} type="button" disabled={loading || busy} title={item.name}
        style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        onClick={() => item.kind === 'directory' ? browse([...folder.path, item]) : void load(async () => {
          const image = await files({ type: 'read-media', workspaceId: folder.workspaceId, entryId: item.entryId })
          if (image.mediaKind !== 'image') throw new Error('文件已变化，请重新选择图片。')
          return image
        })}>
        {item.kind === 'directory' ? <Folder size={13} /> : <Picture size={13} />} {item.name}
      </button>)}
    </div>}
  </>
}
