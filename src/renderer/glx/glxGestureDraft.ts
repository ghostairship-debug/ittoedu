import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { glxGestureId, glxGestureSelector, writeGlxGesture,
  type GlxAction, type GlxGesture, type GlxTrigger } from '../../shared/html/v2/glxGesture'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'
import { elementAt, type EditorHit } from './glxSourceEditing'

export const triggerLabels: Record<GlxTrigger['kind'], string> = {
  click: '单击', dblclick: '双击', swipe: '滑动', drop: '拖入目标', drag: '连续拖动', enter: '进入页面',
  time: '媒体到达时间', ended: '媒体结束', animationend: '动画结束', event: '程序事件',
}
export const actionLabels: Record<GlxAction['kind'], string> = {
  page: '前往页面', camera: '切换镜头', back: '返回来处', show: '显示', hide: '隐藏', toggle: '切换显隐',
  animate: '播放动画', play: '播放媒体', pause: '暂停媒体', outlet: '触发出口', event: '发送事件',
}
export const directions = { left: '向左', right: '向右', up: '向上', down: '向下' }
export const nodeActions = new Set(['show', 'hide', 'toggle', 'play', 'pause'])
export const media = (tag: string) => tag === 'video' || tag === 'audio'

function compact(node: HtmlSourceNode) {
  const a = node.attributes
  const value = a['aria-label'] || a.alt || a.title || a.placeholder || a.name ||
    node.children.find(n => n.kind === 'text' && n.value?.trim())?.value || a.id
  return value?.trim().replace(/\s+/g, ' ').slice(0, 26)
}

// Unknown ID-less objects are represented only inside this uncommitted draft.
// Allocate ordinary DOM IDs once, only for the endpoints actually used.
export function gestureView(source: string, hit?: EditorHit) {
  const tree = inspectHtmlSource(source)
  const elements = flattenHtmlSourceNodes(tree.roots).filter(node => node.kind === 'element' && (node.address || node.name === 'body') &&
    !['html', 'head', 'meta', 'link', 'title', 'base', 'template', 'noscript', 'source', 'track', 'option'].includes(node.name))
  const names = new Map<string, number>()
  for (const { attributes: { id } } of elements) if (id) names.set(id, (names.get(id) || 0) + 1)
  const entries = elements.flatMap((node, i) => {
    const { id } = node.attributes, start = node.address?.from ?? -1
    if (id && names.get(id) !== 1) return []
    const key = node.name === 'body' ? 'body' : id ? glxGestureId(id) : '@' + start
    const value = compact(node)
    return [{ node, key, start, label: node.name === 'body' ? '整个页面' :
      (value || node.name) + ' · ' + (id && id !== value ? '#' + id : node.name + ' ' + (i + 1)) }]
  })
  const available = new Map(entries.map(entry => [entry.key, entry]))
  const keyOf = new Map(entries.map(entry => [entry.node, entry.key]))
  const keyFor = (item: EditorHit) => {
    const selected = elementAt(tree, item.box, item.imageIndex) ?? elementAt(tree, item.path, item.imageIndex)
    return selected && keyOf.get(selected)
  }
  const key = hit ? keyFor(hit) : undefined
  const related = new Set(['body'])
  if (key) related.add(key)
  // The hit box can be a button while its nested picture owns the listener.
  if (hit) hit.path.forEach((_,i) => {
    const node = elementAt(tree,hit.path.slice(0,i+1),hit.imageIndex)
    const entry = node && keyOf.get(node)
    if (entry) related.add(entry)
  })
  const scripts = gestureScripts(source)
  const all = scripts.flatMap(script => script.rules ?? [])
  const custom = new Set(scripts.filter(script => !script.rules).map(script => script.selector))
  const animations = [...new Set(tree.rules.flatMap(rule =>
    rule.context.flatMap(name => /^@keyframes\s+([^\s{]+)/i.exec(name)?.[1] ?? [])))]
  return { source, hit, tree, entries, available, keyFor, key, related, animations, all, custom }
}
export type GestureView = ReturnType<typeof gestureView>

export function gestureCaption(g: GlxGesture) {
  const t = g.trigger
  const trigger = t.kind === 'swipe' ? directions[t.direction ?? 'left'] + '滑动'
    : t.kind === 'drop' && !t.target ? '拖错目标' : triggerLabels[t.kind]
  const actions = g.branches.flatMap(b => b.actions)
  return trigger + ' → ' + (g.branches.length > 1 ? g.branches.length + ' 个分支'
    : actions.length > 1 ? actions.length + ' 个动作' : actionLabels[actions[0]?.kind] || '选择动作')
}

function mapTargets(rule: GlxGesture, map: (selector: string) => string) {
  rule.selector = map(rule.selector)
  if (rule.trigger.target) rule.trigger.target = map(rule.trigger.target)
  for (const branch of rule.branches) {
    for (const condition of branch.when || []) {
      if (condition.source !== 'event' && condition.source !== 'cell') condition.target = map(condition.target)
    }
    for (const action of branch.actions) {
      if (action.kind === 'animate' && action.element) action.element = map(action.element)
      if (nodeActions.has(action.kind) && action.target) action.target = map(action.target)
    }
  }
}

export function writeGestureDraft(view: GestureView, draft: GlxGesture, previous?: GlxGesture) {
  const rule = structuredClone(draft)
  const missing = new Map<string, number>()
  mapTargets(rule, key => {
    const entry = view.available.get(key)
    if (!entry) throw new Error('请选定原件内的目标对象。')
    if (key.startsWith('@')) missing.set(key, entry.start)
    return key
  })
  let source = view.source
  const assigned = new Map<string, string>()
  const ids = new Map<number, string>()
  for (const [key, start] of [...missing].sort((a, b) => b[1] - a[1])) {
    const next = glxGestureSelector(source, start)
    source = next.source
    assigned.set(key, next.selector)
    ids.set(start, next.selector.slice(1))
  }
  mapTargets(rule, selector => assigned.get(selector) ?? selector)
  const changed = writeGlxGesture(source, rule, previous)
  const path = (steps: EditorHit['path']) => steps.map((step, i) => {
    const at = elementAt(view.tree, steps.slice(0, i + 1), view.hit?.imageIndex)?.address?.from
    const id = at !== undefined && ids.get(at)
    return id ? { ...step, id } : step
  })
  const hit = view.hit && ids.size ? { ...view.hit, path: path(view.hit.path), box: path(view.hit.box) } : undefined
  return { source: changed, hit, rule }
}
