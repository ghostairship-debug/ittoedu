import { z } from 'zod'
import { documentSourceReplacement, mergedDocumentSource } from '../../shared/document/sourceMerge'
import { reconcileHtmlRewrite } from '../../shared/html/htmlRewrite'
import { nativeFrameSource, readCompiledCourse } from '../../shared/html/nativeFrameSource'
import { planProgramSourceMerge } from '../../shared/html/programScriptMerge'
import { htmlAuthorRead, rawPageRange } from './htmlAuthorRead'
import { mapMarkdownRange } from './ToolTargets'

export const filePatchEdit = z.strictObject({ oldText: z.string().min(1), newText: z.string(),
  range: z.strictObject({ from: z.number().int().min(0), to: z.number().int().min(0) },
    { error: 'range 需要 {from, to} 对象。oldText 唯一时可省略 range，不能传 null。' }).optional() })
export const filePatchEdits = z.strictObject({ edits: z.array(filePatchEdit).min(1),
  expectedFrame: z.enum(['original', 'container']).optional() })
export type FilePatch = (z.infer<typeof filePatchEdit> | z.infer<typeof filePatchEdits>) & { expectedVersion?: string }
export type LocatedEdit = { from: number; to: number; text: string; notice?: string }

/** Matching precedes every mutation. A later commit error must never offer this correction. */
export class UnmatchedPatchEdit extends Error {
  constructor(readonly entry: number, reason: string, readonly failed = [entry]) {
    super(`第 ${failed.join('、')} 处补丁未匹配，整组未提交。${reason}`)
  }
}

const normalize = (text: string) => text.replace(/\r\n/g, '\n')

/** Prefer byte-equivalent text. Newline equivalence is used only when that exact match is absent. */
export function matchTextPatch(source: string, oldText: string, newText: string, range?: { from: number; to: number }) {
  if (!oldText.length) throw new Error('补丁原文不能为空')
  let from: number, to: number, equivalent = false
  if (range) {
    ({ from, to } = range)
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > source.length)
      throw new Error('补丁范围无效，请重新读取')
    const actual = source.slice(from, to)
    if (actual !== oldText) {
      if (normalize(actual) !== normalize(oldText))
        throw new Error(`range [${from}, ${to}) 内的原文与 oldText 不符。请核对从 0 起的 UTF-16 偏移，或省略 range 并用含上下文的唯一原文。`)
      equivalent = true
    }
  } else {
    from = source.indexOf(oldText)
    if (from >= 0) {
      if (source.indexOf(oldText, from + 1) >= 0) throw new Error('补丁原文匹配多处，请提供精确 range')
      to = from + oldText.length
    } else {
      const removedAt: number[] = []
      const normalized = source.replace(/\r\n/g, (_value, offset: number) => { removedAt.push(offset - removedAt.length); return '\n' })
      const wanted = normalize(oldText), index = normalized.indexOf(wanted)
      if (index < 0) throw new Error('补丁原文不存在，请重新读取')
      if (normalized.indexOf(wanted, index + 1) >= 0) throw new Error('换行等价原文匹配多处，请提供精确 range')
      const raw = (offset: number) => {
        let low = 0, high = removedAt.length
        while (low < high) { const middle = (low + high) >>> 1; if (removedAt[middle]! < offset) low = middle + 1; else high = middle }
        return offset + low
      }
      from = raw(index); to = raw(index + wanted.length); equivalent = true
    }
  }
  const endings = source.slice(from, to).match(/\r\n|\n/g) ?? []
  let index = 0
  const text = equivalent ? newText.replace(/\r?\n/g, () => endings[index++] ?? endings.at(-1) ?? '\n') : newText
  return { from, to, text, equivalent }
}

/** A literal names author source, never matching copies inside the playback
 * wrapper. Explicit ranges are still offsets in the complete file. */
export function matchHtmlTextPatch(source: string, oldText: string, newText: string, range?: { from: number; to: number },
  view?: ReturnType<typeof htmlAuthorRead>) {
  if (!range) {
    view ??= htmlAuthorRead(source)
    // An entire raw document already identifies one range, including its
    // playback records. Only partial literals need the author-only search.
    if (view.omitted?.length && normalize(oldText) !== normalize(source)) {
      const match = matchTextPatch(view.source, oldText, newText)
      range = rawPageRange(view, match)
      // Adjacent in the view does not mean contiguous in the actual file.
      if (range.to - range.from !== match.to - match.from)
        throw new Error('补丁跨过了回放代码，请分段修改创作源码')
    }
  }
  return matchTextPatch(source, oldText, newText, range)
}

export function patchFrame(input: FilePatch, base: string) {
  return ('edits' in input ? input.edits : [input]).some(edit => edit.range || edit.oldText === base)
    ? 'container' as const : 'original' as const
}

