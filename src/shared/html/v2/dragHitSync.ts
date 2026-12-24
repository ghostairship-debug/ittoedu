import { cssLanguage } from '@codemirror/lang-css'
import type { AnyNode } from 'acorn'
import { compile, is, selectAll } from 'css-select'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { patchCompositionInlineStyle } from '../../composition/inlineStyle'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlSourceWithAdapter } from '../htmlSourceParser'
import { parseHtmlStartTag } from '../htmlSourceScanner'
import { splitCssAxes } from '../preview/authoringDom'
import type { DragBasis } from '../preview/contracts'
import { isFunction, property, scripts, string, syntax } from '../programRouteSyntax'

type Element = DOM['element']
type Category = 'canvas-manual-hit' | 'detached-hitbox' | 'script-overwrites-transform'
  | 'delegated-coordinate-hit' | 'unproven'
type Refusal = { provable: false; level: 'L3'; category: Category; reason: string }
type BoxStyle = 'rotate' | 'width' | 'height'
type TransformRules = Partial<Record<BoxStyle | 'scale', { values: string[]; important: boolean }>>
type Proof = { provable: true; start: number; axes: string[]; important: boolean; inlineBox: boolean
  cssTransform: TransformRules }
type DragStyles = { computedTranslate?: string; computedDisplay?: string; resize?: boolean | BoxStyle; basis?: DragBasis }

function refuse(category: Category, reason: string): Refusal {
  return { provable: false, level: 'L3', category, reason: reason + '。未改动源码，请在源文件中同步调整。' }
}

function query(root: DOM['node'], selector: string): Element[] {
  try { return selectAll<DOM['node'], Element>(selector, root) } catch { return [] }
}

function parseSource(source: string) {
  const doc = parseHtmlSourceWithAdapter(source, adapter)
  return { doc, all: query(doc, '*') }
}

// Read declaration tokens, keeping calc(), quoted strings and data URLs intact.
function declarations(css: string, media = false) {
  const rules: { selector: string; name: string; values: string[]; important: boolean; conditional: boolean }[] = []
  let imports = false
  cssLanguage.parser.parse(css).iterate({
    enter(node) {
      if (node.name === 'ImportStatement') imports = true
      if (node.name !== 'Declaration') return
      // A conditional group can wrap a rule or sit inside it.
      const owner = node.node.parent?.parent
      let rule = owner
      while (rule && rule.name !== 'RuleSet') rule = rule.parent
      const block = rule?.getChild('Block')
      if (!rule || !block) return
      const conditional = media || rule !== owner || rule.parent?.name !== 'StyleSheet'
      const selector = css.slice(rule.from, block.from).trim()
      const key = node.node.firstChild!
      const name = css.slice(key.from, key.to).toLowerCase()
      const values: string[] = []
      let important = false
      for (let token = key.nextSibling; token; token = token.nextSibling) {
        if (token.name === 'Important') important = true
        else if (token.name !== ':' && token.name !== 'Comment') values.push(css.slice(token.from, token.to))
      }
      rules.push({ selector, name, values, important, conditional })
      return false
    },
  })
  return { rules, imports }
}

/** Read the same longhand declarations a direct drag writes, including calc() and priority. */
export function inlineDragProperties(css = '') {
  const properties = new Map<string, string>()
  for (const { name, values, important } of declarations('*{' + css + '}').rules) {
    if (!/^(left|right|top|bottom|translate)$/.test(name)) continue
    if (properties.has(name) && !important && properties.get(name)!.endsWith(' !important')) continue
    properties.set(name, values.join(' ') + (important ? ' !important' : ''))
  }
  return properties
}

