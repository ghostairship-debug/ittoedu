import { unzipSync } from 'fflate'
import { newProgramMemberIssue, programMemberPath } from '../../core/course/embeddedProgramFiles'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'
import { equalComponentValue } from '../../shared/componentValue'
import { workbookMergeCopies } from '../../shared/workbench/workbookRuntime'
import { planProgramScriptMerge } from '../../shared/html/programScriptMerge'
import { mergedDocumentSource, type DocumentSourceMerge } from '../../shared/document/sourceMerge'
import { planProgramMemberMerge } from './programMemberMerge'

type TextRebinding = { key: string; from: string; to: string }
export type CopyEdit = { path: string; before?: string; next: string; rebindings?: TextRebinding[] }
export type CopyComparison = {
  path: string; before?: string; plan: DocumentSourceMerge; changedSnapshot: boolean; selected: boolean
  rebindings?: TextRebinding[]
}

// An exported canvas copy replays edits that the GLX owns outside the HTML.
// Compare the author's sources. A changed binding baseline follows the source
// while the current text, style and position still belong to the canvas.
function entryCopies(base: string, local: string, incoming: string):
  ReturnType<typeof workbookMergeCopies> & { rebindings?: TextRebinding[] } {
  const copies = workbookMergeCopies(base, local, incoming)
  if (local.includes(HTML_AUTHORING_DATA_ID) || !copies.original.includes(HTML_AUTHORING_DATA_ID)
    || !copies.revised.includes(HTML_AUTHORING_DATA_ID)) return copies
  const a = analyzeHtmlAuthoringRecords(copies.original), b = analyzeHtmlAuthoringRecords(copies.revised)
  if (!equalComponentValue(a.frameSources, b.frameSources)) return copies
  const rebindings: TextRebinding[] = []
  const records = { ...a.authoringRecords }
  for (const [key, old] of Object.entries(records)) {
    const next = b.authoringRecords[key]
    if (old.kind !== 'text' || !next || old.binding.baseline === next.binding.baseline) continue
    rebindings.push({ key, from: old.binding.baseline, to: next.binding.baseline })
    records[key] = { ...old, binding: { ...old.binding, baseline: next.binding.baseline } }
  }
  // Actual edits to the portable overrides must remain visible to the merge.
  if (!equalComponentValue(records, b.authoringRecords)) return copies
  return { ...copies, original: a.source, revised: b.source, rebindings }
}

function decode(path: string, bytes: Uint8Array, html: boolean) {
  const { text, notices } = decodeHtmlSource(bytes, html)
  if (notices.length) throw new Error(path + ' · ' + notices.join(' '))
  return text
}

function unpack(bytes: Uint8Array, entry: string) {
  const seen = new Set<string>()
  const files = unzipSync(bytes, { filter({ name }) {
    if (name.endsWith('/') || /(^|\/)(node_modules|\.git|__MACOSX)(\/|$)/.test(name)) return false
    if (seen.has(name)) throw new Error('压缩包内路径重复，请核对 ' + name)
    seen.add(name)
    return programMemberPath(name)
  } })
  // A folder zipped from its parent can also contain dist/index.html.
  // Strip only a common wrapper, never promote an unrelated nested page.
  const names = Object.keys(files)
  const prefix = files[entry] ? '' : names.filter(p => p.endsWith('/' + entry))
    .map(path => path.slice(0, -entry.length)).find(root => names.every(name => name.startsWith(root))) ?? ''
  return new Map(Object.entries(files).filter(([name]) => name.startsWith(prefix))
    .map(([name, data]) => [name.slice(prefix.length), data]))
}

/** Compare the two handed-off copies first. An unchanged exported member
 * must never replace a later canvas edit or a newer project reading. */
export function compareProgramCopies(entry: string, members: string[], single: string, base: Uint8Array,
  incoming: Uint8Array, current: (path: string) => string, protectedPath?: string) {
  const original = single ? new Map([[single, base]]) : unpack(base, entry)
  const returned = single ? new Map([[single, incoming]]) : unpack(incoming, entry)
  const comparisons: CopyComparison[] = [], notices: string[] = []
  const paths = new Set([entry, ...members])
  if (!single && !original.has(entry)) throw new Error('取出时的 ZIP 中找不到入口 ' + entry)
  for (const [path, bytes] of returned) {
    const prior = original.get(path)
    if (prior && prior.length === bytes.length && prior.every((b, i) => b === bytes[i])) continue
    if (protectedPath && path.toLowerCase() === protectedPath.toLowerCase()) {
      notices.push(path + ' 的读数由工作簿维护，请从原表核对修改。')
      continue
    }
    if (Boolean(prior) !== paths.has(path)) {
      notices.push(path + ' 缺少对应的取出版本或工程文件，已跳过。')
      continue
    }
    if (!prior && newProgramMemberIssue(path, paths)) { notices.push('未加入 ' + path); continue }
    const html = path === entry
    try {
      const revised = decode(path, bytes, html)
      const initial = prior ? decode(path, prior, html) : ''
      if (prior && initial === revised) continue
      const before = prior ? current(path) : undefined
      const copies = html ? entryCopies(initial, before!, revised) : undefined
      const plan = copies ? planProgramScriptMerge(copies.original, before!, copies.revised, 'html')
        : planProgramMemberMerge(path, initial, before ?? '', revised)
      comparisons.push({ path, before, plan, changedSnapshot: !!copies?.changedSnapshot, selected: !!prior,
        rebindings: copies?.rebindings })
    } catch (error) {
      if (single) throw error
      notices.push(path + ' 已跳过。' + (error instanceof Error ? error.message : String(error)))
    }
  }
  return { comparisons, notices }
}

export function resolvedCopyEdits(rows: CopyComparison[]): CopyEdit[] {
  const edits: CopyEdit[] = rows.filter(row => row.selected).map(({ path, before, plan }) =>
    ({ path, before, next: mergedDocumentSource(plan) })).filter(row => row.before !== row.next)
  // The replay lives in the entry, but the label can come from any member.
  // Follow the actual accepted replacement after file and conflict choices.
  for (const change of rows.flatMap(row => row.rebindings ?? [])) {
    const { from, to } = change
    const replacement = edits.find(edit => edit.before?.includes(from) && !edit.next.includes(from)
      && edit.next.includes(to) && !edit.before.includes(to))
    if (replacement) (replacement.rebindings ??= []).push(change)
  }
  return edits
}
