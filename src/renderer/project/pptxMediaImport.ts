import { readMediaMetadata } from './mediaMetadata'
import { pptxRelationshipId, xmlAll, xmlFirst, type PptxImportIssue, type PptxPackage } from './pptxPackage'

const types: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
}

/** Inspect a local embedded part at most once. Keep the original even when
 * this browser cannot play the codec. Never fetch an external source. */
export function pptxMediaInspector(pkg: PptxPackage) {
  const seen = new Map<string, Promise<unknown>>()
  return async (slide: Document, part: string, page: number, issues: PptxImportIssue[]) => {
    for (const pic of xmlAll(slide, 'pic')) {
      const video = xmlFirst(pic, 'videoFile')
      const media = video ?? xmlFirst(pic, 'audioFile')
      if (!media) {
        const blip = xmlFirst(pic, 'blip')
        const id = blip && pptxRelationshipId(blip, 'embed')
        const target = id && pkg.relationships(part).find(item => item.id === id && !item.external)
        if (id && (!target || !pkg.files[target.target]?.byteLength))
          issues.push({ page, type: '图片', message: '缺少嵌入图片，请核对原件。' })
        continue
      }
      const name = xmlFirst(pic, 'cNvPr')?.getAttribute('name') || '媒体'
      const rel = pkg.relationships(part).find(item => item.id === pptxRelationshipId(media, 'link'))
      const mime = rel && types[rel.target.split('.').at(-1)!.toLowerCase()]
      const kind = video ? 'video' : 'audio'
      if (!rel || rel.external || !pkg.files[rel.target]?.byteLength || !mime?.startsWith(kind + '/')) {
        issues.push({ page, type: '媒体', message: name + ' 的本地媒体不可用，请在原件中核对。' })
        continue
      }
      if (!seen.has(rel.target)) seen.set(rel.target, readMediaMetadata(pkg.files[rel.target], mime, kind))
      try { await seen.get(rel.target) }
      catch { issues.push({ page, type: '媒体编码', message: name + ' 当前无法解码，已保留原件。' }) }
    }
  }
}