function readStyles(all: Element[]) {
  const sheets = all.filter(el => el.name === 'style').map(el =>
    declarations(el.children.map(child => child.type === 'text' ? child.data : '').join(''), !!el.attribs.media))
  const rules = sheets.flatMap(sheet => sheet.rules).filter(rule =>
    /^(position|display|visibility|pointer-events|opacity|clip|clip-path|background(?:-color|-image)?|inset|left|right|top|bottom|width|height|translate|rotate|scale)$/.test(rule.name))
  const selectors = new Map<string, (el: Element) => boolean>()
  function matches(el: Element, selector: string) {
    let query = selectors.get(selector)
    if (!query) {
      try { query = compile<DOM['node'], Element>(selector) } catch { query = () => false }
      selectors.set(selector, query)
    }
    return query(el)
  }
  const external = sheets.some(sheet => sheet.imports) || all.some(el =>
    el.name === 'link' && el.attribs.href && /(?:^|\s)stylesheet(?:\s|$)/i.test(el.attribs.rel))
  return (el: Element) => {
    const style = new Map<string, (typeof rules)[number]>()
    const translations = [], scales = []
    const set = (rule: (typeof rules)[number]) => {
      if (rule.name === 'inset' && rule.values.length > 0 && rule.values.length <= 4) {
        const [top, right = top, bottom = top, left = right] = rule.values
        for (const [name, value] of Object.entries({ top, right, bottom, left })) {
          if (value) set({ ...rule, name, values: [value] })
        }
      }
      if (rule.important || !style.get(rule.name)?.important) style.set(rule.name, rule)
    }
    // Keep stylesheet candidates separate. Source order alone cannot establish the winning translate.
    for (const rule of rules) {
      // A nested selector (especially &) cannot be matched outside its enclosing rules.
      if (!((rule.name === 'translate' || rule.name === 'scale') && rule.conditional && rule.selector.includes('&'))) {
        if (!matches(el, rule.selector)) continue
      }
      if (rule.name === 'translate') translations.push(rule)
      else if (rule.name === 'scale') scales.push(rule)
      else set(rule)
    }
    for (const rule of declarations('*{' + (el.attribs.style ?? '') + '}').rules) set(rule)
    const value = (key: string) => style.get(key)?.values.join(' ').toLowerCase() ?? el.attribs[key] ?? ''
    const positioned = /^(absolute|fixed)$/.test(value('position'))
    // A transparent background alone does not make a labelled button invisible.
    const empty = el.children.every(child => child.type === 'comment' || child.type === 'text' && !child.data.trim())
    const background = value('background') || value('background-color')
    // Native controls and replaced elements can paint their own content without child nodes.
    const clearByDefault = !background && !value('background-image') && el.namespace === 'http://www.w3.org/1999/xhtml'
      && !is(el, 'button,input,select,textarea,img,canvas,video,audio,iframe,object,embed')
    const transparent = /^0(?:\.0+)?%?$/.test(value('opacity')) || empty &&
      (clearByDefault || /transparent|rgba\([^)]*,\s*0\s*\)/.test(background))
    // A clipped announcement and an invisible hit surface can both be empty and
    // absolutely positioned. Only the latter can receive a pointer.
    const clipped = positioned && /^rect\(\s*0(?:px)?(?:[,\s]+0(?:px)?){3}\s*\)$/.test(value('clip'))
      || /^inset\(\s*50%\s*\)$/.test(value('clip-path'))
    const pointer = !clipped && value('display') !== 'none' && !/^(hidden|collapse)$/.test(value('visibility'))
      && value('pointer-events') !== 'none' && !is(el, '[hidden], [inert]')
    const overlay = positioned && transparent && pointer
    const inlineTranslate = style.get('translate')
    const override = !inlineTranslate?.important && translations.some(rule => rule.important)
    const inlineScale = style.get('scale')
    const scaleImportant = scales.some(rule => rule.important)
    const cssTransform: TransformRules = {
      scale: scaleImportant && !inlineScale?.important ? { values: [], important: true } : inlineScale,
      rotate: style.get('rotate'), width: style.get('width'), height: style.get('height'),
    }
    return { value, positioned, pointer, overlay, inlineTranslate, translations, external, override, cssTransform }
  }
}

function translateOverride() {
  return refuse('unproven', '样式表可能以 translate !important 覆盖行内写回，无法保证位移生效')
}

