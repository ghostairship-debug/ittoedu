import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'

export function htmlAuthorReadHint(source: string) {
  return source.includes(HTML_AUTHORING_DATA_ID)
    ? { authorView: 'file.read 加 view:"author" 可直接看创作源码和手改，省去果铃回放脚本。' } : undefined
}

/** Keep the actual source and version authoritative for patches and export.
 * Only the explicitly requested author view omits the software wrappers. */
export function htmlAuthorRead(source: string) {
  if (!source.includes(HTML_AUTHORING_DATA_ID)) return { source }
  const analysis = analyzeHtmlAuthoringRecords(source)
  const edits = Object.entries(analysis.authoringRecords).map(([key, { kind, overrides, scope, binding }]) => ({
    key, kind, scope, element: binding.path.at(-1)?.attributes,
    text: overrides.text, style: overrides.style, geometry: overrides.geometry, ...(overrides.src && { imageReplaced: true }),
  }))
  if (!edits.length) return { source }
  return { source: analysis.source, authoring: { edits, rawLength: source.length,
    note: '此视图省略回放脚本和手改数据。保留 data-cw-author-key，在原文件用 file.patch 唯一 oldText 或 file.write replace。range 以完整原文为准。交付请从当前文档保存或导出。' } }
}
