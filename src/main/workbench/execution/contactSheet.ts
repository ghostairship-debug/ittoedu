import { getImageDecoder } from '../imageDecoder'

export function contactSheetFrameBudget(duration?: number): number {
  // Keep short reviews compact. As length grows, add samples at a slower rate.
  return duration && duration > 0 ? Math.max(4, Math.ceil(Math.min(duration / 8, Math.sqrt(duration)))) : 6
}

type Sheet = { mimeType: 'image/jpeg'; bytes: Uint8Array; width: number; height: number; labels: string[] }

export async function stitchContactSheets(frames: ReadonlyArray<{ label: string; bytes: Uint8Array }>,
  { tileWidth = 480, tileHeight = 270, maxPerSheet = 6 }: {
    tileWidth?: number; tileHeight?: number; maxPerSheet?: number
  } = {}): Promise<Sheet[]> {
  if (!Number.isInteger(maxPerSheet) || maxPerSheet < 1) throw new Error('每张接触表的帧数必须是正整数')
  const sharp = getImageDecoder()
  const sheets: Sheet[] = []
  const bar = 28
  const background = '#172133'
  for (let offset = 0; offset < frames.length;) {
    const remaining = frames.length - offset
    const count = Math.ceil(remaining / Math.ceil(remaining / maxPerSheet))
    const batch = frames.slice(offset, offset + count)
    const columns = count <= 4 ? 2 : 3
    const width = columns * tileWidth
    const height = Math.ceil(count / columns) * (tileHeight + bar)
    const layers = await Promise.all(batch.map(async ({ label, bytes }, i) => {
      const left = i % columns * tileWidth
      const top = Math.floor(i / columns) * (tileHeight + bar)
      const text = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      const title = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tileWidth}" height="${bar}">
        <text x="10" y="20" fill="white" font-family="sans-serif" font-size="18">${text}</text></svg>`)
      const image = await sharp(bytes).resize(tileWidth, tileHeight, { fit: 'contain', background }).png().toBuffer()
      return [{ input: title, left, top }, { input: image, left, top: top + bar }]
    }))
    const bytes = await sharp({ create: { width, height, channels: 3, background } })
      .composite(layers.flat()).jpeg({ quality: 82 }).toBuffer()
    sheets.push({ mimeType: 'image/jpeg', bytes, width, height, labels: batch.map(frame => frame.label) })
    offset += count
  }
  return sheets
}
