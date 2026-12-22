import { selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { glxGestureId, readGlxGestures, type GlxGesture } from './glxGesture'
import { cssCascade, type Element, type Cascade } from './glxMotionCss'

type Target = string | number
const namesOn = (row?: Cascade['animation']) => row?.name?.parts.map(entry => entry.value) ?? []
const actions = (rule: GlxGesture) => rule.branches.flatMap(b => b.actions)
  .filter(a => a.kind === 'animate').map(a => ({ selector: a.element || rule.selector, name: a.target }))

// Resolve the actual element and the winning animation declarations in the same
// source as the timeline. A detached @keyframes alone cannot be played.
function sourceMotion(source: string) {
  const doc = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
  const all = selectAll<DOM['node'], Element>('*', doc)
  const byTarget = new Map<Target, Element | undefined>()
  function add(key: Target, el: Element) { byTarget.set(key, byTarget.has(key) ? undefined : el) }
  for (const el of all) {
    if (el.startIndex !== null) add(el.startIndex, el)
    if (el.name === 'body') add('body', el)
    if (el.attribs.id) add(glxGestureId(el.attribs.id), el)
  }
  const { motion, definitions } = cssCascade(source, doc, all)
  const base = (el: Element) => motion.get(el)?.animation
  function playable(el: Element, name: string) {
    if (!name || name === 'none' || !definitions.has(name)) return false
    let row = base(el)
    // An on-demand action adds this class at playback. Check on a detached
    // source tree so scoped selectors and higher-priority declarations still win.
    if (!namesOn(row).includes(name)) {
      const classes = el.attribs.class
      try {
        el.attribs.class = [classes, name].filter(Boolean).join(' ')
        row = cssCascade(source, doc, all).motion.get(el)?.animation
      } finally {
        if (classes === undefined) delete el.attribs.class
        else el.attribs.class = classes
      }
    }
    const names = namesOn(row)
    if (!names.includes(name)) return false
    return names.every((value, i) => {
      if (value !== name) return true
      const get = (field: 'duration' | 'iterations', fallback: number) => {
        const decl = row?.[field]
        return decl ? Number(decl.parts[i % decl.parts.length]?.value) : fallback
      }
      const iterations = get('iterations', 1)
      return get('duration', 0) > 0 && iterations > 0 && Number.isFinite(iterations)
    })
  }
  return { byTarget, base, playable }
}

export function glxGestureAnimations(source: string, selector: Target): string[] {
  if (!source.includes('@keyframes')) return []
  const { byTarget, base, playable } = sourceMotion(source)
  const el = byTarget.get(selector)
  if (!el) return []
  const names = new Set(namesOn(base(el)))
  const onclick = el.attribs.onclick
  if (onclick?.includes('this.classList.add(effect)')) names.add(/const effect = '(pulseAction\d+)'/.exec(onclick)?.[1])
  for (const { selector, name } of readGlxGestures(source).flatMap(actions)) {
    if (byTarget.get(selector) === el) names.add(name)
  }
  return [...names].filter((n): n is string => typeof n === 'string' && playable(el, n))
}

export function assertGlxGestureAnimations(source: string, gesture: GlxGesture | GlxGesture[], previous?: GlxGesture) {
  const before = previous ? actions(previous) : []
  const pending = [gesture].flat().flatMap(actions).filter(({ selector, name }) =>
    !before.some(old => old.selector === selector && old.name === name))
  if (!pending.length) return
  const { byTarget, playable } = sourceMotion(source)
  for (const { selector, name } of pending) {
    const target = byTarget.get(selector)
    if (!target) throw new Error('动画对象不存在或有重名，请重新选择。')
    if (!name || !playable(target, name))
      throw new Error(`${selector} 没有可播放并结束的动画“${name || ''}”。请选择该对象已有的有限时长动画，或新增效果。`)
  }
}