const member = (node: AnyNode) => node.type === 'MemberExpression' ? property(node.property, node.computed) : undefined
const nativeControl = 'button,a,input,select,textarea,summary'
const eventName = /^(?:click|dblclick|pointer(?:down|up|move)|mouse(?:down|up|move)|touch(?:start|end|move)|input|change)$/
function inspectScripts(source: string, doc: DOM['document'], all: Element[], target: Element, resize: DragStyles['resize'] = false) {
  // Independent CSS translate/scale compose with transform. A click animation
  // writing transform leaves the control and its native hit area together.
  const field = resize === true ? 'scale' : resize || 'translate'
  const geometry = (name?: string | null) => name === field || name === 'cssText' || name === 'all'
  // Large bundles are opaque for synchronous selection. Inline handlers
  // and the page's own small scripts remain inspectable beside a bundle.
  const { inputs } = scripts(source, 'html', undefined, 'interactive')
  const bound = new Set<DOM['node']>()
  if (!inputs.length) return { bound }
  const ast = syntax(inputs)
  const chain = new Set<DOM['node']>()
  for (let el: DOM['node'] | null = target; el; el = el.parent) chain.add(el)
  const ids = new Map<string, Element[]>()
  for (const el of all) {
    const id = el.attribs.id
    if (!id) continue
    const matches = ids.get(id)
    if (matches) matches.push(el)
    else ids.set(id, [el])
  }
  const byId = (id: string) => ids.get(id) ?? []
  const listeners = new Map<AnyNode, DOM['node'][] | undefined>()
  const assigned = new Set(ast.nodes.flatMap(n => n.type === 'AssignmentExpression' && n.left.type === 'Identifier'
    ? [ast.bindingAt(n.left, n.left.name)] : []))

  // Resolve lexical bindings, not matching identifier spellings in unrelated functions.
  function resolve(node: AnyNode): AnyNode {
    const seen = new Set<AnyNode>()
    while (node.type === 'Identifier' && !seen.has(node)) {
      seen.add(node)
      const id = ast.bindingAt(node, node.name)
      if (!id || assigned.has(id)) break
      const parent = ast.parent(id)
      if (parent?.type === 'FunctionDeclaration' && parent.id === id) return parent
      if (parent?.type !== 'VariableDeclarator' || !parent.init) break
      node = parent.init
    }
    return node
  }

  // An unknown receiver stays unknown. A resolved sibling is evidence that
  // its independent redraw cannot replace the selected element.
  function receivers(input: AnyNode): DOM['node'][] | undefined {
    const node = resolve(input)
    if (node.type === 'Identifier' && ast.bindingAt(node, node.name) === undefined) {
      if (['window', 'document', 'globalThis'].includes(node.name)) return [doc]
      const matches = byId(node.name)
      return matches.length ? matches : undefined
    }
    if (node.type === 'ThisExpression') return listeners.get(ast.enclosing(node)!)
    if (node.type === 'ChainExpression') return receivers(node.expression)
    if (node.type === 'MemberExpression') {
      const key = member(node)
      if (key === 'parentNode' || key === 'parentElement')
        return receivers(node.object)?.flatMap(el => el.parent ? [el.parent] : [])
      if (key === 'body' || key === 'documentElement') return query(doc, key === 'body' ? 'body' : 'html')
      if (key === 'currentTarget') return listeners.get(ast.enclosing(node)!)
    }
    if (node.type !== 'CallExpression') return
    const arg = node.arguments[0] && string(resolve(node.arguments[0]))
    let callee = node.callee
    // Resolve simple local selector helpers by their lexical parameter, never
    // by the helper's name. More complex functions remain unknown.
    const fn = resolve(callee)
    if (isFunction(fn)) {
      const param = fn.params[0], body = fn.body
      const result = body.type === 'BlockStatement'
        ? body.body.length === 1 && body.body[0].type === 'ReturnStatement' && body.body[0].argument : body
      if (fn.async || fn.generator || fn.params.length !== 1 || param.type !== 'Identifier' || assigned.has(param)
        || !result || result.type !== 'CallExpression' || result.arguments.length !== 1) return
      const selector = result.arguments[0]
      if (selector.type !== 'Identifier' || ast.bindingAt(selector, selector.name) !== param) return
      callee = result.callee
    }
    if (callee.type !== 'MemberExpression') return
    const method = member(callee)
    if (method === 'createElement' || method === 'createElementNS') return []
    if (!arg) return
    if (method === 'getElementById') return byId(arg)
    if (method === 'querySelector' || method === 'querySelectorAll') {
      const roots = receivers(callee.object)
      return roots?.flatMap(root => method === 'querySelector' ? query(root, arg).slice(0, 1) : query(root, arg))
    }
  }

  function register(handler: AnyNode, roots: DOM['node'][] | undefined) {
    roots?.forEach(root => bound.add(root))
    const fn = resolve(handler)
    if (!isFunction(fn) && fn.type !== 'Program') return
    const previous = listeners.get(fn)
    if (roots?.length) listeners.set(fn, previous ? previous.concat(roots) : roots)
  }
  for (const input of inputs) {
    if (!input.attribute || !eventName.test(input.attribute.name.slice(2))) continue
    const offset = input.attribute.span.start
    register(input.root, all.filter(el => el.startIndex != null && el.startIndex < offset &&
      (el.sourceCodeLocation?.startTag?.endOffset ?? 0) > offset))
  }
  for (const node of ast.nodes) {
    if (node.type === 'CallExpression' && node.arguments[1] && eventName.test(string(resolve(node.arguments[0])) ?? '')) {
      if (node.callee.type === 'MemberExpression' && member(node.callee) === 'addEventListener')
        register(node.arguments[1], receivers(node.callee.object))
      if (node.callee.type === 'Identifier' && node.callee.name === 'addEventListener') register(node.arguments[1], [doc])
    }
    if (node.type === 'AssignmentExpression') {
      const { left } = node
      const name = left.type === 'Identifier' ? left.name : member(left)
      if (name?.startsWith('on') && eventName.test(name.slice(2)))
        register(node.right, left.type === 'MemberExpression' ? receivers(left.object) : [doc])
    }
  }

  function assignsGeometry(input: AnyNode) {
    const obj = resolve(input)
    return obj.type === 'ObjectExpression' && obj.properties.some(p =>
      p.type === 'Property' && geometry(property(p.key, p.computed)))
  }

  function styleOwner(owner: AnyNode) {
    if (owner.type === 'MemberExpression' && member(owner) === 'style') return owner.object
    if (owner.type !== 'Identifier') return
    const id = ast.bindingAt(owner, owner.name)
    if (!id || assigned.has(id)) return
    const prop = ast.parent(id)
    if (prop?.type !== 'Property' || property(prop.key, prop.computed) !== 'style') return
    const pattern = ast.parent(prop)
    if (pattern?.type !== 'ObjectPattern') return
    const declaration = ast.parent(pattern)
    if (declaration?.type === 'VariableDeclarator') return declaration.init
  }

  for (const node of ast.nodes) {
    const write = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : undefined
    if (write?.type !== 'MemberExpression') continue
    const key = write.computed ? string(resolve(write.property)) : member(write)
    const args = node.type === 'CallExpression' ? node.arguments : []
    const assign = key === 'assign' && write.object.type === 'Identifier' && write.object.name === 'Object' && args.length > 1
    const owner = resolve(assign ? args[0] : write.object)
    const arg = args[0] && string(resolve(args[0]))
    const replacesSelf = key === 'outerHTML' || key === 'replaceWith'
    const rebuild = replacesSelf || key === 'innerHTML' || key === 'replaceChildren'
    const style = styleOwner(owner)
    const replacesStyle = key === 'style' || (key === 'setAttribute' || key === 'removeAttribute') && arg?.toLowerCase() === 'style'
    const changesProperty = (key === 'setProperty' || key === 'removeProperty') && geometry(arg)
    const changesGeometry = style && (geometry(key) || changesProperty || assign && args.slice(1).some(assignsGeometry))
    if (!rebuild && !replacesStyle && !changesGeometry) continue
    const roots = receivers(style ?? owner)
    // An unresolved component or renderer isn't evidence that it rewrites
    // this target. Replacing the control's own children keeps its style.
    if (!roots?.some(el => rebuild ? chain.has(el) && (el !== target || replacesSelf) : el === target)) continue
    return { failure: refuse('script-overwrites-transform', rebuild
      ? `脚本通过 ${key} 重建内容，无法确认目标及其祖先能保留位移`
      : `脚本可能通过 ${key} 覆写目标样式，重绘后位置可能回跳`) }
  }

  // A pointer read is common even on ordinary buttons (ripples, analytics,
  // swipes). Require the hit test itself to depend on an outside coordinate.
  // offsetX/Y and clientX/Y minus the moved rect already follow the box.
  const coordinate = /^(?:[xy]|(?:client|page|screen|layer)[XY])$/
  if (!inputs.some(input => /\b(?:[xy]|(?:client|page|screen|layer)[XY])\b/.test(input.code))) return { bound }
  for (const [handler, roots] of listeners) {
    if (!roots?.some(root => chain.has(root) && root !== doc && 'name' in root && !['body', 'html'].includes(root.name))) continue
    const functions = new Set([handler])
    const args = new Map<AnyNode, AnyNode>()
    function eventObject(node: AnyNode): boolean {
      const item = resolve(node)
      if (item.type === 'Identifier') {
        const id = ast.bindingAt(item, item.name)
        if (!id) return item.name === 'event'
        if (isFunction(handler) && id === handler.params[0]) return true
        const arg = args.get(id)
        return !!arg && eventObject(arg)
      }
      return item.type === 'MemberExpression' && item.object.type === 'MemberExpression'
        && /^(touches|changedTouches)$/.test(member(item.object) ?? '') && eventObject(item.object.object)
    }
    function ownRect(node: AnyNode) {
      const item = resolve(node)
      if (item.type !== 'MemberExpression') return false
      const rect = resolve(item.object)
      if (rect.type !== 'CallExpression' || rect.callee.type !== 'MemberExpression' || member(rect.callee) !== 'getBoundingClientRect') return false
      const receiver = resolve(rect.callee.object)
      return receivers(receiver)?.includes(target) || receiver.type === 'MemberExpression' &&
        member(receiver) === 'target' && eventObject(receiver.object)
    }
    function outside(node: AnyNode, seen = new Set<AnyNode>()): boolean {
      const item = resolve(node)
      if (seen.has(item)) return false
      seen.add(item)
      if (item.type === 'Identifier') {
        const id = ast.bindingAt(item, item.name)
        if (!id) return false
        const arg = args.get(id)
        if (arg) return outside(arg, seen)
        const prop = ast.parent(id)
        if (prop?.type !== 'Property' || !coordinate.test(property(prop.key, prop.computed) ?? '')) return false
        const pattern = ast.parent(prop)
        const owner = pattern && ast.parent(pattern)
        if (owner?.type === 'VariableDeclarator') return !!owner.init && eventObject(owner.init)
        return !!pattern && (isFunction(handler) && handler.params[0] === pattern || args.has(pattern) && eventObject(args.get(pattern)!))
      }
      if (item.type === 'MemberExpression') return coordinate.test(member(item) ?? '') && eventObject(item.object)
      if (item.type === 'UnaryExpression') return outside(item.argument, seen)
      if (item.type === 'CallExpression') return item.arguments.some(arg => outside(arg, seen))
      if (item.type !== 'BinaryExpression') return false
      if (ownRect(item.left) || ownRect(item.right)) return false
      return outside(item.left, seen) || outside(item.right, seen)
    }
    for (const fn of functions) {
      for (const n of ast.nodes) {
        if (ast.script(n) !== ast.script(fn) || n.start < fn.start || n.end > fn.end) continue
        if (n.type === 'CallExpression') {
          const callee = resolve(n.callee)
          if (isFunction(callee) && !functions.has(callee)) {
            functions.add(callee)
            callee.params.forEach((param, i) => { if (n.arguments[i]) args.set(param, n.arguments[i]) })
          }
        }
        const hit = n.type === 'BinaryExpression' && /^(<|>|<=|>=|==|!=|===|!==)$/.test(n.operator) && outside(n)
          || n.type === 'MemberExpression' && n.computed && outside(n.property)
          || n.type === 'CallExpression' && /^(get|isPointInPath|isPointInStroke)$/.test(member(n.callee) ?? '') && outside(n)
        if (hit) return { failure: target.name === 'canvas'
          ? refuse('canvas-manual-hit', 'Canvas 使用画布以外的坐标判定命中，移动后会错开原来的点击区域')
          : refuse('delegated-coordinate-hit', '事件处理依赖外部坐标范围或命中表，移动后可能错开原来的点击区域') }
      }
    }
  }
  return { bound }
}

