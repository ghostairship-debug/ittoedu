import type { HtmlJsxText } from '../../workbench/htmlPreview'
import type { ComponentAuthorRecord } from '../preview/contracts'
import { applyCssEdit, mapCssEdit, type CssEditTarget } from './cssThemeAndMotionEdit'
import { overwrittenText } from './documentWrites'
import { bindListItem, type ListSelection, type ListSource } from './listItemBinding'
import { locateTemplateStringSource, writeTemplateStringSource, type TemplateStringHit } from './templateStringSourceMap'

// A drag has two coordinates in the target's local space, not a replacement
// string. Keep the Stage 0A proof and the CSS writer together for callers.
export { proveHitTransformChain, applyElementDragToSource } from './dragHitSync'

type ListTarget = {
  kind: 'list'
  selection: ListSelection
  rawText: string
  styleProperty?: string
  language?: ListSource['kind']
}
export type DirectEditTarget =
  | { kind: 'text'; hit: TemplateStringHit; record?: ComponentAuthorRecord }
  | ListTarget
  | CssEditTarget

function reject(reason: string) {
  return { status: 'rejected' as const, level: 'L3' as const, reason }
}

// A single synchronous edit on the supplied draft. No bound list offset or
// document handle survives this call. A reorder must resolve the key again.
function listField(source: string, target: ListTarget, value: string) {
  const document = { id: target.selection.array, kind: target.language ?? 'html', version: source, source }
  const change = { from: target.rawText, to: value }
  const binding = bindListItem(document, target.selection, target.styleProperty === undefined
    ? { text: change } : { style: { [target.styleProperty]: change } })
  if (binding.status === 'rejected') return binding
  const { start, end } = binding.locations[0]
  return { status: 'mapped' as const, level: binding.level, start, end, apply: () => binding.apply(document) }
}

/** Half-open UTF-16 ranges for the current source only. A display range
 * is never a write token. The writer takes the original operation again. */
export function mapDirectEdit(source: string, target: DirectEditTarget) {
  if (target.kind === 'text') {
    const hit = locateTemplateStringSource(source, target.hit, target.record)
    if (hit.status === 'mapped' && hit.kind === 'html-text' && overwrittenText(source, hit.start))
      return reject('script-overwrites-text')
    return hit
  }
  if (target.kind === 'list') {
    const result = listField(source, target, target.rawText)
    if (result.status === 'rejected') return result
    const { status, level, start, end } = result
    return { status, level, start, end }
  }
  const result = mapCssEdit(source, target)
  return result.status === 'rejected' ? reject(result.reason) : { ...result, level: 'L1' as const }
}

/** Only produces the next draft. Commit via the owning document transaction.
 * Standalone callers can undo only while that exact result is still current. */
export function applyDirectEdit(source: string, target: DirectEditTarget, value: string) {
  const rejected = (reason: string) => ({ ...reject(reason), source })
  function applied(level: 'L1' | 'L2', { start, end }: { start: number; end: number }, next: string) {
    return { status: 'applied' as const, level, start, end, source: next,
      undo: (current: string) => current === next ? source : undefined }
  }
  if (target.kind === 'list') {
    const field = listField(source, target, value)
    if (field.status === 'rejected') return rejected(field.reason)
    const result = field.apply()
    return result.status === 'rejected' ? rejected(result.reason) : applied(result.level, field, result.source)
  }
  if (target.kind === 'text') {
    const result = writeTemplateStringSource(source, target.hit, value, target.record)
    if (result.status === 'rejected') return rejected(result.reason)
    if (result.kind === 'html-text' && overwrittenText(source, result.start)) return rejected('script-overwrites-text')
    return applied(result.level, result, result.source)
  }
  const result = applyCssEdit(source, target, value)
  return result.status === 'rejected' ? rejected(result.reason) : applied('L1', result, result.source)
}

/** The host has already traced the actual JSX/Vue call through its source
 * map. A new draft or unresolved call cannot inherit that permission. */
export function mapJsxTextEdit(source: string, location: HtmlJsxText | null, itemKey?: string | number) {
  if (!location) return reject('没有定位到可直接修改的源文字。')
  if (source !== location.source) return reject('源码与画面已不同。请保留输入，刷新当前稿后再改。')
  const { from, to } = location
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > source.length)
    return reject('文字范围已失效，请刷新当前稿后再改。')
  return { status: 'mapped' as const, level: itemKey !== undefined && location.declaration && !location.callEdit ? 'L2' as const : 'L1' as const,
    start: from, end: to }
}