/** The author submits the original, without software-owned playback records. */
export function mergeAuthorSource(filename: string, base: string, current: string, content: string) {
  if (base === current) return content
  const visible = /\.html?$/i.test(filename) ? (text: string) => htmlAuthorRead(text).source : (text: string) => text
  const plan = planProgramSourceMerge(filename, visible(base), visible(current), visible(content))
  if (plan.conflicts.length) throw new Error('当前稿同处已修改，未覆盖。请先读当前内容，再按实际差异调整。')
  return mergedDocumentSource(plan)
}

/** A standalone compiled course can expose one editable native document.
 * Resolve all its literals on the decoded draft and return only the changed
 * span of its JSON string. Explicit raw ranges still address the container. */
export function nativeFrameEdit(source: string, base: string, input: FilePatch | { content?: string; mode: string }) {
  if (!source.includes('course-data') && !base.includes('course-data')) return
  if ('mode' in input) {
    if (input.mode !== 'replace' || input.content === undefined || readCompiledCourse(input.content)) return
  } else {
    const frame = patchFrame(input, base)
    if ('edits' in input && input.expectedFrame && input.expectedFrame !== frame)
      throw new Error(input.expectedFrame === 'original'
        ? '原组修改网页内的原件。请补足唯一的 oldText 更正，不能混用外层文件的 range 或全文。'
        : '原组修改外层文件。请保留外层 range 更正，或按原件内容另提一组修改。')
    if (frame === 'container') return
  }
  const current = nativeFrameSource(source)
  const prior = source === base ? current : nativeFrameSource(base)
  if (!current && !prior) return
  if (!current || !prior || current.key !== prior.key) throw new Error('网页内的原件已变化，请重新读取当前稿。')
  let next: string
  if ('mode' in input) {
    next = mergeAuthorSource('original.html', prior.html, current.html, input.content!)
  } else {
    const matches = matchTextPatches(current.html, input, true, prior.html)
    next = applyTextPatches(current.html, matches)
  }
  const merged = reconcileHtmlRewrite(current.html, next, 'mode' in input ? 'replace-file' : undefined, prior.html)
  const { start, end } = current
  const change = documentSourceReplacement(source.slice(start, end), current.encode(merged.source))
  return change ? { from: start + change.from, to: start + change.to, text: change.text, equivalent: false, ...(merged.notice && { notice: merged.notice }) }
    : { from: start, to: start, text: '', equivalent: false }
}

export function matchPatchItems<T, R>(items: readonly T[], match: (item: T) => R): R[] {
  const failed: number[] = [], matches: R[] = []
  let reason = ''
  items.forEach((item, index) => {
    try { matches.push(match(item)) }
    catch (error) {
      failed.push(index + 1)
      if (!reason) reason = error instanceof Error ? error.message : String(error)
    }
  })
  if (failed.length) throw new UnmatchedPatchEdit(failed[0]!, reason, failed)
  return matches
}

/** Resolve every literal against the same source, before any replacements can
 * introduce another match. The planner and its diagnostics keep input order. */
export function matchTextPatches(source: string, patch: FilePatch, html: boolean, base = source): (LocatedEdit & { equivalent: boolean })[] {
  const frame = html && nativeFrameEdit(source, base, patch)
  if (frame) return [frame]
  const edits = 'edits' in patch ? patch.edits : [patch]
  let view: ReturnType<typeof htmlAuthorRead> | undefined
  const matches = matchPatchItems(edits, ({ oldText, newText, range }) => {
    // A versioned range already names the live source. Other locations
    // must follow the author's original occurrence across any human edits.
    if (patch.expectedVersion && range) return matchTextPatch(source, oldText, newText, range)
    if (html && !range) view ??= htmlAuthorRead(base)
    const match = html ? matchHtmlTextPatch(base, oldText, newText, range, view)
      : matchTextPatch(base, oldText, newText, range)
    if (base === source) return match
    const target = mapMarkdownRange(base, source, { kind: 'markdown-range', from: match.from, to: match.to })
    return matchTextPatch(source, oldText, newText, target)
  })
  const ordered = [...matches].sort((a, b) => a.from - b.from)
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!, next = ordered[i]!
    if (prev.to > next.from)
      throw new Error(`第 ${matches.indexOf(prev) + 1} 和第 ${matches.indexOf(next) + 1} 处补丁范围重叠，整组未提交。`)
  }
  return matches
}

export function applyTextPatches(source: string, matches: readonly LocatedEdit[],
  applied?: (index: number, edit: LocatedEdit, start: number) => void) {
  let next = '', cursor = 0
  for (const i of [...matches.keys()].sort((a, b) => matches[a]!.from - matches[b]!.from)) {
    const edit = matches[i]!
    next += source.slice(cursor, edit.from)
    applied?.(i, edit, next.length)
    next += edit.text
    cursor = edit.to
  }
  return next + source.slice(cursor)
}
