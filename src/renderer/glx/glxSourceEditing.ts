import { z } from 'zod'
import { liveTargetSchema } from '../../shared/html/liveTarget'
import { liveField, writeLiveStyle } from '../../shared/html/liveEdit'
import { liveImage } from '../../shared/html/liveLiteral'
import { localTranslationCss } from '../../shared/html/v2/dragHitSync'
import { cssLanguage } from '@codemirror/lang-css'
import { documentMathRenderSource } from '../../shared/document/math'
import { renderDocumentMath } from '../../shared/document/render'
import { readerMathFields } from '../../shared/document/readerMath'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { imageMimeFromUrl, mapSrcsetUrls } from '../../shared/html/responsiveImage'
import { decodeHtmlEntities, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode, type HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'
import { mapCssEdit, applyCssEdit, type CssEditTarget } from '../../shared/html/v2/cssThemeAndMotionEdit'
import { programTextField, replaceProgramText } from '../../shared/html/programTextBindings'
import { observedTextField, observedTextSchema } from '../../shared/html/observedText'
import { referencedSources } from '../../shared/html/pageSources'
import { componentSourceAt } from './glxComponentSource'
import { writeProgramValue } from '../../shared/html/programDataRows'
import { textWriters } from '../../shared/html/v2/glxTextWriter'
import { jsxRowField } from '../../shared/html/modules/glxJsxRows'
import { applyDirectEdit, mapDirectEdit } from '../../shared/html/v2/directEditFacade'
import { applyElementDragToSource, dragStylePatch, visualTranslation } from '../../shared/html/v2/dragHitSync'
import { dragBasisSchema } from '../../shared/html/preview/contracts'
import { overwrittenText, textReplacement } from '../../shared/html/v2/documentWrites'
import { glxResizeObservation } from '../../shared/html/v2/glxResizeObservation'
import { glxPassageObservation } from '../../shared/html/v2/glxPassageObservation'
import { pickListItem } from '../../shared/html/v2/listItemBinding'

const path = z.array(z.object({
  name: z.string(), index: z.number().int().nonnegative(), id: z.string(), className: z.string(),
  copy: z.literal(true).optional(),
})).min(1)
const n = z.number().finite()
export const editorHit = z.object({
  live: liveTargetSchema.optional(), liveBox: liveTargetSchema.optional(), liveSrc: z.string().optional(),
  type: z.literal('glx.edit.hit'), request: z.number().int(), path, box: path, text: z.string().optional(),
  readingIds: z.array(z.string()).optional(),
  rendition: z.object({ source: z.int().min(-1), candidate: z.int().min(-1), media: z.string(),
    descriptors: z.string() }).nullable().optional(),
  origin: z.string().optional(), latex: z.string().optional(), pageIndex: z.number().int().optional(),
  jsxSite: z.object({ token: z.string(), depth: z.int().positive(), key: z.string().optional() }).optional(),
  observedText: observedTextSchema.optional(), staticRun: z.boolean().optional(), replacedRun: z.boolean().optional(),
  canvasRow: z.object({ file: z.int().nonnegative(), group: z.int().nonnegative(), row: z.int().nonnegative(),
    x: n, y: n, w: n.positive(), h: n.positive(), matrix: z.tuple([n,n,n,n,n,n]) }).optional(),
  programWrite: z.object({ file: z.int().nonnegative(), writer: z.int().nonnegative(), row: z.int().nonnegative(),
    invalid: z.boolean().optional() }).optional(),
  display: z.string(), translate: z.string(), inverse: z.tuple([n, n, n, n]),
  basis: dragBasisSchema.optional(),
  rect: z.object({ x: n, y: n, width: n.nonnegative(), height: n.nonnegative() }),
  modal: z.boolean().optional(),
  motion: z.object({ animationName: z.string(), transitionProperty: z.string(), media: z.array(z.string()) }).optional(),
  coverage: z.enum(['transparent', 'overlap']).optional(),
  candidate: n.int().nonnegative().optional(),
  nonVisual: z.boolean().optional(),
  candidates: z.array(z.object({ index: n.int().nonnegative(), name: z.string(), label: z.string(),
    nonVisual: z.boolean().optional(), width: n.optional(), height: n.optional() })).optional(),
  inline: z.object({
    x: n, y: n, width: n.nonnegative(), height: n.nonnegative(), offset: n.int().nonnegative(),
    font: z.string(), color: z.string(), background: z.string(), lineHeight: n, letterSpacing: z.string(),
    writingMode: z.string().optional(), emphasis: z.string().optional(), emphasisPosition: z.string().optional(),
    underline: z.boolean().optional(),
  }).optional(),
  passage: glxPassageObservation.optional(), resize: glxResizeObservation.optional(), imageIndex: z.number().int().nonnegative().optional(),
  list: z.object({ host: z.string(), tag: z.string(), attribute: z.string(), key: z.string(),
    textIndex: z.number().int().nonnegative().optional() }).optional(),
})
export type EditorHit = z.infer<typeof editorHit>
type Structure = ReturnType<typeof inspectHtmlSource>
export type Field = {
  override?: boolean
  linkedNumber?: boolean
  from: number; to: number; value: string; display?: boolean; replace(value: string): string
  program?: { record: string; key: string }
}

export type EffectiveText = { path: string; field?: Field; record?: string; key?: string; issue?: string }

export function observedField(source: string, hit: EditorHit): Field | undefined {
  const observation = hit.observedText
  if (!observation || !hit.text) return
  const field = observedTextField(source, observation, hit.text)
  if (!field) return
  const record = observation.shared ? '仅此处' : observation.record ? '当前记录' : '脚本原文'
  return { ...field, program: { record, key: field.key || '文字' } }
}

// A default JSON import exposes the parsed value. Let the existing JSX
// resolver prove the import, row key and property, then undo the parse-only
// prefix before any reading or edit uses the original JSON span.
function importedRowField(scripts: { path: string; text: string }[], hit: EditorHit) {
  const prefix = 'export default '
  const match = jsxRowField(scripts.map(file => {
    if (!/\.json$/i.test(file.path)) return file
    try { JSON.parse(file.text.replace(/^\uFEFF/, '')) } catch { return { ...file, text: '' } }
    return { ...file, text: prefix + file.text }
  }), hit)
  if (!match || !/\.json$/i.test(match.path)) return match
  return { ...match, from: match.from - prefix.length, to: match.to - prefix.length }
}

// A script may replace the placeholder with the exact same string. Only an
// observed assignment to this element from this record authorizes a write.
export function externalTextField(path: string, html: string, files: Record<string, string | Uint8Array>,
  hit: EditorHit): EffectiveText | undefined {
  if (!hit.text || hit.latex !== undefined) return
  if (hit.observedText || hit.staticRun !== undefined) return
  if (hit.jsxSite && !hit.programWrite) {
    const linked = referencedSources(html, path, name => typeof files[name] === 'string' ? files[name] : undefined)
    const scripts = linked.files.filter(item => item.script)
    if (!scripts.length) return
    const match = importedRowField(scripts, hit)
    const source = match && files[match.path]
    if (match && typeof source === 'string') {
      const { path, from, to, record, key } = match
      return { path, record, key, field: { from, to, value: hit.text,
        replace: value => writeProgramValue(source, { start: from, end: to }, value) } }
    }
    return { path, issue: '这处文字来自复用模板，无法确定单条记录。请查看原件或引用给 AI。' }
  }
  const scripts = textWriters(path, html, files)
  const body = hit.path.findIndex(step => step.name === 'body')
  const steps = hit.path.slice(body + 1)
  function matches(target: { elementPath: number[]; part: { tag: string; id: string } }) {
    const { elementPath, part } = target
    const el = steps[elementPath.length - 1]
    return body >= 0 && elementPath.every((index, i) => steps[i]?.index === index) &&
      (!elementPath.length || (el?.name === part.tag && el.id === part.id))
  }
  const observed = hit.programWrite
  if (observed) {
    const script = scripts[observed.file]
    const write = script?.writes[observed.writer], row = script?.records[observed.row]
    const entry = write && row?.fields.get(write.key)
    if (entry && write.target.elementPath.length === steps.length && matches(write.target) &&
        String(entry.value) === hit.text) {
      if (observed.invalid) {
        const hint = [script.path, row.id, write.key].join(' · ')
        return { path: script.path, record: row.id, key: write.key,
          issue: '「' + hint + '」可能相关，但程序又改写了内容。请查看原件或引用给 AI。' }
      }
      const { start: from, end: to } = entry.span
      return { path: script.path, record: row.id, key: write.key, field: { from, to, value: hit.text, replace(value) {
        if (typeof entry.value === 'string') return writeProgramValue(script.text, entry.span, value)
        const next = Number(value)
        if (!Number.isFinite(next) || String(next) !== value) throw new Error('这是数值字段，请输入有效数字。')
        return writeProgramValue(script.text, entry.span, next)
      } } }
    }
    return { path, issue: '当前画面与原稿中的数据不一致，请重新选择或引用给 AI。' }
  }
  const possible = scripts.flatMap(file => file.assignments.flatMap(({ target, prop, node }) => {
    if (!textReplacement({ prop }) || !matches(target)) return []
    const value = node.type === 'AssignmentExpression' ? node.right : node
    const nearby = file.text.slice(value.start, value.end).replace(/\s+/g, ' ').slice(0, 52)
    return [file.path + ' · ' + nearby]
  }))
  if (possible.length) return { path, issue: '无法确定单个字段。请核对「' + possible.slice(0, 2).join('」「') + '」或引用给 AI。' }
}

// The sandbox reports an actual DOM path and (for lists) the business key,
// never a source offset. Only follow files imported by this HTML entry.
export function programSourceAt(path: string, html: string, files: Record<string, string | Uint8Array>, hit: EditorHit) {
  if (!hit.text || !/<script\b/i.test(html)) return
  if (hit.observedText || hit.staticRun !== undefined) return
  if (hit.programWrite || hit.jsxSite) {
    const result = externalTextField(path, html, files, hit)
    if (result?.field) return { path: result.path, from: result.field.from, to: result.field.to }
    return
  }
  const linked = referencedSources(html, path, name => typeof files[name] === 'string' ? files[name] : undefined, { projectSources: true })
  const scripts = linked.files.filter(file => file.script)
  if (!scripts.length) return
  // DOM assignment analysis can only return a leaf in the authored markup.
  // For component-only hosts, avoid parsing bundled framework runtimes again.
  const leaf = hit.path.at(-1)
  if (!leaf) return
  const inMarkup = scanHtmlSource(html).tokens.some(t => t.kind === 'start-tag' && t.name === leaf.name &&
    (!leaf.id || t.attributes?.some(a => a.name === 'id' && a.decodedValue === leaf.id)))
  const field = inMarkup && programTextField(html, scripts, { domPath: hit.path, rawText: hit.text,
    sectionOrder: hit.pageIndex, scriptCreated: true })
  if (field && field.file.path && field.range) return { path: field.file.path, ...field.range }
  const row = hit.list
  if (!row) return componentSourceAt(html, scripts, hit, inMarkup)
  const ranges: { path: string; from: number; to: number }[] = []
  const jsx = importedRowField(scripts, hit)
  if (jsx) ranges.push({ path: jsx.path, from: jsx.from, to: jsx.to })
  for (const { path, text } of scripts) {
    // Reuse the existing DOM list binding for a script loaded by src. The
    // synthetic wrapper exists only for parsing, never for writing or running.
    if (/\.[cm]?js$/i.test(path) && !/<\/script/i.test(text)) {
      const start = '<script type="module">'
      const item = listFieldsAt(start + text + '</script>', hit)?.text
      if (item) ranges.push({ path, from: item.from - start.length, to: item.to - start.length })
    }
  }
  return ranges.length === 1 ? ranges[0] : undefined
}

export function listFieldsAt(source: string, hit: EditorHit) {
  if (hit.staticRun !== undefined) return
  const row = hit.list && pickListItem(source, hit.list)
  if (!row) return
  const styles = new Map<string, Field>()
  let text: Field | undefined
  for (const [slot, { value, start, end }] of row.fields) {
    const styleProperty = slot.startsWith('style.') ? slot.slice(6) : undefined
    const field = { value, from: start, to: end, replace(next: string) {
      const result = applyDirectEdit(source, { kind: 'list', selection: row.selection, rawText: value, styleProperty }, next)
      if (result.status === 'rejected') throw new Error(result.reason)
      return result.source
    } }
    if (styleProperty) styles.set(styleProperty, field)
    else if (slot === 'text' && value === hit.text) text = field
  }
  if (hit.observedText) {
    const field = observedField(source, hit)
    // A verified list field retains its per-record formatting. A different
    // field (e.g. a local instance) must never write to the shared row.
    if (!field || text?.from !== field.from || text.to !== field.to) text = field
  }
  return { text, styles, up: row.up, down: row.down }
}

export function elementAt(tree: Structure, path: EditorHit['path'], imageIndex?: number) {
  if (path.some(step => step.copy)) return
  if (path.at(-1)?.name === 'img') {
    if (imageIndex === undefined) return
    return flattenHtmlSourceNodes(tree.roots).filter(node => node.name === 'img' && node.address)
      .sort((a, b) => a.address!.from - b.address!.from)[imageIndex]
  }
  let children = tree.roots, found: HtmlSourceNode | undefined
  for (const step of path) {
    found = children.filter(node => node.kind !== 'text')[step.index]
    if (found?.name !== step.name || (found.attributes.id ?? '') !== step.id ||
        found.attributes.class?.split(/\s+/).some(name => name && !step.className.split(/\s+/).includes(name))) return
    children = found.children
  }
  return found?.address ? found : undefined
}

// currentSrc identifies one candidate in the live viewport. Only an explicit
// all-sizes command is allowed to change other URLs, including the fallback.
export function liveImageField(source: string, hit: EditorHit) {
  if (!hit.live || !hit.liveSrc || hit.imageIndex !== undefined) return
  return liveImage(source, { tag: hit.live.tag, selector: hit.live.selector, src: hit.liveSrc })
}

export function replaceHitImage(source: string, tree: Structure, hit: EditorHit, src: string, all = false) {
  const generated = liveImageField(source, hit)
  if (generated) return generated.replace(src)
  const image = elementAt(tree, hit.path, hit.imageIndex)
  if (image?.name !== 'img' || !image.address) throw new Error('无法定位这张图片的源码。')
  const parent = flattenHtmlSourceNodes(tree.roots).find(node => node.name === 'picture' && node.children.includes(image))
  if (parent && parent.children.filter(c => c.name === 'img').length !== 1)
    throw new Error('同一 picture 中有多张图片，请在源码中替换。')
  const variants = parent?.children.slice(0, parent.children.indexOf(image)).filter(c => c.name === 'source' && c.attributes.srcset) ?? []
  const choice = hit.rendition
  const mismatch = '无法确定当前尺寸对应的图源，请重新选择、换全部尺寸或在源码中修改。'
  const commands: HtmlSourceEditLeafCommand[] = []
  if (all || !variants.length && !image.attributes.srcset && choice === undefined || choice?.source === -1 && choice.candidate === -1)
    commands.push({ type: 'attributes', target: image.address, patch: { src } })
  for (const [index, item] of [...variants, image].entries()) {
    const set = item.attributes.srcset
    if (!set || !all && (choice?.source !== (item === image ? -1 : index) || choice.candidate < 0)) continue
    if (!item.address || !all && (!choice || (item.attributes.media ?? '') !== choice.media ||
        mapSrcsetUrls(set, () => '*').trim() !== choice.descriptors.trim())) throw new Error(mismatch)
    let ordinal = 0, found = false
    const srcset = mapSrcsetUrls(set, () => {
      if (all || ordinal++ === choice?.candidate) { found = true; return src }
    })
    if (!found) throw new Error(mismatch)
    // A full replacement may change the format. Do not let an old type
    // hint disqualify the new image on browsers lacking the original codec.
    const mime = all && item.name === 'source' && item.attributes.type && imageMimeFromUrl(src)
    const clearType = mime && mime !== item.attributes.type.toLowerCase()
    commands.push({ type: 'attributes', target: item.address, patch: clearType ? { srcset, type: null } : { srcset } })
  }
  if (!commands.length) throw new Error(mismatch)
  const result = applyHtmlSourceEdit(source, { type: 'batch', commands })
  if (!result.ok) throw new Error(result.message)
  return result.source
}

export function formulaFields(source: string): Field[] {
  return Array.from(readerMathFields(source), ({ start, end, display, latex }) => ({
    from: start + 2, to: end - 2, display, value: latex,
    replace(value) {
      renderDocumentMath(value, display)
      const next = source.slice(0, start + 2) + escapeHtmlText(value) + source.slice(end - 2)
      const field = Array.from(readerMathFields(next)).find(item => item.start === start)
      if (field?.latex !== value) throw new Error('公式内出现了结束标记，请核对 LaTeX。')
      return next
    },
  }))
}

/** Map one observed DOM run back to a draft. Never retain a sandbox node or
 * accept replacement HTML from a page message. */
export function fieldAt(source: string, tree: Structure, hit: EditorHit, formulas: Field[]): Field | undefined {
  if (hit.observedText && hit.latex === undefined) {
    const field = observedField(source, hit)
    if (field || hit.observedText.invalid) return field
  }
  if (hit.staticRun === false || hit.observedText) return liveTextField(source, hit)
  const node = elementAt(tree, hit.path, hit.imageIndex)
  if (hit.latex !== undefined && node?.address) {
    const found = formulas.filter(f => node.children.some(c => c.kind === 'text' && c.address &&
      c.address.from <= f.from && f.to <= c.address.to) && documentMathRenderSource(f.value) === hit.latex)
    return found.length === 1 ? found[0] : undefined
  }
  const rawText = hit.text
  if (!rawText) return
  const candidates = node?.children.flatMap(c => {
    if (c.kind !== 'text' || !c.address) return []
    const { from, to } = c.address
    const fields = formulas.filter(f => f.from >= from && f.to <= to)
    if (!fields.length) return c.value === rawText ? [{ from, to }] : []
    // KaTeX splits one source text run into separate visible text nodes.
    return [from, ...fields.map(f => f.to + 2)].flatMap((start, i) => {
      const end = i === fields.length ? to : fields[i]!.from - 2
      return decodeHtmlEntities(source.slice(start, end)) === rawText ? [{ from: start, to: end }] : []
    })
  })
  const address = candidates?.length === 1 ? candidates[0] : undefined
  if (address && !hit.origin && !hit.replacedRun && (hit.staticRun || !overwrittenText(source, address.from))) {
    return { ...address, value: rawText,
      replace: value => source.slice(0, address.from) + escapeHtmlText(value) + source.slice(address.to) }
  }
  if (hit.staticRun) return
  const literal = liveTextField(source, hit)
  if (literal && (!literal.override || 'existing' in literal && literal.existing)) return literal
  const program = programTextField(source, [], {
    domPath: hit.path, rawText, sectionOrder: hit.pageIndex, scriptCreated: true,
    ...(hit.origin && { authoring: { record: { kind: 'text', overrides: {}, binding: {
      kind: 'dom', baseline: rawText, textOrigin: hit.origin,
      path: hit.path.slice(1).map(step => ({ tag: step.name, index: step.index })),
    } } } }),
  })
  if (program?.range) return {
    ...program.range, value: rawText, program: { record: program.id, key: program.key }, replace(value) {
      const next = replaceProgramText(program, value)
      if (next === undefined) throw new Error('无法确定这段程序文字的来源，请在源码中修改。')
      return next
    },
  }
  if (hit.origin || hit.replacedRun) return literal
  const leaf = hit.path.at(-1)!
  const target = { kind: 'text' as const, hit: { tag: leaf.name, rawText, id: leaf.id || undefined,
    className: leaf.className || undefined, pageIndex: hit.pageIndex } }
  const mapped = mapDirectEdit(source, target)
  if (mapped.status === 'mapped' && 'kind' in mapped && mapped.kind !== 'html-text') return {
    from: mapped.start, to: mapped.end, value: rawText, replace(value) {
      const next = applyDirectEdit(source, target, value)
      if (next.status !== 'applied') throw new Error('该模板的文字位置已经改变。')
      return next.source
    },
  }
  return literal
}

export function liveTextField(source: string, hit: EditorHit) {
  if (!hit.text || hit.text !== hit.live?.text || hit.latex !== undefined || hit.observedText?.invalid ||
    hit.programWrite?.invalid) return
  return liveField(source, hit.live)
}

export function moveHit(source: string, tree: Structure, hit: EditorHit, x: number, y: number) {
  const box = elementAt(tree, hit.box, hit.imageIndex)
  const [a, b, c, d] = hit.inverse
  const dx = Math.round((x * a + y * c) * 100) / 100, dy = Math.round((x * b + y * d) * 100) / 100
  if (!box?.address && hit.liveBox?.movable) {
    return writeLiveStyle(source, hit.liveBox, { translate: localTranslationCss(hit.translate, dx, dy),
      ...(hit.display === 'inline' && hit.liveBox.tag !== 'img' && { display: 'inline-block' }) })
  }
  if (!box?.address || ['html', 'body'].includes(box.name)) throw new Error('所选对象没有可单独移动的源码位置。')
  const interactive = /^(button|a|input|select|textarea|summary|canvas|g)$/.test(box.name)
    || box.attributes.role === 'button' || box.attributes.onclick !== undefined
  if (interactive) {
    const selector = hit.box.slice(1).map(s => s.name + ':nth-child(' + (s.index + 1) + ')').join(' > ')
    const result = applyElementDragToSource(source, selector, { dx, dy },
      { computedTranslate: hit.translate, computedDisplay: hit.display, basis: hit.basis })
    if (!result.applied) throw new Error(result.reason)
    return result.source
  }
  const proof = visualTranslation(source, box.address.from, { computedTranslate: hit.translate, computedDisplay: hit.display })
  if (!proof?.provable) throw new Error(proof?.reason ?? '无法确定当前元素的位置。')
  const patch = { ...dragStylePatch(proof, dx, dy, hit.basis),
    ...(hit.display === 'inline' && box.name !== 'img' && { display: 'inline-block' }) }
  const next = applyHtmlSourceEdit(source, { type: 'style', target: box.address, patch })
  if (!next.ok) throw new Error(next.message)
  return next.source
}

// Stage all changes locally. Each edit shifts source offsets, but the DOM
// paths are unchanged. Only the complete result may enter document history.
export function moveHits(source: string, hits: EditorHit[], dx: number, dy: number) {
  for (const hit of hits) {
    try {
      source = moveHit(source, inspectHtmlSource(source), hit, dx, dy)
    } catch (error) {
      if (hits.length < 2) throw error
      const step = hit.box.at(-1)!
      const label = step.id ? '#' + step.id : hit.text?.trim().slice(0, 24) || step.name
      throw new Error('未移动整组。「' + label + '」' + (error instanceof Error ? error.message : '无法同步移动。'))
    }
  }
  return source
}

export function styleField(source: string, tree: Structure, hit: EditorHit): Field | undefined {
  const box = elementAt(tree, hit.box, hit.imageIndex)
  const target = box?.address
  if (!target || !box) return
  return { ...target, value: box.attributes.style ?? '', replace(value) {
    const result = applyHtmlSourceEdit(source, { type: 'attributes', target, patch: { style: value || null } })
    if (!result.ok) throw new Error(result.message)
    return result.source
  } }
}

export function cssTargets(rule: HtmlSourceStyleRule) {
  const targets: CssEditTarget[] = []
  const keyframes = /^@keyframes\s+(.+)$/i.exec(rule.context.at(-1) ?? '')?.[1]
  const css = '*{' + rule.declarations + '}'
  cssLanguage.parser.parse(css).iterate({ enter(node) {
    if (node.name !== 'Declaration') return
    const key = node.node.firstChild
    if (!key) return
    const property = css.slice(key.from, key.to)
    const target = { kind: 'css' as const, selector: rule.selector, keyframes, property }
    if (/^(animation|transition)$/.test(property)) {
      for (const part of ['duration', 'delay', 'timing-function'] as const) targets.push({ ...target, part })
    } else targets.push(target)
    return false
  } })
  return targets
}

export function cssField(source: string, rule: HtmlSourceStyleRule, target: CssEditTarget): Field {
  const mapped = mapCssEdit(source, target)
  if (mapped.status !== 'mapped' || mapped.start < rule.address.from || mapped.end > rule.address.to)
    throw new Error('这项声明无法单独定位，请直接编辑选中的 CSS 规则。')
  return { from: mapped.start, to: mapped.end, value: mapped.value, replace(value) {
    const next = applyCssEdit(source, target, value)
    if (next.status !== 'applied') throw new Error('请检查属性值，避免改变相邻的 CSS 声明。')
    return next.source
  } }
}
