import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { glxGestureId, glxGestureSelector, writeGlxGesture,
  type GlxAction, type GlxGesture, type GlxTrigger } from '../../shared/html/v2/glxGesture'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'
import { eventSites } from '../../core/v2/glxEventSource'
import { assertGlxGestureAnimations, glxGestureAnimations } from '../../shared/html/v2/glxGestureMotion'
import { gestureMotionCss } from './glxBehaviorMotion'
import { elementAt, type EditorHit } from './glxSourceEditing'

export const triggerLabels: Record<GlxTrigger['kind'], string> = {
  click: '单击', dblclick: '双击', swipe: '滑动', drop: '拖入目标', drag: '连续拖动', enter: '进入页面',
  time: '媒体到达时间', ended: '媒体结束', animationend: '动画结束', event: '程序事件', state: '进入状态',
}
export const actionLabels: Record<GlxAction['kind'], string> = {
  page: '前往页面', camera: '切换镜头', back: '返回来处', show: '显示', hide: '隐藏', toggle: '切换显隐',
  animate: '播放动画', play: '播放媒体', pause: '暂停媒体', togglePlayback: '切换播放与暂停', outlet: '触发出口', event: '发送事件',
  pptStep: 'PPT 放映步骤', state: '切换状态',
  setVariable:'设置共享变量', addVariable:'增减共享变量', clearVariable:'清除共享变量',
}
export const directions = { left: '向左', right: '向右', up: '向上', down: '向下' }
export const nodeActions = new Set(['show', 'hide', 'toggle', 'play', 'pause', 'togglePlayback'])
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
  const events = eventSites(source,elements,scripts).flatMap(site => {
    const node = elements[site.slot]
    const key = node && keyOf.get(node)
    const pulse = site.inline && node?.attributes.onclick?.includes('this.dataset.jump') && node.attributes.onclick.includes('motion.finished.then(')
    return key && site.event && !site.singleClick && !pulse ? [{ key, node, site }] : []
  })
  const responses = (selector?: string) => {
    const item = available.get(selector || '')
    return events.filter(({key,node}) => key === selector || !!item && !!node.address &&
      node.address.from < item.start && item.start < node.address.to)
  }
  const all = scripts.flatMap(script => script.rules ?? [])
  const custom = new Set(scripts.filter(script => !script.rules).map(script => script.selector))
  const choices = new Map<string,string[]>()
  const animations = (selector?:string) => {
    const entry = selector && available.get(selector)
    if (!entry) return []
    if (!choices.has(entry.key))
      choices.set(entry.key,glxGestureAnimations(source,entry.key.startsWith('@') ? entry.start : entry.key))
    return choices.get(entry.key)!
  }
  return { source, hit, tree, entries, available, keyFor, key, related, animations, all, custom, responses }
}
export type GestureView = ReturnType<typeof gestureView>

/** References are read from the same decoded rules as the editor. A script
 * the author has taken over remains available through the source action. */
export function gestureReferences(rule: GlxGesture) {
  const targets = new Set<string>()
  if (rule.trigger.target) targets.add(rule.trigger.target)
  for (const {when,actions} of rule.branches) {
    for (const condition of when ?? [])
      if (!['event','cell','variable'].includes(condition.source)) targets.add(condition.target)
    for (const action of actions) {
      if (action.element) targets.add(action.element)
      if (action.target && nodeActions.has(action.kind)) targets.add(action.target)
    }
  }
  return targets
}

