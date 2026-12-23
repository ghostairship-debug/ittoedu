import { cssLanguage } from '@codemirror/lang-css'
import type { AnyNode } from 'acorn'
import { is, selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { patchCompositionInlineStyle } from '../../composition/inlineStyle'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlStartTag } from '../htmlSourceScanner'
import type { DragBasis } from '../preview/contracts'
import { isFunction, property, scripts, string, syntax } from '../programRouteSyntax'

type Element = DOM['element']
type Category = 'canvas-manual-hit' | 'detached-hitbox' | 'script-overwrites-transform'
  | 'delegated-coordinate-hit' | 'unproven'
type Refusal = { provable: false; level: 'L3'; category: Category; reason: string }
type Edge = 'left' | 'right' | 'top' | 'bottom'
type Insets = Partial<Record<Edge, { value: string; important: boolean }>>
type BoxStyle = 'rotate' | 'width' | 'height'
type TransformRules = Partial<Record<BoxStyle | 'scale', { values: string[]; important: boolean }>>
type Proof = { provable: true; start: number; axes: string[]; important: boolean; inlineBox: boolean
  external?: boolean; insets?: Insets; cssTransform: TransformRules }
type DragStyles = { computedTranslate?: string; computedDisplay?: string; resize?: boolean | BoxStyle; basis?: DragBasis }

function refuse(category: Category, reason: string): Refusal {
  return { provable: false, level: 'L3', category, reason: reason + '。未改动源码，请在源文件中同步调整。' }
}

function query(root: DOM['node'], selector: string): Element[] {
  try { return selectAll<DOM['node'], Element>(selector, root) } catch { return [] }
}

function parseSource(source: string) {
  const doc = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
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
  const rules = sheets.flatMap(sheet => sheet.rules)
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
      if (!((rule.name === 'translate' || rule.name === 'scale') && rule.conditional)) {
        try { if (!is(el, rule.selector)) continue } catch { continue }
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
    const override = translations.some(rule => rule.important && (rule.conditional || !inlineTranslate?.important))
    const inlineScale = style.get('scale')
    const scaleImportant = scales.some(rule => rule.important)
    const insets = () => {
      if (!positioned) return
      const result: Insets = {}
      for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
        const item = style.get(edge)
        if (item && !/^(auto|initial|unset|inherit|revert|revert-layer)$/i.test(value(edge))) {
          result[edge] = { value: item.values.join(' '), important: item.important }
        }
      }
      return result
    }
    const cssTransform: TransformRules = {
      scale: scaleImportant && !inlineScale?.important ? { values: [], important: true } : inlineScale,
      rotate: style.get('rotate'), width: style.get('width'), height: style.get('height'),
    }
    return { value, positioned, pointer, overlay, inlineTranslate, translations, external, override, cssTransform, insets }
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
  const geometry = (name?: string | null) => name === 'translate' || name === 'cssText' || name === 'all'
    || !!resize && name === (resize === true ? 'scale' : resize)
  const { inputs, opaque } = scripts(source)
  const ast = syntax(inputs)
  const chain = new Set<DOM['node']>()
  for (let el: DOM['node'] | null = target; el; el = el.parent) chain.add(el)
  const byId = (id: string) => all.filter(el => el.attribs.id === id)
  const listeners = new Map<AnyNode, DOM['node'][] | undefined>()
  const bound = new Set<DOM['node']>()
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
      if (parent?.type === 'FunctionDeclaration') return parent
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
    if (!listeners.has(fn)) listeners.set(fn, roots)
    else listeners.set(fn, previous && roots && previous.concat(roots))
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
    return obj.type !== 'ObjectExpression' || obj.properties.some(p =>
      p.type === 'SpreadElement' || geometry(property(p.key, p.computed)))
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
    // Replacing the control's children keeps its own style and event target.
    if (roots && !roots.some(el => rebuild ? chain.has(el) && (el !== target || replacesSelf) : el === target)) continue
    return { failure: refuse('script-overwrites-transform', rebuild
      ? `脚本通过 ${key} 重建内容，无法确认目标及其祖先能保留位移`
      : `脚本可能通过 ${key} 覆写目标样式，重绘后位置可能回跳`) }
  }

  // Follow the handler and local helpers only. A different widget can use
  // coordinates without affecting native hit testing here.
  for (const [handler, roots] of listeners) {
    if (roots && !roots.some(root => chain.has(root))) continue
    const functions = new Set([handler])
    let coordinates = false, lookup = false
    for (const fn of functions) {
      for (const n of ast.nodes) {
        if (ast.script(n) !== ast.script(fn) || n.start < fn.start || n.end > fn.end) continue
        const key = n.type === 'Property' ? property(n.key, n.computed) : member(n)
        if (/^(?:[xy]|(?:client|offset|page|screen|layer)[XY])$/.test(key ?? '')) coordinates = true
        if (n.type === 'BinaryExpression' && /^(<|>|<=|>=|==|!=|===|!==)$/.test(n.operator) ||
          n.type === 'MemberExpression' && n.computed || /^(find|some|filter|get|getBoundingClientRect|isPointInPath)$/.test(key ?? ''))
          lookup = true
        if (n.type === 'CallExpression') {
          const callee = resolve(n.callee)
          if (isFunction(callee)) functions.add(callee)
        }
      }
    }
    if (coordinates && lookup) return { failure: target.name === 'canvas'
      ? refuse('canvas-manual-hit', 'Canvas 使用脚本坐标判定命中，移动画布无法保证绘制区域与命中公式同步')
      : refuse('delegated-coordinate-hit', '事件处理依赖坐标范围或命中表，无法证明它会随目标一起移动') }
  }
  // A native control owns its browser hit box even with external scripts.
  // Custom coordinate surfaces still need an inspectable hit implementation.
  const visualBox = resize && !bound.has(target) && !is(target, 'canvas,svg g,[role="button"],[onclick]')
  if (!visualBox && !is(target, nativeControl) && (opaque.length || all.some(el => el.name === 'script' && 'src' in el.attribs)))
    return { failure: refuse('unproven', '存在未解析或外部脚本，无法核对其对热区的写入') }
  return { direct: bound.has(target), bound }
}

