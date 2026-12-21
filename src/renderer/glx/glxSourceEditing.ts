import { z } from 'zod'
import { cssLanguage } from '@codemirror/lang-css'
import { documentMathRenderSource } from '../../shared/document/math'
import { renderDocumentMath } from '../../shared/document/render'
import { readerMathFields } from '../../shared/document/readerMath'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { decodeHtmlEntities } from '../../shared/html/htmlSourceScanner'
import { inspectHtmlSource, type HtmlSourceNode, type HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'
import { mapCssEdit, applyCssEdit, type CssEditTarget } from '../../shared/html/v2/cssThemeAndMotionEdit'
import { programTextField, replaceProgramText } from '../../shared/html/programTextBindings'
import { applyDirectEdit, mapDirectEdit } from '../../shared/html/v2/directEditFacade'
import { applyElementDragToSource, translatedCss, visualTranslation } from '../../shared/html/v2/dragHitSync'
import { overwrittenText } from '../../shared/html/v2/documentWrites'

const path = z.array(z.object({
  name: z.string(), index: z.number().int().nonnegative(), id: z.string(), className: z.string(),
})).min(1)
const n = z.number().finite()
export const editorHit = z.object({
  type: z.literal('glx.edit.hit'), request: z.number().int(), path, box: path, text: z.string().optional(),
  origin: z.string().optional(), latex: z.string().optional(), pageIndex: z.number().int().optional(),
  display: z.string(), translate: z.string(), inverse: z.tuple([n, n, n, n]),
  rect: z.object({ x: n, y: n, width: n.nonnegative(), height: n.nonnegative() }),
})
export type EditorHit = z.infer<typeof editorHit>
type Structure = ReturnType<typeof inspectHtmlSource>
export type Field = {
  from: number; to: number; value: string; display?: boolean; replace(value: string): string
}

function elementAt(tree: Structure, path: EditorHit['path']) {
  let children = tree.roots, found: HtmlSourceNode | undefined
  for (const step of path) {
    found = children.filter(node => node.kind !== 'text')[step.index]
    if (found?.name !== step.name || (found.attributes.id ?? '') !== step.id ||
        found.attributes.class?.split(/\s+/).some(name => name && !step.className.split(/\s+/).includes(name))) return
    children = found.children
  }
  return found?.address ? found : undefined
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
  const node = elementAt(tree, hit.path)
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
  if (address && !hit.origin && !overwrittenText(source, address.from)) {
    return { ...address, value: rawText,
      replace: value => source.slice(0, address.from) + escapeHtmlText(value) + source.slice(address.to) }
  }
  const program = programTextField(source, [], {
    domPath: hit.path, rawText, sectionOrder: hit.pageIndex, scriptCreated: true,
    ...(hit.origin && { authoring: { record: { kind: 'text', overrides: {}, binding: {
      kind: 'dom', baseline: rawText, textOrigin: hit.origin,
      path: hit.path.slice(1).map(step => ({ tag: step.name, index: step.index })),
    } } } }),
  })
  if (program?.range) return {
    ...program.range, value: rawText, replace(value) {
      const next = replaceProgramText(program, value)
      if (next === undefined) throw new Error('无法确定这段程序文字的来源，请在源码中修改。')
      return next
    },
  }
  if (hit.origin) return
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
}

export function moveHit(source: string, tree: Structure, hit: EditorHit, x: number, y: number) {
  const box = elementAt(tree, hit.box)
  if (!box?.address || ['html', 'body'].includes(box.name)) throw new Error('所选对象没有可单独移动的源码位置。')
  const [a, b, c, d] = hit.inverse
  const dx = Math.round((x * a + y * c) * 100) / 100, dy = Math.round((x * b + y * d) * 100) / 100
  const interactive = /^(button|a|input|select|textarea|summary|canvas|g)$/.test(box.name)
    || box.attributes.role === 'button' || box.attributes.onclick !== undefined
  if (interactive) {
    const selector = hit.box.slice(1).map(s => s.name + ':nth-child(' + (s.index + 1) + ')').join(' > ')
    const result = applyElementDragToSource(source, selector, { dx, dy },
      { computedTranslate: hit.translate, computedDisplay: hit.display })
    if (!result.applied) throw new Error(result.reason)
    return result.source
  }
  const proof = visualTranslation(source, box.address.from)
  if (!proof?.provable) throw new Error(proof?.reason ?? '无法确定当前元素的位置。')
  const patch = { translate: translatedCss(proof, dx, dy),
    ...(hit.display === 'inline' && box.name !== 'img' && { display: 'inline-block' }) }
  const next = applyHtmlSourceEdit(source, { type: 'style', target: box.address, patch })
  if (!next.ok) throw new Error(next.message)
  return next.source
}

export function styleField(source: string, tree: Structure, hit: EditorHit): Field | undefined {
  const box = elementAt(tree, hit.box)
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
