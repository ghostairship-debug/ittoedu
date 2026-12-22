import { useEffect, useMemo, useRef, useState } from 'react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { bytesToDataUrl } from '../export/base64'
import type { Page } from './glxPageOperations'

function image(files: ProjectData['files'], path: string) {
  const value = files[path]
  const type = path.split('.').at(-1)?.toLowerCase()
  if (typeof value === 'string' && type === 'svg') return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(value)
  if (!type || !/^(?:png|jpe?g|gif|webp|avif|svg)$/.test(type) || !(value instanceof Uint8Array)) return
  return bytesToDataUrl(value, 'image/' + (type === 'jpg' ? 'jpeg' : type === 'svg' ? 'svg+xml' : type))
}

function localPath(path: string, reference: string) {
  const url = new URL(reference, 'https://local.invalid/' + path)
  if (url.origin === 'https://local.invalid') return decodeURIComponent(url.pathname.slice(1))
}

// Render markup in an SVG image, never as a live document in the authoring
// window. The template stays inert. Leave offscreen pages unparsed.
function staticOriginal(files: ProjectData['files'], path: string, width: number, height: number) {
  const source = files[path]
  if (!/\.html?$/i.test(path) || typeof source !== 'string') return image(files, path)
  const template = document.createElement('template')
  template.innerHTML = source
  const fragment = template.content
  fragment.querySelectorAll('script, iframe, frame, object, embed, base, meta, title, video, audio, source').forEach(n => n.remove())
  fragment.querySelectorAll('img').forEach(node => {
    node.removeAttribute('srcset')
    const src = node.getAttribute('src')
    if (!src || src.startsWith('data:image/')) return
    node.removeAttribute('src')
    const resolved = localPath(path, src)
    const url = resolved && image(files, resolved)
    if (url) node.setAttribute('src', url)
  })
  fragment.querySelectorAll('link').forEach(node => {
    const ref = node.getAttribute('href')
    const resolved = ref && localPath(path, ref)
    const css = resolved ? files[resolved] : null
    if (node.rel === 'stylesheet' && typeof css === 'string') {
      const style = fragment.ownerDocument.createElement('style')
      style.textContent = css
      node.replaceWith(style)
    } else node.remove()
  })
  if (!fragment.textContent?.trim() && !fragment.querySelector('img,svg')) return
  const markup = new XMLSerializer().serializeToString(fragment)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%"><body xmlns="http://www.w3.org/1999/xhtml" style="margin:0;width:100%;height:100%"><style>*{animation:none!important;transition:none!important}</style>${markup}</body></foreignObject></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

function Original({ files, path, width, height }: {
  files: ProjectData['files']; path: string; width: number; height: number
}) {
  const url = useMemo(() => {
    try { return staticOriginal(files, path, width, height) } catch { return undefined }
  }, [files, path, width, height])
  const [failed, fail] = useState<string>()
  return url && failed !== url ? <img draggable={false} alt="" src={url} onError={() => fail(url)} />
    : <span className="glx-rail-fallback">{path.split('.').at(-1)?.toUpperCase()}</span>
}

export function GlxPageThumbnail({ page, project, thumbnail }: { page: Page; project: ProjectData; thumbnail?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, show] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return
    const watcher = new IntersectionObserver(([item]) => show(item.isIntersecting), { rootMargin: '120px' })
    watcher.observe(ref.current)
    return () => watcher.disconnect()
  }, [])
  const color = page.background?.color ?? project.deck.background?.color
  const background = page.background?.image ?? project.deck.background?.image
  const layers = visible && !thumbnail ? blocksForPage(project, page.id).filter(b => !b.hidden) : []
  return <span className="glx-rail-preview" ref={ref} aria-hidden>
    <span className="glx-rail-thumbnail" style={{ aspectRatio: page.width / page.height, backgroundColor: color }}>
      {visible && (thumbnail ? <img src={thumbnail} draggable={false} alt="" /> : <>
        {background && <Original files={project.files} path={background} width={page.width} height={page.height} />}
        <Original files={project.files} path={page.path} width={page.width} height={page.height} />
        {layers.map(({ id, path, frame: f, rotation, opacity }) => <span key={id} style={{
          position: 'absolute', left: f.x / page.width * 100 + '%', top: f.y / page.height * 100 + '%',
          width: f.w / page.width * 100 + '%', height: f.h / page.height * 100 + '%', opacity,
          transform: rotation ? 'rotate(' + rotation + 'deg)' : undefined,
        }}><Original files={project.files} path={path} width={f.w} height={f.h} /></span>)}
      </>)}
    </span>
  </span>
}
