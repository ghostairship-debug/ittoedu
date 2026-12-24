import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'
import { readHtmlTextRegion } from '../../shared/html/liveEdit'
import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { inspectLocalText, mayHaveHtmlLocalText, nativeHtmlOrigin } from './htmlLocalText'

export function htmlAuthorReadHint(source: string) {
  return source.includes(HTML_AUTHORING_DATA_ID) || mayHaveHtmlLocalText(source)
    ? { authorView: 'file.read 加 view:"author" 可直接看创作源码和手改，省去果铃回放脚本。' } : undefined
}

/** Keep the actual source and version authoritative for patches and export. */
export function htmlAuthorRead(source: string, draft = false, focus = '') {
  const local = inspectLocalText(source, focus)
  const localText = local?.summary
  const analysis = source.includes(HTML_AUTHORING_DATA_ID) ? analyzeHtmlAuthoringRecords(source) : undefined
  if (!analysis && !localText) return { source }
  const edits = Object.entries(analysis?.authoringRecords ?? {}).map(([key, { kind, overrides, scope, binding }]) => ({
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
  const omitted = [...(analysis?.omitted ?? [])]
  let clean = analysis?.source ?? source
  if (localText && !localText.warning) {
    try {
      const region = readHtmlTextRegion(source)
      if (region) {
        const { from, to } = authorPageRange({ omitted }, { from: region.start, to: region.end })
        clean = clean.slice(0, from) + clean.slice(to)
        omitted.push(region)
        omitted.sort((a, b) => a.start - b.start)
      }
    } catch { /* Keep unrecognised source available for manual recovery. */ }
  }
  if (!omitted.length && !localText) return { source }
  // Only the bounded authoring object goes over the wire. Search can still
  // find any saved display string, even when omitted from the summary.
  return { source: clean, omitted, localRows: local?.rows, authoring: { edits, rawLength: source.length, ...(localText && { localText }),
    ...(edits.some(edit => edit.text !== undefined) && { textEffect: 'text 仅覆盖画面文字，不改程序数据。'
      + (edits.some(edit => edit.detachedText !== undefined) ? '含 detachedText 的手改未接回，保留供恢复。' : '')
      + (edits.some(edit => edit.textRevision) ? '对应来源和实例显示 textRevision.baseline 时用该项的 text，缺省则显示原文。' : '') }),
    note: localText ? 'localText 是人工局部显示记录。局改用唯一原生源码，保留局部差异，不改记录及回放脚本。精确范围依 view="raw" 原文。'
      : draft ? '已省略软件回放脚本，保留手改。局改用文档 target 与唯一原文。完整原文用 file.read 传 target 和 view="raw" 读取，range 以完整原文为准。'
      : '已省略回放脚本，手改见 edits。保留 data-cw-author-key。局改用 file.patch 唯一原文，range 依 view="raw" 完整原文。交付用保存或导出。' } }
}

/** The author view of a native frame is decoded. Its offsets belong to the
 * child only. Keep htmlAuthorRead and rawPageRange on the original document
 * for write matching, and report the complete raw size for whole-file grants. */
export function htmlAuthorReadForEditing(source: string, draft = false, focus = '') {
  const page = nativeFrameSource(source)
  const view = htmlAuthorRead(page?.html ?? source, draft, focus)
  const embedded = page && nativeHtmlOrigin(page.key)
  const authoring = embedded
    ? { ...view.authoring, edits: view.authoring?.edits ?? [], rawLength: source.length, embedded, note: embedded.note }
    : view.authoring
  return { ...view, embedded, authoring }
}

// These are two views of one immutable revision. Use the exact skipped
// intervals, even if the same text occurs in both the page and its records.
type Range = { from: number; to: number }
type View = { omitted?: readonly { start: number; end: number }[] }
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
