import { sourcePageAction } from '../../shared/html/glxPageTargets'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { glxGestureId, type GlxGesture } from '../../shared/html/v2/glxGesture'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'

export type GestureSite = { gesture: GlxGesture; branch: number; index: number }
export type OriginalSite = {
  node: HtmlSourceNode
  patch: (id: string) => Record<string, string | null>
  constrained?: boolean
}
export type Route = {
  trigger: string; to?: string; cameraId?: string; stateId?: string; back?: boolean; disabled?: boolean
  relative?: number; jump?: boolean; restart?: boolean; outlet?: string
  target?: string; seconds?: number; name?: string; dropBlockId?: string
  original?: OriginalSite; site?: GestureSite; issue?: string; inactive?: boolean
}
export type FlowItem = {
  label: string; slot: number; start?: number; selector?: string; tag?: string; routes: Route[]
}
const media = ['audio', 'video']
const visible = ['a', 'button', 'img', 'input', 'textarea', 'select', 'canvas', 'svg', 'picture', ...media]
const labels: Record<string, string> = { img: '图片', audio: '音频', video: '视频', button: '按钮', input: '输入框',
  svg: '矢量图', canvas: '画布', select: '选项', a: '链接', textarea: '输入区' }

function elementLabel(node: HtmlSourceNode) {
  const a = node.attributes
  if (node.name === 'body') return '整个页面'
  const text = node.children.find(n => n.kind === 'text')?.value?.trim()
  const nested = node.name === 'button' || node.name === 'a'
    ? flattenHtmlSourceNodes(node.children).find(n => n.value || n.attributes.alt) : undefined
  return (a['aria-label'] || a.alt || a.title || text || nested?.value || nested?.attributes.alt ||
    a.placeholder || a.id || labels[node.name] || node.name).replace(/\s+/g, ' ').trim().slice(0, 64)
}

// An ordinal among actual body elements survives adding an ID, script or style.
// It is local to the current draft, never persisted as another source identity.
export function flowElements(source: string) {
  const body = flattenHtmlSourceNodes(inspectHtmlSource(source).roots).find(n => n.name === 'body')
  const elements: HtmlSourceNode[] = []
  function visit(node: HtmlSourceNode) {
    if (node.kind !== 'element' || ['template', 'noscript'].includes(node.name)) return
    if (node.address || node.name === 'body') elements.push(node)
    node.children.forEach(visit)
  }
  if (body) visit(body)
  return elements
}

function fixed(node: HtmlSourceNode): Route | undefined {
  const a = node.attributes
  const original = sourcePageAction(node)
  const cameraId = a['data-camera'], stateId = a['data-state']
  const pulse = a.onclick?.includes('this.dataset.jump') && a.onclick.includes('motion.finished.then(')
  const to = original?.target ?? a['data-jump']
  if (!to && !cameraId && !stateId) return
  const route: Route = { trigger: 'click', to, cameraId, stateId }
  if (stateId || a.onclick && !original && !pulse) return { ...route, issue: '含原程序或页内状态，请在原件中编辑。' }
  route.original = {
    node, constrained: !!pulse || 'data-jump-when' in a,
    patch: original?.patch ?? (id => ({ 'data-jump': id || null, 'data-camera': null })),
  }
  return route
}

function triggerOf(event?: string) {
  if (event && /^(?:keydown|keyup|keypress)$/.test(event)) return 'keyboard'
  return event ?? 'program'
}