/** The browser moves a DOM box and its native or delegated hit area together.
 * Only a writer or hit surface tied to this particular box can break that. */
export function proveHitTransformChain(source: string, targetSelectorOrId: string, options: DragStyles = {}): Proof | Refusal {
  const { doc, all } = parseSource(source)
  const selector = targetSelectorOrId.trim()
  const ids = all.filter(el => selector && el.attribs.id === selector)
  const matches = ids.length ? ids : query(doc, selector)
  const target = matches[0]
  if (matches.length !== 1 || target.startIndex == null)
    return refuse('unproven', '无法在源码中唯一定位目标元素')
  return proveTarget(source, doc, all, target, options)
}

function proveTarget(source: string, doc: DOM['document'], all: Element[], target: Element, options: DragStyles): Proof | Refusal {
  const start = target.startIndex!
  const styles = readStyles(all), own = styles(target)
  const script = inspectScripts(source, doc, all, target, options.resize)
  if (script.failure) return script.failure
  const branches = new Map<DOM['node'], DOM['node']>()
  for (let el: DOM['node'] = target; el.parent; el = el.parent) branches.set(el.parent, el)
  const zero = (value: string) => /^0(?:\.0+)?(?:%|px)?$/.test(value)
  const separate = all.some(el => {
    if (el === target || branches.has(el)) return false
    const refs = ['for', 'aria-controls', 'data-target', 'data-for', 'data-hit-for']
      .flatMap(key => el.attribs[key] ? [el.attribs[key].replace(/^#/, '')] : [])
    const linked = refs.includes(target.attribs.id)
    if (refs.length && !linked) return false
    const branch = el.parent && branches.get(el.parent)
    if (!linked && (!branch || !script.bound.has(el) && !is(el, nativeControl + ',[role="button"]'))) return false
    if (linked) {
      for (let parent = el.parent; parent; parent = parent.parent) if (parent === target) return false
    }
    const other = styles(el)
    if (linked && other.positioned && other.pointer && (other.overlay || el.attribs['data-hit-for'])) return true
    if (!other.overlay || !branch) return false
    // An invisible sibling elsewhere on the page is a separate control.
    // Look for coincident anchors or a cover across the same container.
    const covers = ['left', 'top', 'right', 'bottom'].every(side => zero(other.value(side)))
      && !other.value('width') && !other.value('height')
    if (covers) return true
    if (own.positioned) return [['left', 'right'], ['top', 'bottom']].every(pair =>
      pair.some(side => own.value(side) && own.value(side) !== 'auto' && own.value(side) === other.value(side)))
    return zero(other.value('left')) && zero(other.value('top')) && branch.parent?.children.find(node =>
      node !== el && 'name' in node && !['style', 'script'].includes(node.name)) === branch
  })
  if (separate)
    return refuse('detached-hitbox', '此元素另有独立定位的点击热区，单独移动会错开点击位置')
  const display = options.computedDisplay ?? own.value('display')
  // A tab or slide can be hidden in source and visible at the time of the
  // gesture. Its live box takes precedence over the initial state.
  const measured = options.computedDisplay !== undefined || options.computedTranslate !== undefined
  if (measured ? /^(none|contents)$/.test(options.computedDisplay ?? '')
    : is(target, '[hidden], input[type="hidden"]') || /^(none|contents)$/.test(display))
    return refuse('unproven', '目标没有独立的布局框')
  // Non-replaced inline boxes (notably <a>) ignore CSS transforms.
  const htmlBox = target.namespace === 'http://www.w3.org/1999/xhtml' && !own.positioned
  const inlineBox = htmlBox && (display === 'inline' || !display && is(target, 'a,span,label,em,strong,b,i,small,code'))
    && !is(target, 'button,img,canvas,input,select,textarea,iframe,video,audio,object,embed')
  if (options.resize) {
    const rule = own.cssTransform[options.resize === true ? 'scale' : options.resize]
    return { provable: true, start, inlineBox, cssTransform: own.cssTransform,
      important: !!rule?.important, axes: rule?.values ?? [] }
  }
  return translationProof(own, options, start, inlineBox)
}

function translationProof(own: ReturnType<ReturnType<typeof readStyles>>, options: DragStyles, start: number, inlineBox: boolean): Proof | Refusal {
  const { inlineTranslate: inline, translations } = own
  const computed = options.computedTranslate?.trim()
  if (own.override && !computed) return translateOverride()
  // Linked styles may contain the winning !important rule. Compose with the
  // observed translation and give just the moved property inline priority.
  const linked = own.override || own.external && !inline?.important
  if (linked && !computed) return refuse('unproven', '外链样式需要浏览器实测原始 translate')
  if (!computed && translations.some(rule => rule.conditional))
    return refuse('unproven', '嵌套或条件样式规则影响 translate，需要浏览器实测原始位移')
  let axes = linked ? undefined : inline?.values
  const variable = axes?.length === 1 && /^var\(/i.test(axes[0])
  if (computed && (!axes || variable || /^(none|initial|unset|inherit|revert|revert-layer)$/i.test(axes[0]))) {
    const observed = splitCssAxes(computed)
    // A single var() may expand to two or three axes. Wrapping that entire
    // list in calc() would invalidate the property in the browser.
    if (!variable || observed.length > 1 || computed === 'none') axes = observed
  }
  if (!axes) {
    if (translations.length > 1)
      return refuse('unproven', '多条样式规则影响 translate，需要浏览器实测原始位移')
    axes = translations[0]?.values ?? []
  }
  if (axes.length > 3 || /^(inherit|revert|revert-layer)$/i.test(axes[0] ?? ''))
    return refuse('unproven', '无法从源码确定原始位移')
  return { provable: true, start, inlineBox, important: linked || !!inline?.important,
    cssTransform: own.cssTransform,
    axes: /^(none|initial|unset)$/i.test(axes[0] ?? '') ? [] : axes }
}

function offset(value: string | undefined, pixels: number) {
  // Fold the trailing pixel offset so repeated nudges don't build an
  // ever-growing tree of calc()s around a percentage or a custom property.
  const prior = pixels && value && /^calc\((.+) ([+-]) (\d+(?:\.\d+)?)px\)$/i.exec(value)
  if (prior) {
    pixels += Number(prior[2] + prior[3])
    value = prior[1]
    if (!pixels) return 'calc(' + value + ')'
  }
  if (!value || value === '0') return pixels + 'px'
  if (!pixels) return value
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)px$/i.test(value)) return (parseFloat(value) + pixels) + 'px'
  return `calc(${value} ${pixels < 0 ? '-' : '+'} ${Math.abs(pixels)}px)`
}

/** A noninteractive box already has a proven source address. Reuse the
 * same CSS cascade and axis composition as the hit-tested control path. */
export function visualTranslation(source: string, start: number, options: DragStyles = {}) {
  const { doc, all } = parseSource(source)
  const target = all.find(el => el.startIndex === start)
  if (!target) return
  // The unmeasured path is also used when reviewing or reverting old edits.
  return options.computedTranslate !== undefined ? proveTarget(source, doc, all, target, options)
    : translationProof(readStyles(all)(target), options, start, false)
}

const precision = (n: number) => String(+n.toPrecision(8))
const expression = (value?: string) => value && /^(?:var|calc|min|max|clamp)\(/i.test(value)

/** Compose the edit with this element's independent CSS properties, leaving
 * transform, its origin and sibling rules alone. The live values account for
 * author stylesheets and previous edits. */
export function scaledCss(proof: Proof, measured: { scaleX: number; scaleY: number; scaleZ?: number },
  factorX: number, factorY = factorX) {
  const rule = proof.cssTransform.scale
  const [x, y, z] = rule?.values ?? []
  const axis = (declared: string | undefined, value: number, factor: number) => expression(declared)
    ? 'calc(' + declared + ' * ' + precision(factor) + ')' : precision(value * factor)
  const single = x && !y && measured.scaleX !== measured.scaleY
  const sx = axis(single ? undefined : x, measured.scaleX, factorX)
  const sy = axis(single ? undefined : y ?? x, measured.scaleY, factorY)
  const depth = measured.scaleZ ?? 1
  return [sx, ...(sx !== sy || z || depth !== 1 ? [sy] : []), ...(z || depth !== 1 ? [z || precision(depth)] : [])]
    .join(' ') + (rule?.important ? ' !important' : '')
}

export function rotatedCss(proof: Proof, original: number, degrees: number) {
  const rule = proof.cssTransform.rotate, angle = rule?.values.at(-1)
  const value = expression(angle)
    ? 'calc(' + angle + (degrees < 0 ? ' - ' : ' + ') + precision(Math.abs(degrees)) + 'deg)'
    : precision(original + degrees) + 'deg'
  return value + (rule?.important ? ' !important' : '')
}

function translateAxes([x, y, ...z]: string[], dx: number, dy: number) {
  return [offset(x, dx), offset(y, dy), ...z].join(' ')
}

export function localTranslationCss(computedTranslate: string | undefined, dx: number, dy: number) {
  const value = computedTranslate?.trim()
  // Called on every drag frame. Computed CSS already has canonical values,
  // so splitting axes is enough and avoids parsing a stylesheet per pointer.
  const axes = !value || value === 'none' ? [] : splitCssAxes(value)
  if (axes.length > 3) throw new Error('无法解析原始位移。')
  return translateAxes(axes, dx, dy)
}

export function translatedCss(proof: Proof, dx: number, dy: number) {
  return translateAxes(proof.axes, dx, dy) + (proof.important ? ' !important' : '')
}

/** The original pins and breakpoints still determine layout. Move the
 * rendered box afterwards, in pixels in its parent's local space. */
export function dragStylePatch(proof: Proof, dx: number, dy: number, _basis?: DragBasis) {
  const patch: Record<string, string> = {}
  if (dx || dy) patch.translate = translatedCss(proof, dx, dy)
  if (proof.inlineBox) patch.display = 'inline-block'
  return patch
}

export function applyElementDragToSource(source: string, target: string, delta: { dx: number; dy: number }, options?: DragStyles) {
  const proof = proveHitTransformChain(source, target, options)
  const reject = (failure: Refusal) => ({ ...failure, applied: false as const, source })
  if (!proof.provable) return reject(proof)
  const tag = parseHtmlStartTag(source, proof.start)
  const attrs = tag?.attributes.filter(attr => attr.name === 'style') ?? []
  if (!tag || attrs.length > 1 || !Number.isFinite(delta.dx) || !Number.isFinite(delta.dy))
    return reject(refuse('unproven', '起始标签、样式属性或位移量不明确'))
  const patch = dragStylePatch(proof, delta.dx, delta.dy, options?.basis)
  const attr = attrs[0]
  let css: string
  try {
    css = patchCompositionInlineStyle(attr?.decodedValue ?? '', patch)
  } catch {
    return reject(refuse('unproven', '无法在保留原有声明的同时更新行内样式'))
  }
  const at = tag.end - (tag.selfClosing ? 2 : 1)
  const from = attr?.valueSpan?.start ?? attr?.span.end ?? at
  const to = attr?.valueSpan?.end ?? from
  const text = attr?.quote ? escapeHtmlAttribute(css, attr.quote)
    : (attr ? attr.valueSpan ? '' : '=' : ' style=') + '"' + escapeHtmlAttribute(css, '"') + '"'
  const candidate = source.slice(0, from) + text + source.slice(to)
  // Adding or changing style may activate a selector and invalidate the original locator.
  if (/\[\s*style\b/i.test(source)) {
    const { doc, all } = parseSource(candidate)
    const updated = all.find(el => el.startIndex === proof.start)
    if (!updated) return reject(refuse('unproven', '无法在写后源码中定位原目标'))
    const after = proveTarget(candidate, doc, all, updated, options ?? {})
    if (!after.provable) return reject(after)
    if (after.important && !proof.important) return reject(translateOverride())
  }
  return { applied: true as const, provable: true as const, source: candidate, patch }
}
