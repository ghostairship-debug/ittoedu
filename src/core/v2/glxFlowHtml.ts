import { sourcePageAction } from '../../shared/html/glxPageTargets'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { eventSites, type EventSite } from './glxEventSource'
import { glxGestureId, type GlxGesture } from '../../shared/html/v2/glxGesture'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'
import { htmlOwner, localReference } from './glxDeliveryFiles'
import { pathKey } from './projectPaths'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { exceedsScriptBudget } from '../../shared/html/programRouteSyntax'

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
  original?: OriginalSite; site?: GestureSite; program?: EventSite; issue?: string; inactive?: boolean
}
export type FlowItem = {
  label: string; slot: number; start?: number; end?: number; selector?: string; tag?: string; routes: Route[]; computed?: string[]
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
  if (stateId && (!a['data-jump'] || a.onclick || cameraId) || a.onclick && !original && !pulse)
    return { ...route, issue: '含原程序或页内状态，请在原件中编辑。' }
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

// Only explicit destinations become graph edges. Computed calls still own
// their trigger, so a second handler must not be installed on that gesture.
function programCalls(source: string, nodes: HtmlSourceNode[], items: FlowItem[], authored: ReturnType<typeof gestureScripts>) {
  for (const action of eventSites(source, nodes, authored)) {
    const { event, slot, method, id } = action
    if (action.classTarget) continue
    const item = items[slot]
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
    if (item && event === 'click') {
      const original = item.routes.find(r => r.original)
      // sourcePageAction already projected this exact inline call. A second
      // listener may reach the same page but has a different source span.
      if (action.singleClick && original?.original?.node.attributes.onclick && original.to === id && method === 'go') continue
      if (original && !original.original?.node.attributes.onclick) {
        if (action.cancelsDefault) item.routes = item.routes.filter(r => r !== original)
        else {
          original.name = nodes[slot].attributes.href && !nodes[slot].attributes['data-jump'] ? '默认链接' : '默认跳转'
          route.name = '程序动作'
        }
      }
    }
    if (!id && ['go', 'camera', 'outlet'].includes(method)) {
      if (item) {
        // The quick animation already exposes its destination as data-jump.
        const handler = nodes[slot].attributes.onclick
        if (action.inline && method === 'go' && handler?.includes('motion.finished.then(') &&
          handler.includes('if (this.dataset.jump) window.reader.go(this.dataset.jump)')) continue
        ;(item.computed ??= []).push(route.trigger)
      } else items.push({ slot: items.length, start: action.start, label: action.label || '程序 · reader.' + method,
        routes: [], computed: [route.trigger] })
      continue
    }
    if (item) {
      if (!item.routes.length && action.singleClick && ['go', 'camera', 'back'].includes(method)) {
        route.original = { node: nodes[slot], patch: page => ({ onclick: null, 'data-jump': page || null }) }
      } else if (action.write) route.program = action
      item.routes.push(route)
    } else items.push({ slot: items.length, start: action.start, label: action.label || '程序 · reader.' + method, routes: [route] })
  }
}

type FileLinks = { path: string; pages: readonly { path: string; id: string }[] }
function link(node: HtmlSourceNode, base: string, pages: FileLinks['pages']): Route | undefined {
  const attrs = node.attributes, ref = attrs.href
  if (node.name !== 'a' || !ref || !/\.html?(?:[?#]|$)/i.test(ref) || 'download' in attrs || attrs.onclick) return
  const path = localReference(base, ref)
  if (!path || pathKey(path) === pathKey(base) && ref.includes('#')) return
  const targets = pages.filter(p => pathKey(p.path) === pathKey(path))
  if (targets.length !== 1) return
  return { trigger: 'click', to: targets[0].id, original: { node, patch(id): Record<string, string | null> {
    if (!id) return { href: null }
    const target = pages.find(p => p.id === id)!
    if (pages.some(p => p !== target && pathKey(p.path) === pathKey(target.path)) || pathKey(target.path) === pathKey(base) && ref.includes('#'))
      return { href: '#', 'data-jump': id }
    const from = base.split('/').slice(0, -1), to = target.path.split('/')
    while (from.length && from[0] === to[0]) { from.shift(); to.shift() }
    return { href: '../'.repeat(from.length) + to.map(encodeURIComponent).join('/') + ref.slice(ref.split(/[?#]/)[0].length) }
  } } }
}

export function inspectFlowHtml(source: string, nodes = flowElements(source), files?: FileLinks) {
  const base = files && files.pages.length > 1 && /href/i.test(source) ? htmlOwner(files.path, scanHtmlSource(source).tokens) : undefined
  const items = nodes.map((node, slot): FlowItem => {
    const route = fixed(node) ?? (base && files ? link(node, base, files.pages) : undefined)
    const id = node.attributes.id
    return { slot, label: elementLabel(node), start: node.address?.from, end: node.address?.to, tag: node.name,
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
        else if (action.kind === 'state') route.stateId = action.target
        else if (action.kind === 'back') route.back = true
        else if (action.kind === 'outlet') route.outlet = action.target
        else continue
        if (!item.tag) route.issue = '原件中未找到触发对象'
        item.routes.push(route)
      }
    }
  }
  return items.filter(item => {
    if (item.routes.length || item.computed) return true
    const node = nodes[item.slot], a = node.attributes
    return node.name === 'body' || visible.includes(node.name) || a.id || a.role || a['aria-label'] ||
      node.children.some(n => n.kind === 'text' && n.value?.trim())
  })
}

// Stamp the graph's parsed trigger on its own opening tag, before any script
// can reorder the document. Never infer a source from live DOM order or text.
export function markPreviewTriggers(source: string, files: FileLinks) {
  if (!/data-(?:jump|camera|state)|reader\b|href\s*=/i.test(source)) return source
  // FileReader, generated markup in JS and embedded page data are not
  // triggers on the original document. Avoid building a DOM just for them.
  if (!scanHtmlSource(source).tokens.some(t => {
    if (t.rawKind === 'script') {
      const body = source.slice(t.span.start, t.span.end)
      return /\breader\b/.test(body) && !exceedsScriptBudget(body)
    }
    return t.kind === 'start-tag' && t.attributes?.some(a => /^data-(?:jump|camera|state)$/.test(a.name) ||
      a.name === 'href' && files.pages.length > 1 || a.name.startsWith('on') && a.decodedValue?.includes('reader'))
  })) return source
  const items = inspectFlowHtml(source, undefined, files)
    .filter(item => item.tag && item.start !== undefined && item.routes.length)
    .sort((a, b) => b.start! - a.start!)
  for (const item of items) {
    const at = item.start! + 1 + item.tag!.length
    source = source.slice(0, at) + ' data-glx-trigger="' + item.slot + '"' + source.slice(at)
  }
  return source
}
