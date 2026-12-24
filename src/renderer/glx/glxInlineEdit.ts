import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import { documentSourceEdits } from '../../shared/document/sourceMerge'
import { decodeHtmlEntities, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { effectiveTextField, type InlinePlacement } from './glxInlineTarget'
import { formatInlineBox, formatInlineSource, inlineBoxPath, inlineCss } from './glxInlineFormat'
import { preserveTextBreaks, writeLiveStyle } from '../../shared/html/liveEdit'
import { generatedFormatField } from '../../shared/html/generatedTextFormat'
import { flowRichTextSegments } from '../../shared/flowRichTextSegments'
import type { EditorHit } from './glxSourceEditing'
import type { InlineDraft } from './GlxInlineInput'

type Current = {
  active: boolean; readOnly?: boolean; revision?: number; pageId?: string; project?: ProjectData
}

export function inlineCommitTarget(p: InlinePlacement, { project, pageId, active, readOnly }: Current) {
  const { path, blockId } = p
  if (!active || readOnly || !project || !pageId || p.pageId && p.pageId !== pageId)
    throw new Error('当前页面已变化，请重新选择要修改的位置。')
  const page = project.deck.pages.find(item => item.id === pageId)
  const block = blockId && project.canvas.blocks.find(item => item.id === blockId)
  if (!page || (blockId ? !block || block.locked || block.path !== path || !blockOnPage(block, pageId) : page.path !== path))
    throw new Error('此处已移走、锁定或更换原件，请核对修改位置。')
  return { pageId, blockId, path }
}

// Following a revision change requires both the same DOM/record owner and
// an unchanged source span. A shifted offset alone is not a new target.
function unchangedSpan(base: string, source: string, from: number, to: number) {
  let delta = 0
  if (base !== source) for (const edit of documentSourceEdits(base, source)) {
    if (edit.from >= to) break
    if (edit.to > from) return
    delta += edit.text.length - (edit.to - edit.from)
  }
  return { from: from + delta, to: to + delta }
}

// The ordinal of a live write is scoped to its author scripts. A background
// edit may keep the same literal and change only the branch that selects it.
function authorScripts(html: string) {
  return scanHtmlSource(html).tokens.filter(t => t.name === 'script' || t.rawKind === 'script')
    .map(t => html.slice(t.span.start, t.span.end))
}

// Present the actual overlapping source change, even when a record can no
// longer be resolved by its old text. Excerpts never become write targets.
export function textConflict(base: string, source: string, from: number, to: number) {
  const edits = documentSourceEdits(base, source)
  let delta = 0
  const hint = '可复制输入或取消后查看当前稿。'
  for (const edit of edits) {
    if (edit.from >= to) break
    if (edit.to > from) {
      const start = Math.max(from, edit.from - 12)
      const end = Math.min(to, edit.to + 16)
      const excerpt = (value: string) => decodeHtmlEntities(value.replace(/<[^>]+>/g, ' ').trim()).slice(0, 64)
      const old = excerpt(base.slice(start,end))
      // A deletion may extend past either edge of the selected value. Only
      // include surviving context, never a negative (end-relative) offset.
      const left = Math.min(start, edit.from) + delta
      const right = edit.from + delta + edit.text.length + Math.max(0, end - edit.to)
      const now = excerpt(source.slice(left, right))
      if (old && !now && !edit.text) return new Error('原文「' + old + '」已删除。' + hint)
      if (old !== now) return new Error('原文「' + old + '」已变为「' + now + '」。' + hint)
      break
    }
    delta += edit.text.length - (edit.to - edit.from)
  }
  return new Error('文字来源或段落结构已变化。' + hint)
}

export function prepareInlineEdit(edit: InlineDraft, current: Current, verified?: EditorHit) {
  const { placement: p, hit, field, program } = edit
  const { revision, project } = current
  const placement = inlineCommitTarget(p, current)
  const html = project?.files[p.path]
  const stale = '当前画面或文字来源已变化，请核对后再改。'
  if (!project || typeof html !== 'string' || revision === undefined) throw new Error(stale)
  if ((hit.observedText || hit.staticRun) && html !== p.source &&
      JSON.stringify(authorScripts(html)) !== JSON.stringify(authorScripts(p.source))) throw new Error(stale)
  if (verified && (verified.text !== field.value || verified.list?.key !== hit.list?.key ||
      verified.staticRun !== hit.staticRun || JSON.stringify(verified.observedText) !== JSON.stringify(hit.observedText) ||
      verified.origin !== hit.origin || JSON.stringify(verified.path) !== JSON.stringify(hit.path))) throw new Error(stale)
  // A rerender may have replaced the frame while composing. Only re-resolve
  // the original field on a changed source, never replay a missed live hit.
  const path = program?.path ?? p.path
  const source = project.files[path]
  const unchanged = html === p.source && source === (edit.baseSource ?? p.source)
  if (typeof source !== 'string' || !verified && (revision === p.revision || unchanged))
    throw new Error(stale)
  const active = verified ?? hit
  const resolved = effectiveTextField(p.path, html, project.files, active)
  const next = resolved.field
  const span = unchangedSpan(edit.baseSource ?? p.source, source, field.from, field.to)
  if (!next || !span || next.value !== field.value || next.from !== span.from || next.to !== span.to ||
      resolved.path !== path || resolved.record !== program?.record || resolved.key !== program?.key) {
    throw textConflict(edit.baseSource ?? p.source, source, field.from, field.to)
  }
  const updated = program ? next.replace(edit.value) : !edit.runs.length && edit.value === next.value ? html :
    formatInlineSource(html, active, next, edit.value, edit.runs)
  const breaks = path === p.path && (program || inlineBoxPath(active)?.length === active.path.length)
    ? preserveTextBreaks(active.live, field.value, edit.value) : undefined
  const style = edit.boxStyle
  if (program && (edit.runs.length || style || breaks)) {
    if (path !== p.path || !active.live || active.live.selector !== hit.live?.selector || active.live.index !== hit.live?.index ||
      !active.live.isolated && (style || breaks))
      throw new Error('程序文字的位置已变化，请重新选择。')
    const pieces = flowRichTextSegments(edit.value, edit.runs)
    const svg = /^(text|tspan|textpath)$/i.test(active.live.tag)
    if (pieces.length > 1 || !active.live.isolated) {
      const markup = next.override === false && generatedFormatField(html, active.live)
      if (!markup || markup.from !== next.from || markup.to !== next.to)
        throw new Error('这段文字仅能设置整项格式，请清除本次格式后再试。')
      const split = markup.format(pieces.map(piece => ({ text: piece.text, patch: inlineCss(piece.style, svg) })))
      if (!split) throw new Error('未找到所选文字，请重新选词。')
      if (!style && !breaks) return { placement, revision, path, ...split }
      return { placement, revision, path, source: writeLiveStyle(split.source, active.live, style ?? {}, breaks) }
    }
    const patch = edit.runs.length ? inlineCss(edit.runs[0]!.style, svg) : {}
    return { placement, revision, path, source: writeLiveStyle(updated, active.live, { ...patch, ...style }, breaks) }
  }
  const formatBox = !program && (style || breaks)
  return { placement, revision, path, source: formatBox ? formatInlineBox(updated, active, style ?? {}, breaks) : updated }
}
