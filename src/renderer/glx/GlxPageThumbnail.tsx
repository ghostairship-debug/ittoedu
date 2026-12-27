import { useEffect, useMemo, useRef, useState } from 'react'
import { backgroundForPage, blocksForPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { representative, viewRepresentative, type Thumbnail } from './glxRepresentative'
import { useGlxViewThumbnail } from './useGlxViewThumbnail'
import { useGlxPageIndex } from './glxSharedPageSource'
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
function staticOriginal(files: ProjectData['files'], path: string, width: number, height: number, target?: Thumbnail, page?: Page) {
  const source = files[path]
  if (!/\.html?$/i.test(path) || typeof source !== 'string') return image(files, path)
  const template = document.createElement('template')
  const display = (target && representative(source, target)) ?? (page && viewRepresentative(files, page))
  const fragment = template.content
  if (display?.summary) {
    const summary = document.createElement('article')
    const size = Math.min(width / 14, height / 8)
    summary.style.cssText = 'padding:5% 7%;background:#f6f8fc;color:#253148;box-sizing:border-box;height:100%;overflow:hidden;overflow-wrap:anywhere;font:650 ' + size + 'px/1.18 sans-serif'
    summary.style.borderTop = size / 2 + 'px solid ' + (display.color ?? 'hsl(' + (202 + (page?.view?.index ?? 0) * 41) % 360 + ',54%,53%)')
    const label = document.createElement('div')
    label.style.cssText = 'color:#526c8b;font-size:52%;margin-bottom:2%'
    label.textContent = display.label ? display.label + ' · 提要' : '页面提要'
    summary.append(label, display.summary)
    if (display.excerpt) {
      const detail = document.createElement('div')
      detail.style.cssText = 'color:#425570;font-size:58%;line-height:1.35;font-weight:400;margin-top:3%'
      detail.textContent = display.excerpt
      summary.append(detail)
    }
    fragment.append(summary)
  } else template.innerHTML = display?.projection ?? source
  const selected = page?.view && display?.projection && fragment.querySelector<HTMLElement>('[data-glx-thumbnail-page]')
  if (selected) {
    selected.removeAttribute('data-glx-thumbnail-page')
    for (let node: HTMLElement | null = selected; node; node = node.parentElement) {
      node.hidden = false
      if (node.hasAttribute('aria-hidden')) node.setAttribute('aria-hidden', 'false')
      node.classList.remove('past', 'future', 'inactive')
      node.classList.add('active', 'present')
      node.style.setProperty('visibility', 'visible', 'important')
      node.style.setProperty('opacity', '1', 'important')
      node.style.setProperty('transform', 'none', 'important')
      if (node.style.display === 'none') node.style.removeProperty('display')
      if (page?.view?.kind === 'reveal' && node.localName === 'section') node.style.setProperty('display', 'block', 'important')
    }
  }
  fragment.querySelectorAll('script, iframe, frame, object, embed, base, meta, title, video, audio, source').forEach(n => n.remove())
  // Keep original image bytes out of the DOM and XML serializer. The only
  // substitutions below are our own encoded data URLs, never author markup.
  const images: string[] = []
  const marker = crypto.randomUUID()
  fragment.querySelectorAll('img').forEach(node => {
    node.removeAttribute('srcset')
    const src = node.getAttribute('src')
    if (!src) return
    if (src.startsWith('data:image/')) {
      // Avoid serializing and percent-encoding embedded pictures a second
      // time. Only splice XML-safe data back into the inert SVG image.
      if (src.length >= 128 * 1024 && !/[^A-Za-z0-9.+,;:/=_-]/.test(src))
        node.setAttribute('src', marker + images.push(src))
      return
    }
    node.removeAttribute('src')
    const resolved = localPath(path, src)
    const url = resolved && image(files, resolved)
    if (url) node.setAttribute('src', marker + images.push(url))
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
  if (!images.length) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  const parts = svg.split(new RegExp(marker + '([0-9]+)'))
  for (let i = 1; i < parts.length; i += 2) parts[i] = images[Number(parts[i]) - 1]
  return new Blob(parts, { type: 'image/svg+xml;charset=utf-8' })
}

function Original({ files, path, width, height, target, page }: {
  files: ProjectData['files']; path: string; width: number; height: number; target?: Thumbnail; page?: Page
}) {
  const drawing = useMemo(() => {
    try { return staticOriginal(files, path, width, height, target, page) } catch { return undefined }
  }, [files, path, width, height, target, page])
  const [objectUrl, setObjectUrl] = useState<string>()
  useEffect(() => {
    if (!(drawing instanceof Blob)) return
    const url = URL.createObjectURL(drawing)
    setObjectUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [drawing])
  const url = drawing instanceof Blob ? objectUrl : drawing
  const [failed, fail] = useState<string>()
  if (url && failed !== url) return <img draggable={false} alt="" src={url} onError={() => fail(url)} />
  const kind = path.split('.').at(-1)?.toUpperCase()
  return <span className="glx-rail-fallback" data-kind={kind}><span>{kind}</span></span>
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
  const snapshot = page.thumbnail ? undefined : thumbnail
  const wantView = visible && !snapshot && !page.thumbnail
  const ready = useGlxPageIndex(project.files, wantView && page.view ? page.path : undefined)
  const visited = useGlxViewThumbnail(ref, ready && wantView, project.files, page)
  const state = page.thumbnail?.kind === 'state'
    ? project.canvas.states.find(s => s.pageId === page.id && s.id === page.thumbnail?.id)
    : project.canvas.states.find(s => s.pageId === page.id && s.initial)
  const { color, image: background } = backgroundForPage(project, page, state)
  const layers = visible && !snapshot ? blocksForPage(project, page.id).filter(b => state || b.stepSourceId ? blockVisibleForReader(b, state) : !b.hidden) : []
  return <span className="glx-rail-preview" ref={ref} aria-hidden>
    <span className="glx-rail-thumbnail" style={{ aspectRatio: page.width / page.height, backgroundColor: color }}>
      {visible && (snapshot ? <img src={snapshot} draggable={false} alt="" /> : <>
        {background && <Original files={project.files} path={background} width={page.width} height={page.height} />}
        {!ready ? null : visited ? <img src={visited} draggable={false} alt="" /> :
          <Original files={project.files} path={page.path} width={page.width} height={page.height} target={page.thumbnail} page={page.view ? page : undefined} />}
        {layers.map(({ id, path, frame: f, rotation, opacity }) => <span key={id} style={{
          position: 'absolute', left: f.x / page.width * 100 + '%', top: f.y / page.height * 100 + '%',
          width: f.w / page.width * 100 + '%', height: f.h / page.height * 100 + '%', opacity,
          transform: rotation ? 'rotate(' + rotation + 'deg)' : undefined,
        }}><Original files={project.files} path={path} width={f.w} height={f.h} /></span>)}
      </>)}
    </span>
  </span>
}
