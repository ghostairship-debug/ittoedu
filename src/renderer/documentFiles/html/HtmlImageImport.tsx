import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowUp, Folder, Image as Picture, Film } from 'lucide-react'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { WorkspaceListItem, WorkspaceMediaFile } from '../../../shared/workbench/workspaceFiles'
import { acceptsImages, imageFile, ORIGINAL, readImageTransfer } from '../../glx/glxImageTransfer'
import { readWorkspaceMediaDrag, workspaceMediaKind, WORKSPACE_MEDIA_DRAG_TYPE } from '../../lessonWorkspace/workspaceMediaDrag'
import { useWorkspaceMediaSource, type WorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'

type Entry = Extract<WorkspaceListItem, { status: 'accessible' }>
type FolderView = { workspaceId: string; path: Pick<Entry, 'entryId' | 'name'>[]; items: Entry[] }
type MediaFile = Pick<WorkspaceMediaFile, 'name' | 'mimeType' | 'bytes'>

const videoFile = (transfer: DataTransfer) => Array.from(transfer.files).find(file =>
  workspaceMediaKind(file.name) === 'video' || file.type.startsWith('video/'))

function acceptsVideos(transfer: DataTransfer) {
  return transfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE) || transfer.types.includes('Files') &&
    (!transfer.items?.length || Array.from(transfer.items).some(item => item.kind === 'file' && (!item.type || item.type.startsWith('video/'))))
}

async function readVideoTransfer(transfer: DataTransfer, media: WorkspaceMediaSource): Promise<MediaFile> {
  if (transfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE)) {
    if (!media.files || !media.directory) throw new Error('请先打开工作空间。')
    const files = await readWorkspaceMediaDrag(transfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), media.directory, media.files)
    if (!Array.isArray(files) || files.length !== 1 || files[0].mediaKind !== 'video') throw new Error('请从文件树拖入一个视频。')
    return files[0]
  }
  const file = videoFile(transfer)
  if (!file || transfer.files.length !== 1) throw new Error('请一次放入一个视频。')
  const mimeType = file.type.startsWith('video/') ? file.type : fileResourceMime(file.name)
  if (mimeType !== 'video/mp4' && mimeType !== 'video/webm') throw new Error('请选择 MP4 或 WebM 视频。')
  return { name: file.name || '视频', mimeType, bytes: new Uint8Array(await file.arrayBuffer()) }
}

export function HtmlImageImport({ panel, committed, busy, onChoose, onIssue, mediaKind = 'image' }: {
  mediaKind?: 'image' | 'video'
  panel: RefObject<HTMLDivElement | null>
  committed: DocumentSnapshot
  busy: boolean
  onChoose(file: MediaFile): void
  onIssue(message: string): void
}) {
  const media = useWorkspaceMediaSource()
  const { directory, files } = media
  const video = mediaKind === 'video'
  const label = video ? '视频' : '图片'
  const Icon = video ? Film : Picture
  const [folder, setFolder] = useState<FolderView>()
  const [loading, setLoading] = useState(false)
  const serial = useRef(0)
  useLayoutEffect(() => {
    setFolder(undefined)
    setLoading(false)
    return () => { serial.current++ }
  }, [directory, committed.documentId, committed.epoch, committed.revision, busy, mediaKind])

  async function load(read: () => Promise<MediaFile | FolderView>) {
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

  // List only the opened directory and fetch bytes only when a file is chosen.
  function browse(path?: FolderView['path']) {
    if (!directory || !files) return
    void load(async () => {
      const root = await files({ type: 'root', directory })
      const trail = path ?? [{ entryId: root.rootEntryId, name: '项目' + label }]
      const items: Entry[] = []
      let cursor: string | undefined
      do {
        const page = await files({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: trail.at(-1)!.entryId, limit: 200, cursor })
        for (const item of page.entries) if (item.status === 'accessible' &&
          (item.kind === 'directory' || workspaceMediaKind(item.name) === mediaKind)) items.push(item)
        cursor = page.nextCursor
      } while (cursor)
      return { workspaceId: root.workspaceId, path: trail, items }
    })
  }

  useEffect(() => {
    const node = panel.current
    if (!node) return
    function receive(event: DragEvent | ClipboardEvent) {
      if (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable=true],.html-media-ai')) return
      const transfer = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
      if (!transfer || event.defaultPrevented || transfer.types.includes(ORIGINAL)) return
      const accepts = video ? acceptsVideos : acceptsImages
      const file = video ? videoFile : imageFile
      if (event.type === 'paste' ? !file(transfer) : !accepts(transfer)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'dragover') { transfer.dropEffect = busy ? 'none' : 'copy'; return }
      void load(async () => {
        if (video) return readVideoTransfer(transfer, media)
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
      <small style={{ color: 'var(--text-secondary)' }}>{loading ? '读取中…' : '拖入' + label + '或按 Ctrl+V 粘贴'}</small>
    </div>
    {folder && files && <div role="group" aria-label={'项目' + label} style={{ display: 'grid', gap: 2, marginTop: 4, maxHeight: 165, overflow: 'auto' }}>
      <button type="button" disabled={loading || folder.path.length === 1} onClick={() => browse(folder.path.slice(0, -1))}>
        {folder.path.length > 1 && <ArrowUp size={12} />} {folder.path.at(-1)!.name}
      </button>
      {!folder.items.length && <small>此文件夹中没有{label}。</small>}
      {folder.items.map(item => <button key={item.entryId} type="button" disabled={loading || busy} title={item.name}
        style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        onClick={() => item.kind === 'directory' ? browse([...folder.path, item]) : void load(async () => {
          const file = await files({ type: 'read-media', workspaceId: folder.workspaceId, entryId: item.entryId })
          if (file.mediaKind !== mediaKind) throw new Error('文件已变化，请重新选择' + label + '。')
          return file
        })}>
        {item.kind === 'directory' ? <Folder size={13} /> : <Icon size={13} />} {item.name}
      </button>)}
    </div>}
  </>
}
