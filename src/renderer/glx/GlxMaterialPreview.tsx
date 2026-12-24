import { useEffect, useRef, useState } from 'react'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import type { LessonMaterialTarget } from '../../shared/materialExtraction'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { playable, type MaterialItem } from './glxMaterials'

export type MaterialScope = GlxDocumentScope & { pageId: string }
type Props = {
  scope: MaterialScope
  item: MaterialItem
  asset?: Uint8Array | string
  target?: LessonMaterialTarget
  measure?: boolean
  measured(path: string, seconds: number | null): void
  imageSize?(path: string, width: number, height: number): void
}

function MaterialImage({ item, target, asset, imageSize, measure }: Props) {
  const [url, load] = useState(''), [error, warn] = useState('')
  useEffect(() => {
    let cancelled = false, src = ''
    async function prepare() {
      let bytes = asset, mime = fileResourceMime(item.path)
      if (item.fragment && target) {
        const { record, part } = item.fragment
        const result = await window.desktopAPI!.lessonMaterials!.read(target, {
          id: record.id, extractionVersion: record.extractionVersion, fragmentIds: [part.id],
        })
        const image = result.assets.find(a => a.id === part.assetId)
        if (image) { bytes = image.bytes; mime = image.mime }
      }
      if (cancelled) return
      if (!bytes) throw new Error('图像暂不可用。')
      src = URL.createObjectURL(new Blob([typeof bytes === 'string' ? bytes : bytes.slice().buffer as ArrayBuffer], { type: mime }))
      load(src)
    }
    void prepare().catch(e => { if (!cancelled) warn(e.message) })
    return () => { cancelled = true; if (src) URL.revokeObjectURL(src) }
  }, [asset, item.path, target])
  return url ? <img hidden={measure} src={url} alt={item.title} onLoad={e => {
    const { naturalWidth, naturalHeight } = e.currentTarget
    imageSize?.(item.path, naturalWidth, naturalHeight)
  }} onError={() => imageSize?.(item.path, 0, 0)} /> : measure ? null : <small>{error || '正在读取图片…'}</small>
}

function OriginalPreview({ item, scope, measure, measured }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, load] = useState(''), [issue, warn] = useState('')
  const media = playable(item)
  useEffect(() => {
    let cancelled = false
    const request = window.desktopAPI?.glx
    function receive(event:MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'glx.media.metadata') return
      if (event.data.failed) measured(item.path, null)
      else if (Number.isFinite(event.data.duration)) measured(item.path, event.data.duration)
    }
    if (media) window.addEventListener('message', receive)
    if (request) void request({ type:'preview', ...scope, path:item.path, editing:false })
      .then(src => { if (!cancelled) load(src) }, error => {
        if (cancelled) return
        warn(error.message)
        if (media) measured(item.path, null)
      })
    else warn('预览服务不可用。')
    const timer = measure ? window.setTimeout(() => measured(item.path, null), 7000) : undefined
    return () => {
      cancelled = true
      clearTimeout(timer)
      window.removeEventListener('message', receive)
    }
  }, [scope, item.path, measure, measured, media])
  // Metadata probes and the active player each use an isolated, non-autoplay
  // preview. Web originals render without running their business handlers.
  return url ? <iframe sandbox={media ? 'allow-scripts' : ''} hidden={measure} ref={frame}
    title={(measure ? '读取时长 · ' : '预览 · ') + item.title} src={url}
    onLoad={() => { if (media) frame.current?.contentWindow?.postMessage({ type:'glx.media.audition' }, '*') }} />
    : measure ? null : <small>{issue || '正在载入预览…'}</small>
}

export function GlxMaterialPreview(props: Props) {
  const { item } = props
  if (item.kind === '图片') return <MaterialImage {...props} />
  if (playable(item) || ['Office','网页'].includes(item.kind)) return <OriginalPreview {...props}/>
  return <pre>{item.body || item.title}</pre>
}
