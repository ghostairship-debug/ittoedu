import { unzipSync } from 'fflate'
import { localModulePath } from '../../components/web/moduleGraph'
import { parseSourceSyntax, sourceImports } from '../../core/components/compilation/liveSourceReferences'
import { componentModuleFileExtensions } from '../../core/components/source/moduleSpecifier'
import { newProgramMemberIssue, programMemberPath } from '../../core/course/embeddedProgramFiles'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'
import { equalComponentValue } from '../../shared/componentValue'
import { workbookMergeCopies } from '../../shared/workbench/workbookRuntime'
import { planProgramScriptMerge } from '../../shared/html/programScriptMerge'
import { mergedDocumentSource, planDocumentSourceMerge, type DocumentSourceMerge } from '../../shared/document/sourceMerge'
import { planProgramMemberMerge } from './programMemberMerge'
import { canvasCaptions, programJsxLabels } from '../../core/course/programJsxText'
import type { ComponentAuthoring } from '../../shared/contracts/component-platform'

type TextRebinding = { key: string; from: string; to: string }
export type CopyEdit = { path: string; before?: string; next: string | null; rebindings?: TextRebinding[]
  unplaced?: { key: string; from: string }[] }
export type CopyComparison = {
  path: string; initial?: string; before?: string; remove?: true; plan: DocumentSourceMerge; changedSnapshot: boolean; selected: boolean
  rebindings?: TextRebinding[]
  jsx?: { captions: ReturnType<typeof canvasCaptions>; labels: ReturnType<typeof programJsxLabels> }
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

export function programCopyFiles(entry: string, single: string, bytes: Uint8Array) {
  if (single) return new Map([[single, bytes]])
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

// Set the initial checkboxes once, from the code that would actually be
// adopted. Later explicit choices (including an unchecked dependency) win.
function selectImportedAdditions(rows: CopyComparison[], existing: Set<string>) {
  const added = new Map(rows.filter(row => row.before === undefined).map(row => [row.path, row]))
  if (!added.size) return
  const pending = rows.filter(row => row.selected)
  for (const { path, before, plan } of pending) {
    if (!/\.[cm]?[jt]sx?$/i.test(path) || plan.conflicts.some(c => c.resolution === null)) continue
    const merged = mergedDocumentSource(plan)
    if (merged === before) continue
    for (const specifier of sourceImports(merged, parseSourceSyntax) ?? []) {
      const target = localModulePath(specifier, path)?.split(/[?#]/, 1)[0]
      if (!target || existing.has(target)) continue
      let dependency = added.get(target)
      if (!dependency) {
        const candidates = componentModuleFileExtensions.map(ext => target + ext)
          .filter(file => existing.has(file) || added.has(file))
        if (candidates.length === 1) dependency = added.get(candidates[0]!)
      }
      if (!dependency || dependency.selected) continue
      dependency.selected = true
      pending.push(dependency)
    }
  }
}

/** Compare the two handed-off copies first. An unchanged exported member
 * must never replace a later canvas edit or a newer project reading. */
type CopyInput = Uint8Array | Map<string, Uint8Array>
export function compareProgramCopies(entry: string, members: string[] | undefined, single: string, base: Uint8Array | Map<string, Uint8Array | null>,
  incoming: CopyInput, current: (path: string) => string, protectedPath?: string, records?: ComponentAuthoring['records']) {
  const original = base instanceof Map ? base : programCopyFiles(entry, single, base)
  const returned = incoming instanceof Map ? incoming : programCopyFiles(entry, single, incoming)
  const comparisons: CopyComparison[] = [], notices: string[] = []
  const paths = new Set([entry, ...members ?? []])
  if (!single && !(base instanceof Map) && !original.has(entry)) throw new Error('取出时的 ZIP 中找不到入口 ' + entry)
  if (!single && !members && !returned.has(entry)) throw new Error('外部改后的 ZIP 中找不到入口 ' + entry)
  for (const [path, bytes] of returned) {
    const prior = original.get(path)
    if (prior && prior.length === bytes.length && prior.every((b, i) => b === bytes[i])) continue
    if (protectedPath && path.toLowerCase() === protectedPath.toLowerCase()) {
      notices.push(path + ' 的读数由工作簿维护，请从原表核对修改。')
      continue
    }
    // A standalone page also exports a ZIP, but only owns the entry HTML.
    if (!members && path !== entry) {
      notices.push('单页工程未合回 ' + path + '，请核对网页是否依赖它。')
      continue
    }
    if (prior === null) {
      notices.push(path + ' 有不同的取出版本，暂未合回。')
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
      comparisons.push({ path, initial: prior ? initial : undefined, before, plan, changedSnapshot: !!copies?.changedSnapshot, selected: !!prior,
        rebindings: copies?.rebindings })
    } catch (error) {
      if (single) throw error
      notices.push(path + ' 已跳过。' + (error instanceof Error ? error.message : String(error)))
    }
  }
  // A ZIP may be partial. Missing files are choices, never implied deletions.
  // Only offer them for a project with its entry and a known exported member.
  if (!single && members && returned.has(entry)) for (const path of members) {
    const prior = original.get(path)
    if (!prior || returned.has(path) || path === entry || path.toLowerCase() === protectedPath?.toLowerCase()) continue
    try {
      const initial = decode(path, prior, false), before = current(path)
      comparisons.push({ path, initial, before, remove: true, selected: false, changedSnapshot: false,
        plan: planDocumentSourceMerge(before, before, '') })
    } catch (error) {
      notices.push(path + ' 已保留。' + (error instanceof Error ? error.message : String(error)))
    }
  }
  // The author may have edited only the component. The portable entry does
  // not know about labels changed on the canvas after the project was sent.
  const captions = canvasCaptions(records)
  const components = comparisons.filter(row => /\.[jt]sx$/i.test(row.path))
  if (members && captions.length && components.length) {
    const labels = programJsxLabels(members.filter(path => /\.[jt]sx$/i.test(path)).map(path => ({ path, source: current(path) })))
    for (const row of components) row.jsx = { captions, labels }
  }
  if (members) selectImportedAdditions(comparisons, paths)
  return { comparisons, notices }
}

export function resolvedCopyEdits(rows: CopyComparison[], notices: string[] = []): CopyEdit[] {
  const edits: CopyEdit[] = rows.filter(row => row.selected).map(({ path, before, plan, remove }) =>
    ({ path, before, next: remove ? null : mergedDocumentSource(plan) })).filter(row => row.before !== row.next)
  const jsx = rows.find(row => row.jsx)?.jsx
  const handled = new Set<string>()
  if (jsx) {
    const after = [...jsx.labels.filter(label => !edits.some(edit => edit.path === label.path)),
      ...programJsxLabels(edits.flatMap(edit => edit.next === null ? [] : [{ path: edit.path, source: edit.next }]))]
    for (const { key, tag, baseline: from, text } of jsx.captions) {
      const old = jsx.labels.filter(label => label.tag === tag && label.text === from)
      if (!old.length) continue
      handled.add(key)
      if (!old.some(label => edits.some(edit => edit.path === label.path))) continue
      const path = old[0]!.path
      const before = jsx.labels.filter(label => label.path === path && label.tag === tag)
      const next = after.filter(label => label.path === path && label.tag === tag)
      if (before.length === next.length && before.every((label, i) =>
        label.text === next[i]!.text && label.parents === next[i]!.parents)) continue
      const to = next[0]?.text
      if (old.length === 1 && before.length === 1 && before[0]!.sole
        && next.length === 1 && next[0]!.sole && next[0]!.parents === before[0]!.parents && to?.trim()
        && after.filter(label => label.tag === tag && (label.text === to || label.text === from)).length === 1) {
        const edit = edits.find(edit => edit.path === path)!
        edit.rebindings ??= []
        edit.rebindings.push({ key, from, to })
      } else if (old.length === 1 && before.length === 1 && before[0]!.sole) {
        // The old text can now belong to a second element at the old address.
        // Keep the edit in the project without replaying it on that element.
        const edit = edits.find(edit => edit.path === path)!
        ;(edit.unplaced ??= []).push({ key, from })
        notices.push('「' + from + '」在新组件中的位置无法确定。手改「' + text + '」暂存于工程。合回后选中新位置，在属性中点「在此处恢复手改」。')
      } else notices.push('「' + from + '」在新组件中的位置无法确定。合回后请核对画布手改「' + text + '」是否仍显示。')
    }
  }
  // Other sources can still have an explicit change in the portable replay.
  for (const change of rows.flatMap(row => row.rebindings ?? [])) {
    if (handled.has(change.key)) continue
    const { from, to } = change
    const replacement = edits.find(edit => edit.next !== null && edit.before?.includes(from) && !edit.next.includes(from)
      && edit.next.includes(to) && !edit.before.includes(to))
    if (replacement) (replacement.rebindings ??= []).push(change)
  }
  return edits
}