/** Static-source prototype. Success concerns the element's own CSS translation
 * space. Viewport-to-parent conversion belongs to the live drag probe. */
export function proveHitTransformChain(source: string, targetSelectorOrId: string, options: DragStyles = {}): Proof | Refusal {
  const { doc, all } = parseSource(source)
  const selector = targetSelectorOrId.trim()
  const ids = all.filter(el => selector && el.attribs.id === selector)
  const matches = ids.length ? ids : query(doc, selector)
  const target = matches[0]
  if (matches.length !== 1 || target.startIndex == null)
    return refuse('unproven', '无法在源码中唯一定位目标元素')

  const styles = readStyles(all), own = styles(target)
  const script = inspectScripts(source, doc, all, target, options.resize)
  if (script.failure) return script.failure
  const ancestors = new Set<DOM['node']>()
  for (let el = target.parent; el; el = el.parent) ancestors.add(el)
  const separate = all.some(el => {
    if (el === target) return false
    const refs = ['for', 'aria-controls', 'data-target', 'data-for', 'data-hit-for']
      .flatMap(key => el.attribs[key] ? [el.attribs[key].replace(/^#/, '')] : [])
    const linked = refs.includes(target.attribs.id)
    if (refs.length && !linked) return false
    if (!linked && (!el.parent || !ancestors.has(el.parent) || ancestors.has(el))) return false
    const other = styles(el)
    if (linked && other.positioned && other.pointer) return true
    if (!other.overlay) return false
    // Position and transparency alone describe decoration too. Look for an
    // actual native, explicit or delegated hit receiver on this branch.
    if (is(el, nativeControl + ',[role="button"]') || other.value('cursor') === 'pointer') return true
    for (let node: DOM['node'] | null = el; node; node = node.parent)
      if (script.bound.has(node)) return true
    return false
  })
  if (separate || own.overlay || !own.pointer)
    return refuse('detached-hitbox', '视觉元素不独立承载点击或另有定位热区，单独移动无法保证点击位置同步')

  // A canvas is its own replaced element, including a drawing with no listener.
  // Coordinate-based hit regions have already been checked above.
  if (!options.resize && !script.direct && !is(target, nativeControl + ',canvas,[role="button"],svg g'))
    return refuse('unproven', '未找到目标自身的原生命中或事件绑定')
  const display = options.computedDisplay ?? own.value('display')
  if (is(target, ':disabled, [hidden], input[type="hidden"]') || /^(none|contents)$/.test(display))
    return refuse('unproven', '目标已禁用或没有可点击的布局框')
  // Non-replaced inline boxes (notably <a>) ignore CSS transforms.
  const htmlBox = target.namespace === 'http://www.w3.org/1999/xhtml' && !own.positioned
  if (options.resize) {
    const inlineBox = htmlBox && display === 'inline' && !is(target, 'img,canvas,input,iframe,video,audio,object,embed')
    const rule = own.cssTransform[options.resize === true ? 'scale' : options.resize]
    return { provable: true, start: target.startIndex, inlineBox, cssTransform: own.cssTransform,
      important: !!rule?.important, axes: rule?.values ?? [] }
  }
  const inlineBox = htmlBox && is(target, 'a,span,label') && !own.value('display') && (!display || display === 'inline')
  if (htmlBox && display === 'inline' && !inlineBox && !is(target, 'button,input,select,textarea,canvas'))
    return refuse('unproven', '目标显式使用行内布局，无法保证 CSS 位移生效')
  return translationProof(own, options, target.startIndex, inlineBox)
}

function translationProof(own: ReturnType<ReturnType<typeof readStyles>>, options: DragStyles, start: number, inlineBox: boolean): Proof | Refusal {
  const { inlineTranslate: inline, translations } = own
  if (own.override) return translateOverride()
  const computed = options.computedTranslate?.trim()
  // Linked styles may contain the winning !important rule. Compose with the
  // observed translation and give just the moved property inline priority.
  const linked = own.external && !inline?.important
  if (linked && !computed) return refuse('unproven', '外链样式需要浏览器实测原始 translate')
  if (!computed && translations.some(rule => rule.conditional))
    return refuse('unproven', '嵌套或条件样式规则影响 translate，需要浏览器实测原始位移')
  let axes = linked ? undefined : inline?.values
  if (computed && (!axes || /^(none|initial|unset|inherit|revert|revert-layer)$/i.test(axes[0]))) {
    axes = declarations(`*{translate:${computed}}`).rules[0]?.values
    if (!axes?.length) return refuse('unproven', '无法解析浏览器实测的 translate')
  }
  if (!axes) {
    if (translations.length > 1)
      return refuse('unproven', '多条样式规则影响 translate，需要浏览器实测原始位移')
    axes = translations[0]?.values ?? []
  }
  if (axes.length > 3 || /^(inherit|revert|revert-layer)$/i.test(axes[0] ?? ''))
    return refuse('unproven', '无法从源码确定原始位移')
  return { provable: true, start, inlineBox, important: linked || !!inline?.important,
    external: own.external, insets: own.insets(), cssTransform: own.cssTransform,
    axes: /^(none|initial|unset)$/i.test(axes[0] ?? '') ? [] : axes }
}

function offset(value: string | undefined, pixels: number) {
  if (!value || value === '0') return pixels + 'px'
  if (!pixels) return value
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)px$/i.test(value)) return (parseFloat(value) + pixels) + 'px'
  return `calc(${value} ${pixels < 0 ? '-' : '+'} ${Math.abs(pixels)}px)`
}

/** A noninteractive box already has a proven source address. Reuse the
 * same CSS cascade and axis composition as the hit-tested control path. */
export function visualTranslation(source: string, start: number, options: DragStyles = {}) {
  const { all } = parseSource(source)
  const target = all.find(el => el.startIndex === start)
  return target && translationProof(readStyles(all)(target), options, start, false)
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

export function translatedCss(proof: Proof, dx: number, dy: number) {
  const [x, y, ...z] = proof.axes
  return [offset(x, dx), offset(y, dy), ...z].join(' ') + (proof.important ? ' !important' : '')
}

/** Preserve percentage offsets in the original containing block. A pair of
 * opposing pins must travel together to avoid resizing a stretched box.
 * Unanchored axes (including ordinary flex gaps) still move in local pixels. */
export function dragStylePatch(proof: Proof, dx: number, dy: number, basis?: DragBasis) {
  const patch: Record<string, string> = {}
  const pins: Insets = basis?.insets ? {} : proof.insets ?? {}
  if (basis?.insets) for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
    const value = basis.insets[edge]
    if (value) pins[edge] = { value, important: !!proof.external || !!proof.insets?.[edge]?.important }
  }
  const move = (start: Edge, end: Edge, delta: number, extent?: number) => {
    if (!delta || !extent || ![pins[start], pins[end]].some(pin => pin && /%|var\(/.test(pin.value))) return delta
    for (const edge of [start, end]) {
      const pin = pins[edge]
      if (!pin) continue
      const percent = delta / extent * (edge === start ? 100 : -100)
      const value = /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(pin.value)
        ? Number((parseFloat(pin.value) + percent).toFixed(8)) + '%'
        : 'calc(' + pin.value + (percent < 0 ? ' - ' : ' + ') + Math.abs(percent) + '%)'
      patch[edge] = value + (pin.important ? ' !important' : '')
    }
    return 0
  }
  const x = move('left', 'right', dx, basis?.width), y = move('top', 'bottom', dy, basis?.height)
  if (x || y) patch.translate = translatedCss(proof, x, y)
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
  const { doc: nextDoc, all: nextAll } = parseSource(candidate)
  const updated = nextAll.find(el => el.startIndex === proof.start)
  if (!updated) return reject(refuse('unproven', '无法在写后源码中定位原目标'))
  if (readStyles(nextAll)(updated).override) return reject(translateOverride())
  const script = inspectScripts(candidate, nextDoc, nextAll, updated)
  if (script.failure) return reject(script.failure)
  return { applied: true as const, provable: true as const, source: candidate, patch }
}