export function gestureWarnings(view: GestureView, rule: GlxGesture, before?: GlxGesture) {
  const notes = new Set<string>()
  const missing = [rule.selector, ...gestureReferences(rule)].filter(k => k && !view.available.has(k))
  if (missing.length) notes.add('找不到引用对象 ' + missing.join('、') + '。请重新选择。')
  const eventKey = ({kind,name,target,seconds,direction}:GlxTrigger) =>
    JSON.stringify([kind,name,target,seconds,direction])
  const other = view.all.find(g => g !== before && g.selector === rule.selector && eventKey(g.trigger) === eventKey(rule.trigger))
  if (other) notes.add('同一对象已有相同触发。可以在原互动中增加动作或分支。')
  for (const [i,branch] of rule.branches.entries()) {
    let navigation = false
    const writes = new Set<string>()
    for (const a of branch.actions) {
      if (a.nextClick) navigation = false
      if (a.nextClick || !a.parallel) writes.clear()
      if (!a.disabled && a.target && a.kind.endsWith('Variable')) {
        if (writes.has(a.target)) notes.add('同时修改变量「' + a.target + '」，请确认是否应按顺序接续。')
        if (navigation) notes.add('切页后变量可能不会写入。建议先修改变量再前往目标页。')
        writes.add(a.target)
      }
      if (a.disabled || !['page','camera','state','back','outlet'].includes(a.kind)) continue
      if (navigation) notes.add('第 ' + (i+1) + ' 个分支同一步有多个去向。切页后后续动作可能无法执行。')
      navigation = true
    }
  }
  return [...notes]
}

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
      if (!['event','cell','variable'].includes(condition.source)) condition.target = map(condition.target)
    }
    for (const action of branch.actions) {
      if (action.kind === 'animate' && action.element) action.element = map(action.element)
      if (nodeActions.has(action.kind) && action.target) action.target = map(action.target)
    }
  }
}

export type AnimationDraft = GlxAction & { preset?: '强调'|'显现' }
export function writeGestureDraft(view: GestureView, draft: GlxGesture, previous?: GlxGesture, css:string[] = []) {
  if ((!previous || previous.selector !== draft.selector || previous.trigger.kind !== draft.trigger.kind) &&
    view.responses(draft.selector).some(e => e.site.event === draft.trigger.kind && !e.site.classTarget) &&
    draft.branches.some(b => b.actions.some(a => ['page','camera','state','back','outlet'].includes(a.kind))))
    throw new Error('这个触发已有程序去向，请直接修改原动作。')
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
  // Give each new target its own ordinary CSS effect so changing its track
  // later cannot silently retime the other members of the group.
  const styles = css.slice()
  let index=1
  for (const branch of rule.branches) for (const action of branch.actions as AnimationDraft[]) {
    if (action.kind==='animate' && action.reveal && !action.element) {
      if (['click','dblclick','swipe','drag','drop'].includes(rule.trigger.kind))
        throw new Error('请为显现选择其他动画对象。隐藏触发对象后将无法操作。')
      action.element=rule.selector
    }
    if (action.kind!=='animate' || !action.preset) continue
    while (source.includes('enterAction'+index) || css.some(rule=>rule.includes('enterAction'+index))) index++
    action.target='enterAction'+index++
    styles.push(gestureMotionCss(action.target,action.preset==='显现' ? '淡入' : '强调'))
    delete action.preset
  }
  if (styles.length) {
    const tree=inspectHtmlSource(source), all=flattenHtmlSourceNodes(tree.roots)
    const at=all.find(n=>n.name==='head')?.contentSpan?.to ?? all.find(n=>n.name==='body')?.address?.from ??
      all.find(n=>n.name==='html')?.contentSpan?.to ?? source.length
    source=source.slice(0,at)+'<style>\n'+styles.join('\n')+'\n</style>'+source.slice(at)
  }
  const changed = writeGlxGesture(source, rule, previous)
  assertGlxGestureAnimations(changed,rule,previous)
  const path = (steps: EditorHit['path']) => steps.map((step, i) => {
    const at = elementAt(view.tree, steps.slice(0, i + 1), view.hit?.imageIndex)?.address?.from
    const id = at !== undefined && ids.get(at)
    return id ? { ...step, id } : step
  })
  const hit = view.hit && ids.size ? { ...view.hit, path: path(view.hit.path), box: path(view.hit.box) } : undefined
  return { source: changed, hit, rule }
}
