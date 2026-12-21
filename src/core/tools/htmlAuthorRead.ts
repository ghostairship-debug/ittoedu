import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'

export function htmlAuthorReadHint(source: string) {
  return source.includes(HTML_AUTHORING_DATA_ID)
    ? { authorView: 'file.read 加 view:"author" 可直接看创作源码和手改，省去果铃回放脚本。' } : undefined
}

/** Keep the actual source and version authoritative for patches and export. */
export function htmlAuthorRead(source: string, draft = false) {
  if (!source.includes(HTML_AUTHORING_DATA_ID)) return { source }
  const analysis = analyzeHtmlAuthoringRecords(source)
  const edits = Object.entries(analysis.authoringRecords).map(([key, { kind, overrides, scope, binding }]) => ({
    key, kind, scope, element: binding.path.at(-1)?.attributes,
    // Anonymous generated captions need their owning control as much as moved blocks do.
    ...((overrides.geometry || overrides.inlineImage || overrides.text !== undefined) && { path: binding.path }),
    // Dynamic text can differ from both the initial markup and its current
    // display. The captured value identifies what the human actually edited.
    ...(overrides.text !== undefined && { textIndex: binding.textIndex, baseline: binding.baseline, text: overrides.text }),
    // An old, unbound revision is only available for recovery.
    ...(binding.textRevision && binding.textVersion && { textRevision: binding.textRevision }),
    ...(binding.textRevision && !binding.textVersion && { detachedText: binding.textRevision.text ?? overrides.text ?? binding.baseline }),
    ...(overrides.inlineImage && { baseline: binding.baseline, inlineImage: {
      alt: overrides.inlineImage.alt, width: overrides.inlineImage.width, side: overrides.inlineImage.side,
      ...(overrides.inlineImage.free && { free: overrides.inlineImage.free }),
    } }),
    style: overrides.style, geometry: overrides.geometry, ...(overrides.src && { imageReplaced: true }),
  }))
  if (!analysis.omitted.length) return { source }
  return { source: analysis.source, omitted: analysis.omitted, authoring: { edits, rawLength: source.length,
    ...(edits.some(edit => edit.text !== undefined) && { textEffect: 'text 仅覆盖画面文字，不改程序数据。'
      + (edits.some(edit => edit.detachedText !== undefined) ? '含 detachedText 的手改未接回，保留供恢复。' : '')
      + (edits.some(edit => edit.textRevision) ? '对应来源和实例显示 textRevision.baseline 时用该项的 text，缺省则显示原文。' : '') }),
    note: draft ? '已省略软件回放脚本，保留手改。局改用文档 target 与唯一原文。完整原文用 file.read 传 target 和 view="raw" 读取，range 以完整原文为准。'
      : '已省略回放脚本，手改见 edits。保留 data-cw-author-key。局改用 file.patch 唯一原文，range 依 view="raw" 完整原文。交付用保存或导出。' } }
}

// These are two views of one immutable revision. Use the exact skipped
// intervals, even if the same text occurs in both the page and its records.
type Range = { from: number; to: number }
type View = ReturnType<typeof htmlAuthorRead>
export function rawPageRange({ omitted }: View, { from, to }: Range): Range {
  for (const { start, end } of omitted ?? []) {
    if (from >= start) {
      from += end - start
      to += end - start
    } else if (to > start) to += end - start
  }
  return { from, to }
}

export function authorPageRange({ omitted }: View, { from, to }: Range): Range {
  const offset = (at: number) => (omitted ?? []).reduce((value, { start, end }) =>
    value - Math.max(0, Math.min(at, end) - start), at)
  return { from: offset(from), to: offset(to) }
}