// Only static reader calls are evidence. A local variable called reader, a
// comment or a data record is not a navigation edge.
function programCalls(source: string, nodes: HtmlSourceNode[], items: FlowItem[], authored: ReturnType<typeof gestureScripts>) {
  if (!source.includes('reader')) return
  const ast = syntax(scripts(source).inputs.filter(s => !authored.some(g => g.rules && g.from <= s.offset && s.offset < g.to)))
  for (const call of ast.nodes) {
    if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') continue
    const ref = call.callee.object
    if (ref.type === 'Identifier' && ref.name === 'reader') {
      if (ast.bindingAt(ref, 'reader') !== undefined) continue
    } else if (ref.type !== 'MemberExpression' || property(ref.property, ref.computed) !== 'reader' ||
      ref.object.type !== 'Identifier' || ref.object.name !== 'window' || ast.bindingAt(ref.object, 'window') !== undefined) continue
    const method = property(call.callee.property, call.callee.computed)
    const id = string(call.arguments[0]) ?? undefined
    const script = ast.script(call)
    let event = script.attribute?.name.slice(2)
    for (let parent = ast.parent(call); !event && parent; parent = ast.parent(parent)) {
      if (parent.type === 'CallExpression' && parent.callee.type === 'MemberExpression' &&
        property(parent.callee.property, parent.callee.computed) === 'addEventListener') event = string(parent.arguments[0]) ?? undefined
    }
    const route: Route = { trigger: triggerOf(event) }
    switch (method) {
      case 'go': route.to = id; break
      case 'camera': route.cameraId = id; break
      case 'outlet': route.outlet = id; break
      case 'jump': route.jump = true; break
      case 'next': route.relative = 1; break
      case 'previous': route.relative = -1; break
      case 'back': route.back = true; break
      case 'restart': route.restart = true; break
      default: continue
    }
    const slot = script.attribute ? nodes.findLastIndex(n => (n.address?.from ?? Infinity) < script.offset) : -1
    const item = items[slot]
    if (item && event === 'click' && item.routes.some(r => r.original && r.to === id && method === 'go')) continue
    if (item) {
      const body = script.root.type === 'Program' ? script.root.body : []
      if (!item.routes.length && event === 'click' && body.length === 1 &&
        body[0].type === 'ExpressionStatement' && body[0].expression === call &&
        ((method === 'go' || method === 'camera') && id && call.arguments.length === 1 || method === 'back' && !call.arguments.length)) {
        route.original = { node: nodes[slot], patch: page => ({ onclick: null, 'data-jump': page || null }) }
      }
      item.routes.push(route)
    }
    else items.push({ slot: items.length, start: script.offset + call.start, label: script.label || '程序 · reader.' + method, routes: [route] })
  }
}

export function inspectFlowHtml(source: string) {
  const nodes = flowElements(source)
  const items = nodes.map((node, slot): FlowItem => {
    const route = fixed(node)
    const id = node.attributes.id
    return { slot, label: elementLabel(node), start: node.address?.from, tag: node.name,
      selector: id ? glxGestureId(id) : node.name === 'body' ? 'body' : undefined, routes: route ? [route] : [] }
  })
  const authored = gestureScripts(source)
  programCalls(source, nodes, items, authored)
  for (const gesture of authored.flatMap(script => script.rules ?? [])) {
    const matches = items.filter(i => gesture.selector === 'body' ? i.tag === 'body' : i.selector === gesture.selector)
    let item = matches.length === 1 ? matches[0] : undefined
    if (!item) {
      item = { label: gesture.selector, slot: items.length, routes: [] }
      items.push(item)
    }
    const { kind, direction, target, seconds, name } = gesture.trigger
    const trigger = kind === 'swipe' ? 'swipe-' + (direction ?? 'left') : kind
    for (const [branch, rule] of gesture.branches.entries()) {
      for (const [index, action] of rule.actions.entries()) {
        const route: Route = { trigger, target, seconds, name, disabled: !!action.disabled || gesture.enabled === false,
          site: { gesture, branch, index } }
        if (action.kind === 'page') route.to = action.target
        else if (action.kind === 'camera') route.cameraId = action.target
        else if (action.kind === 'back') route.back = true
        else if (action.kind === 'outlet') route.outlet = action.target
        else continue
        if (!item.tag) route.issue = '原件中未找到触发对象'
        item.routes.push(route)
      }
    }
  }
  return items.filter(item => {
    if (item.routes.length) return true
    const node = nodes[item.slot], a = node.attributes
    return node.name === 'body' || visible.includes(node.name) || a.id || a.role || a['aria-label'] ||
      node.children.some(n => n.kind === 'text' && n.value?.trim())
  })
}
