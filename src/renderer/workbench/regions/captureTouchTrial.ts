import { visualRegionSchema } from '../../../shared/workbench/visualRegion'
import type { OpenWorkbenchFile } from '../officeFocus'

/** Read the trial the author chose. Its revision and viewport are independent of the editor. */
export async function captureTouchTrial(file: OpenWorkbenchFile & { documentId: string }) {
  const { documentId } = file
  const shot = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.touch-capture', documentId })
  const { width, height, contact, revision, capturedAt } = shot
  const image = new Image()
  image.src = shot.dataUrl
  await image.decode()
  const lines = ['触摸试用   ' + width + ' × ' + height + '   修订 ' + revision]
  if (contact) {
    const { down, up, moves, clickOnOtherTarget } = contact
    lines.push('按下  (' + down.at.join(', ') + ')   ' + down.on)
    if (moves) lines.push('移动  ' + moves + ' 次')
    if (up) lines.push('抬起  (' + up.at.join(', ') + ')   ' + up.on)
    if (contact.cancelled) lines.push('触摸取消')
    if (clickOnOtherTarget) lines.push('点击  ' + clickOnOtherTarget)
  }
  const canvas = document.createElement('canvas')
  const scale = Math.min(2, image.naturalWidth / width)
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round((height + 20 + lines.length * 24) * scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  ctx.drawImage(image, 0, 0, width, height)
  ctx.fillStyle = '#142236'
  ctx.fillRect(0, height, width, canvas.height)
  ctx.font = '14px "Microsoft YaHei", sans-serif'
  lines.forEach((line, i) => {
    ctx.fillStyle = !i ? '#a6e8dc' : '#fff'
    ctx.fillText(line, 14, height + 26 + i * 24, width - 28)
  })
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve))
  if (!blob) throw new Error('生成触摸试用截图失败。')
  const region = visualRegionSchema.parse({ mode: 'rectangle', pageName: '触摸试用',
    documentId, revision, file: file.name?.split(/[\\/]/).at(-1)?.slice(0, 256) || undefined,
    viewport: { width, height }, crop: { x: 0, y: 0, width, height }, capturedAt, candidates: [] })
  return { bytes: new Uint8Array(await blob.arrayBuffer()), region }
}
