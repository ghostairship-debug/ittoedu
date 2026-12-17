import type { AttachmentReader, AttachmentSnapshot } from './attachments'

/** Only whole original files are eligible. An explicit page selection or
 * a hand-picked representation keeps its own delivery mode. */
export const isOfficeReference = (source: AttachmentSnapshot) =>
  !source.derivedFrom && /\.(docx|pptx|xlsx)$/i.test(source.name) && source.representations[0]?.kind === 'file'

/** The human preview and the opening request use the same compact text.
 * Stop between paragraphs / rows so a cut number never becomes a new value.
 * This bounds only the excerpt, not the original or material.read. */
export async function officeAttachmentPreview(snapshot: AttachmentSnapshot, reader: AttachmentReader, signal?: AbortSignal) {
  const lines: string[] = []
  let room = 2400, slide: number | undefined, truncated = false
  outer: for (const rep of snapshot.representations) {
    if (rep.kind !== 'text') continue
    signal?.throwIfAborted()
    const { bytes } = await reader.readRepresentation(snapshot.id, rep.id, snapshot)
    const text = new TextDecoder().decode(bytes)
    const page = rep.provenance.locator?.page
    if (page && page !== slide) { lines.push('第 ' + page + ' 页'); slide = page }
    for (const line of text.split('\n')) {
      if (line.length + 1 > room) { truncated = true; break outer }
      lines.push(line)
      room -= line.length + 1
    }
  }
  if (!lines.length) lines.push('没有可预览的文字。')
  if (truncated || (snapshot.coverage?.selectedPages && snapshot.coverage.selectedPages.to !== snapshot.coverage.totalPages))
    lines.push('仅列开头，后续内容未展示。')
  if (snapshot.representations.some(rep => rep.kind === 'image')) lines.push('另有图片可按需查看。')
  if (snapshot.gaps.length) lines.push('提取提示：' + [...new Set(snapshot.gaps.map(item => item.message))].slice(0, 3).join(' '))
  return lines.join('\n')
}
