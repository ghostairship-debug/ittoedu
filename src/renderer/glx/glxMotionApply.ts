import type { HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { glxBehaviorAt } from './glxBehavior'
import { gestureView, writeGestureDraft, type GestureView } from './glxGestureDraft'
import type { EditorHit } from './glxSourceEditing'
import type { MotionChange, MotionFiles, MotionWrite } from '../../shared/html/v2/glxMotionTypes'

export type MotionWorkspace = MotionFiles & {
  revision: number
  onWrite(changes: MotionChange[], revision: number): Promise<void>
}

export function commitMotion(next: MotionWrite, source: string, onSource: (source: string) => void | Promise<void>,
  workspace?: MotionWorkspace) {
  if (typeof next === 'string') return next === source ? undefined : onSource(next)
  if (!workspace) throw new Error('请从当前工程的动画时间轴修改外部样式。')
  const changes = next.filter(({ before, after }) => before !== after)
  if (changes.some(({ path, before }) => workspace.files[path] !== before)) throw new Error('样式已变化，请重新选择此动画。')
  if (changes.length) return workspace.onWrite(changes, workspace.revision)
}

export type MotionStart = 'click' | 'enter'
export type MotionCopy = { start: MotionStart; copy(name: string): string }

export function motionTargets(view: GestureView) {
  const paths = new Map<HtmlSourceNode, EditorHit['path']>()
  function collect(nodes: HtmlSourceNode[], parent: EditorHit['path']) {
    nodes.filter(n => n.kind !== 'text').forEach((node, index) => {
      const path = [...parent, { name: node.name, index, id: node.attributes.id ?? '', className: node.attributes.class ?? '' }]
      paths.set(node, path)
      if (node.name !== 'template' && node.name !== 'noscript') collect(node.children, path)
    })
  }
  collect(view.tree.roots, [])
  const images = [...paths.keys()].filter(n => n.name === 'img' && n.address).sort((a, b) => a.address!.from - b.address!.from)
  return view.entries.flatMap(({ key, label, node }) => {
    const path = paths.get(node)
    if (!path || !node.address || ['body', 'defs', 'br', 'picture', 'param', 'col', 'colgroup'].includes(node.name)) return []
    const imageIndex = node.name === 'img' ? images.indexOf(node) : undefined
    return [{ key, label, hit: { ...view.hit!, path, box: path, imageIndex, motion: undefined, text: label } }]
  })
}

function applyTrigger(view: GestureView, key: string, effect: MotionCopy) {
  const existing = view.all.filter(g => g.trigger.kind === effect.start && (g.selector === key ||
    effect.start === 'enter' && g.branches.some(b => b.actions.some(a => a.kind === 'animate' && a.element === key))))
  const prior = existing[0]
  const first = prior?.branches[0]
  const owner = first?.actions.filter(a => a.kind === 'animate' && (a.element ?? prior.selector) === key)
  if (prior && (existing.length > 1 || prior.enabled === false || prior.branches.length !== 1 || first.when?.length ||
    owner.length > 1 || owner[0]?.disabled)) throw new Error('该对象有多项或条件动作，请在手势与条件中指定要调整的效果。')
  if (owner?.length && view.all.some(g => g.selector === key && g.trigger.kind === 'animationend' && g.trigger.name === owner[0].target))
    throw new Error('此动画的结束事件另有接续动作，请在手势与条件中调整。')
  let index = 1
  while (view.source.includes('enterAction' + index)) index++
  const target = 'enterAction' + index
  const style = effect.copy(target).replace(/^<style>\s*|\s*<\/style>$/g, '')
  if (prior) {
    const actions = first.actions.map(a => a === owner[0] ? { ...a, target } : a)
    if (!owner.length) actions.unshift({ kind: 'animate', target })
    return writeGestureDraft(view, { ...prior, branches: [{ ...first, actions }] }, prior, [style])
  }
  return writeGestureDraft(view, { selector: key, trigger: { kind: effect.start },
    branches: [{ actions: [{ kind: 'animate', target }] }] }, undefined, [style])
}

// Build one source revision, even for a batch. Resolve against the current
// text after each local edit, because adding a CSS rule shifts HTML offsets.
export function applyMotion(source: string, hit: EditorHit, effect: MotionCopy, keys?: string[]) {
  let view = gestureView(source, hit), selected = hit
  const targets = keys ? motionTargets(view).filter(row => keys.includes(row.key)).sort((a, b) => b.hit.path.length - a.hit.path.length)
    : [{ hit, label: '当前对象' }]
  if (!targets.length || keys && targets.length !== keys.length) throw new Error('请重新选择动画对象。')
  const owners = new Set<string>()
  for (const row of targets) {
    try {
      const key = view.keyFor(row.hit)
      if (effect.start === 'click' && !view.all.some(g => g.selector === key && g.trigger.kind === 'click')) {
        const target = glxBehaviorAt(source, row.hit)
        if (!target?.brush) throw new Error(target?.issue || '此对象的单击动作无法直接修改。')
        const owner = JSON.stringify(target.path)
        if (owners.has(owner)) throw new Error('与其他选中内容共用单击动作，请只选一个。')
        owners.add(owner)
        source = target.brush(effect.copy)
      } else {
        if (!key) throw new Error('无法唯一定位此对象。')
        const next = applyTrigger(view, key, effect)
        source = next.source
        selected = next.hit ?? selected
      }
      if (row !== targets.at(-1)) view = gestureView(source, selected)
    } catch (e) {
      throw new Error(row.label + ' · ' + (e as Error).message)
    }
  }
  return { source, hit: selected === hit ? undefined : selected }
}
