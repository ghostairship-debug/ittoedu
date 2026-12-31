import type { VisualRegion } from '../../../shared/workbench/visualRegion'
import { intersection } from './regionGeometry'

async function decoded(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

/** Map the isolated page back to the original editor view. The clean PNG already
 * carries the exact selection alpha, including erased holes and separate strokes. */
export async function replayRegion(requestId: string, region: VisualRegion, cleanUrl: string, start: number, end: number) {
  const { replayView, documentId, revision, crop } = region
  const sample = window.desktopAPI?.sampleRegionFrames
  if (!sample || !replayView || !documentId || revision === undefined) throw new Error('此画面无法复演。')
  const { epoch, viewport, box } = replayView
  if (!intersection(crop, box)) throw new Error('选区在网页外，请重新选取网页内容。')
  const [base, result] = await Promise.all([
    decoded(cleanUrl),
    sample({ requestId, documentId, epoch, revision, viewport, linkedSourceVersion: replayView.linkedSourceVersion,
      seconds: start === end ? [start] : [start, end] }),
  ])
  if (result.linkedSourceVersion !== replayView.linkedSourceVersion) throw new Error('网页关联文件已更改，请重新选取。')
  if (!result.frames.length) throw new Error('未取到复演画面。')
  const canvas = document.createElement('canvas')
  const sx = (canvas.width = base.naturalWidth) / crop.width
  const sy = (canvas.height = base.naturalHeight) / crop.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法生成对照图片。')
  const frames = []
  for (const { url, seconds } of result.frames) {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.globalCompositeOperation = 'source-over'
    ctx.drawImage(await decoded(url), (box.x - crop.x) * sx, (box.y - crop.y) * sy, box.width * sx, box.height * sy)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(base, 0, 0)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('无法保存对照图片。')
    frames.push({ seconds, bytes: new Uint8Array(await png.arrayBuffer()) })
  }
  return { frames, warnings: result.warnings }
}
