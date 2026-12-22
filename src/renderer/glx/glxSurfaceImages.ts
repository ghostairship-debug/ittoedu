import { useLayoutEffect, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { blockScale } from '../../shared/workbench/glxBlockDisplay'
import { imageAppearance, imageStyles, isGlxImage } from '../../shared/workbench/glxImageDisplay'

type Block = ProjectData['canvas']['blocks'][number]

function urlOf(path: string, source: string | Uint8Array) {
  const part = typeof source === 'string' ? source : new Uint8Array(source)
  return URL.createObjectURL(new Blob([part], { type: fileResourceMime(path) }))
}

export function useProjectBackground(path: string | undefined, files: ProjectData['files']) {
  const file = path && files[path]
  const [url, setUrl] = useState<string>()
  useLayoutEffect(() => {
    if (!path || !file) { setUrl(undefined); return }
    const next = urlOf(path, file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [path, file])
  return url
}

// The actual image is in a sandboxed original. Sample only the requested pixel,
// using the same crop, orientation, placement and focus as the image renderer.
function painted(ctx: CanvasRenderingContext2D, source: HTMLImageElement, block: Block, x: number, y: number) {
  const scale = blockScale(block)
  const w = scale?.width ?? block.frame.w, h = scale?.height ?? block.frame.h
  const spec = imageAppearance(block.image)
  if (spec.opacity === 0) return false
  const r = Math.min(spec.cornerRadius, w / 2, h / 2)
  if (r && Math.hypot(Math.max(0, r - Math.min(x, 1 - x) * w), Math.max(0, r - Math.min(y, 1 - y) * h)) > r) return false
  const { image } = imageStyles({ w, h }, spec)
  const width = parseFloat(image.width) * w / 100, height = parseFloat(image.height) * h / 100
  const fit = (spec.fit === 'cover' ? Math.max : Math.min)(width / source.naturalWidth, height / source.naturalHeight)
  const dw = spec.fit === 'stretch' ? width : source.naturalWidth * fit
  const dh = spec.fit === 'stretch' ? height : source.naturalHeight * fit
  ctx.resetTransform()
  ctx.clearRect(0, 0, 1, 1)
  ctx.translate(.5 + (parseFloat(image.left) / 100 - x) * w, .5 + (parseFloat(image.top) / 100 - y) * h)
  ctx.scale(spec.flipX ? -1 : 1, spec.flipY ? -1 : 1)
  ctx.rotate(spec.rotation * Math.PI / 180)
  ctx.drawImage(source, -width / 2 + (width - dw) * (spec.focusX ?? .5),
    -height / 2 + (height - dh) * (spec.focusY ?? .5), dw, dh)
  return ctx.getImageData(0, 0, 1, 1).data[3] !== 0
}

export function useImageHit(blocks: Block[], files: ProjectData['files'], preview: boolean) {
  const images = useRef(new Map<string, HTMLImageElement>())
  const pixel = useRef<CanvasRenderingContext2D | null>(null)
  useLayoutEffect(() => {
    if (preview) return
    const cache = images.current
    const urls: string[] = []
    for (const { path, hidden } of blocks) {
      if (hidden || cache.has(path) || !files[path] || !isGlxImage(path) || /\.gif$/i.test(path)) continue
      const image = new Image()
      image.src = urlOf(path, files[path])
      urls.push(image.src)
      cache.set(path, image)
    }
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url))
      cache.clear()
    }
  }, [blocks, files, preview])
  return (block: Block, x: number, y: number) => {
    if (block.onClick || block.outlets?.length) return true
    if (block.opacity === 0) return false
    const source = images.current.get(block.path)
    if (!source?.naturalWidth || !source.naturalHeight) return true
    if (!pixel.current) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      pixel.current = canvas.getContext('2d', { willReadFrequently: true })
    }
    try {
      return !pixel.current || painted(pixel.current, source, block, x, y)
    } catch {
      // SVGs with embedded foreign content may disallow reading pixels. Keep the placement selectable.
      images.current.delete(block.path)
      pixel.current = null
      return true
    }
  }
}
