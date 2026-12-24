import { selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlStartTag, scanHtmlSource } from '../htmlSourceScanner'
import { glxGestureId, readGlxGestures, writeGlxGesture, type GlxAction, type GlxGesture } from './glxGesture'
import { cssCascade, cssName, defaults, fieldKeys, type Cascade, type Element, type Family, type Key } from './glxMotionCss'
import { duplicateDefinition, frameChanges, type Definition } from './glxMotionKeyframes'
import { revise, validateTiming, type GlxMotionTrack, type MotionHit, type MotionTiming, type Replacement } from './glxMotionTypes'
import type { MotionFiles, MotionSheet, ProjectMotionTrack } from './glxMotionTypes'
import { writeMotion } from './glxMotionSheets'
import { apiMotions } from './glxMotionWaapi'
import { motionCurve } from './glxMotionCurve'

export type { FrameEdit, MotionFrame, GlxMotionTrack, MotionTiming } from './glxMotionTypes'

function pathOf(el: Element) {
  const path: MotionHit['path'] = []
  for (let n: Element | undefined = el; n;) {
    const parent: Element['parent'] = n.parent
    // Element.children and the preview bridge exclude document directives.
    // In htmlparser2 even <!doctype html> has a name, but no attributes.
    const index = parent && 'children' in parent ? parent.children.filter(child => 'attribs' in child).indexOf(n) : 0
    path.unshift({ name: n.name, id: n.attribs.id || '', className: n.attribs.class || '', index })
    n = parent && 'attribs' in parent ? parent : undefined
  }
  return path
}

function attribute(source: string, el: Element, key: string, value: string): Replacement {
  const start = el.startIndex !== null && parseHtmlStartTag(source, el.startIndex)
  if (!start) throw new Error('无法定位对象标签。')
  const existing = start.attributes.find(attr => attr.name === key)
  if (existing?.valueSpan) return { from: existing.valueSpan.start, to: existing.valueSpan.end,
    value: escapeHtmlAttribute(value, existing.quote) }
  const at = start.end - (start.selfClosing ? 2 : 1)
  return { from: existing?.span.start ?? at, to: existing?.span.end ?? at,
    value: (existing ? '' : ' ') + key + '="' + escapeHtmlAttribute(value, '"') + '"' }
}

function literal(key: Key, value: string | number, original?: string) {
  if (key === 'duration' || key === 'delay') return /ms$/i.test(original ?? '') ? +(Number(value) * 1000).toFixed(6) + 'ms' : value + 's'
  return value === Infinity ? 'infinite' : String(value)
}

type TrackSource = {
  family: Family
  row: Cascade[Family]
  el: Element
  name: string
  index: number
  count: number
  trigger?: { group: string; groupKey?: string; gesture?: GlxGesture; action?: GlxAction }
  definition?: Definition
  timing: MotionTiming
}

// Resolve the write target once for both the source caption and the editor.
function timingOrigin({ row, index, count, el }: TrackSource, key: Key) {
  const declaration = row[key] ?? row.name!
  const token = row[key]?.parts[index % declaration.parts.length].token
  const variable = token?.variable
  const owner = variable && !variable.shared && (!variable.inline || variable.inline === el) &&
    declaration.parts.length >= count ? variable : declaration
  return { declaration, token, owner }
}

function timingChanges(source: string, track: TrackSource, patch: MotionTiming & { name?: string }, isolate: boolean) {
  const { el, family, row, index, count } = track
  const edits: Replacement[] = [], inline: Replacement[] = []
  const append = new Map<string, { end: number; declarations: string[]; sheet?: MotionSheet }>()
  const keys = (Object.keys(patch) as Key[]).sort((a, b) => Number(a === 'delay') - Number(b === 'delay'))
  if (keys.includes('delay') && !row.duration?.parts[index % row.duration.parts.length]?.token && !keys.includes('duration')
    && row.delay?.order === row.duration?.order && row.delay && !row.delay.parts[index % row.delay.parts.length]?.token)
    keys.unshift('duration')
  for (const key of keys) {
    const { declaration, token, owner } = timingOrigin(track, key)
    const value = literal(key, patch[key] ?? 0, token?.variable?.literal ?? token?.literal)
    const local = isolate || !!declaration.inline
    const changes = local ? inline : edits
    if (!isolate && token && declaration.parts.length >= count) {
      const { from, to } = 'parts' in owner ? token : owner
      const target = owner.inline ? inline : edits
      target.push({ from, to, value, sheet: owner.sheet })
      continue
    }
    // A missing shorthand token has its own insertion point. Multiple name
    // slots may instead cycle a shorter longhand list; expand only that field.
    const name = row.name!.parts[index].token
    if (!isolate && !token && name && row[key]?.order === row.name!.order && count === 1 &&
      !(key === 'delay' && row.duration?.order !== declaration.order)) {
      const at = Math.max(name.to, ...Object.values(row).filter(d => d.order === declaration.order)
        .map(d => d.parts[index]?.token?.to ?? 0))
      const last = changes.find(e => e.sheet === declaration.sheet && e.from === at && e.from === e.to)
      if (last) last.value += ' ' + value
      else changes.push({ from: at, to: at, value: ' ' + value, sheet: declaration.sheet })
      continue
    }
    const list = Array.from({ length: count }, (_, i) => {
      if (i === index) return value
      const old = row[key]?.parts[i % declaration.parts.length]
      if (old?.token) return old.token.literal
      if (old?.value !== undefined) return literal(key, old.value)
      if (!row[key] && key !== 'name') return literal(key, defaults[key])
      throw new Error('同一列表中的其他轨道由表达式控制，请在源码中编辑。')
    })
    const end = local ? -1 : declaration.end
    const sheet = local ? undefined : declaration.sheet
    const ref = JSON.stringify([sheet?.path, end])
    const additions = append.get(ref) ?? { end, sheet, declarations: [] as string[] }
    additions.declarations.push(cssName(family, key) + ': ' + list.join(', ') + (declaration.important ? ' !important' : '') + ';')
    append.set(ref, additions)
  }
  const style = el.attribs.style ?? ''
  for (const { end, declarations, sheet } of append.values()) {
    const at = end === -1 ? style.length : end
    const text = end === -1 ? style : (sheet?.source ?? source).slice(0, end)
    const separator = !text || /[;{]\s*$/.test(text) ? ' ' : '; '
    const changes = end === -1 ? inline : edits
    changes.push({ from: at, to: at, value: separator + declarations.join(' '), sheet })
  }
  if (inline.length) edits.push(attribute(source, el, 'style', revise(style, inline)))
  return edits
}

function copyStyle(source: string, track: TrackSource, to: string, timing: MotionTiming, frames: Replacement[] = [],
  path = track.row.curve?.parts[0].token?.literal) {
  if (!/^[-_a-z][-\w]*$/i.test(to) || !track.definition) throw new Error('此处缺少可复制的关键帧。')
  const { duration, easing, delay, iterations, direction, fill } = timing
  if ([duration, easing, delay, iterations, direction, fill].some(v => v === undefined))
    throw new Error('动效含有程序参数，请在源码中复制。')
  const rule = '.' + to + ' { animation: ' + [to, duration + 's', easing, delay + 's',
    literal('iterations', iterations!), direction, fill].join(' ') + ';' + (path ? ' offset-path: ' + path + ';' : '') + ' }'
  return rule + '\n' + duplicateDefinition(track.definition.sheet?.source ?? source, track.definition, to, frames)
}

// Named effects generated by the simple editor use the same class and
// animation name in onclick. Isolate both references together, never the
// business action or an unrelated click listener.
function isolateEffect(source: string, t: TrackSource, frames: Replacement[], patch?: MotionTiming, path?: string) {
  const def = t.definition!
  let i = 1
  const base = t.trigger && !t.trigger.gesture ? 'pulseAction' : t.name + 'Copy'
  while (source.includes(base + i) || def.sheet?.source.includes(base + i)) i++
  const name = base + i
  const insert = (css: string) => {
    if (!def.sheet) return { from: def.to, to: def.to, value: '\n' + css }
    const boundary = scanHtmlSource(source).tokens.find(token =>
      token.kind === 'end-tag' && ['head', 'body', 'html'].includes(token.name!) ||
      token.kind === 'start-tag' && token.name === 'body')
    const at = boundary?.span.start ?? source.length
    return { from: at, to: at, value: '\n<style>' + css + '</style>' }
  }
  if (!t.trigger) {
    const css = duplicateDefinition(def.sheet?.source ?? source, def, name, frames)
    return revise(source, [...timingChanges(source, t, { name }, true), insert(css)])
  }
  const css = copyStyle(source, t, name, { ...t.timing, ...patch }, frames, path)
  const style = insert(css)
  const { gesture, action } = t.trigger
  if (gesture) {
    const branches = gesture.branches.map(branch => ({ ...branch,
      actions: branch.actions.map(a => a === action ? { ...a, target: name } : a) }))
    return writeGlxGesture(revise(source, [style]), { ...gesture, branches }, gesture)
  }
  const code = t.el.attribs.onclick.replace("const effect = '" + t.name + "'", "const effect = '" + name + "'")
  return revise(source, [style, attribute(source, t.el, 'onclick', code)])
}

function label(el: Element) {
  const a = el.attribs
  const title = el.children.find(child => 'attribs' in child && child.name === 'title')
  return a['aria-label'] || a['data-series-name'] || a['data-series'] || a.alt ||
    (title && 'children' in title && title.children.find(child => child.type === 'text')?.data) ||
    el.children.find(child => child.type === 'text')?.data?.trim().slice(0, 20)
    || (a.id ? '#' + a.id : el.name)
}

export function glxMotionTracks(source: string, hit?: MotionHit, includeOthers?: boolean): GlxMotionTrack[]
export function glxMotionTracks(source: string, hit: MotionHit | undefined, includeOthers: boolean, files: MotionFiles | undefined): ProjectMotionTrack[]
export function glxMotionTracks(source: string, hit?: MotionHit, includeOthers = false, files?: MotionFiles): ProjectMotionTrack[] {
  if (!/\b(?:animation|transition|animate)\b/i.test(source) && !(files && /<link\b|@import/i.test(source))) return []
  const doc = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
  const all = selectAll<DOM['node'], Element>('*', doc)
  const images = all.filter(el => el.name === 'img')
  const paths = new Map<Element, MotionHit['path']>()
  function address(el: Element) {
    if (!paths.has(el)) paths.set(el, pathOf(el))
    const path = paths.get(el)!
    const imageIndex = el.name === 'img' ? images.indexOf(el) : undefined
    const selected = hit && (hit.imageIndex !== undefined ? imageIndex === hit.imageIndex
      : path.length === hit.path.length && path.every((step, i) =>
        step.name === hit.path[i].name && step.index === hit.path[i].index && step.id === hit.path[i].id))
    if (!selected && hit && !includeOthers) return
    return { path, imageIndex, selected, label: label(el), selector: el.attribs.id ? '#' + el.attribs.id : el.name }
  }

  // Only the selected, structurally identified path is observed in the held
  // frame. Replay its current class names for selector matching, not the click.
  if (hit?.motion) {
    let parent: DOM['document'] | Element = doc
    for (const step of hit.path) {
      const el: DOM['childNode'] = parent.children.filter(n => 'attribs' in n)[step.index]
      if (!el || !('attribs' in el) || el.name !== step.name || (el.attribs.id ?? '') !== step.id) break
      if (step.className) el.attribs.class = step.className
      else delete el.attribs.class
      parent = el
    }
  }
  const { motion, definitions, activated } = cssCascade(source, doc, all, hit?.motion?.media, files)
  const sources: TrackSource[] = []
  function collect(el: Element, family: Family, row: Cascade[Family], trigger?: TrackSource['trigger'], only?: string) {
    if (!row.name && family === 'transition' && row.duration)
      row.name = { ...row.duration, parts: [{ value: 'all' }] }
    const names = row.name?.parts ?? []
    names.forEach(({ value: name }, index) => {
      if (typeof name !== 'string' || name === 'none' || only && only !== name) return
      const timing: MotionTiming = {}
      for (const key of fieldKeys(family)) {
        const decl = row[key]
        const value = decl ? decl.parts[index % decl.parts.length].value : defaults[key]
        if (value !== undefined) Object.assign(timing, { [key]: value })
      }
      sources.push({ family, row, index, count: names.length, name, el, timing, trigger,
        definition: family === 'animation' ? definitions.get(name) : undefined })
    })
  }
  for (const el of all) {
    const families = motion.get(el)
    if (families) {
      collect(el, 'animation', families.animation)
      collect(el, 'transition', families.transition)
    }
    const name = /const effect = '(pulseAction\d+)'/.exec(el.attribs.onclick ?? '')?.[1]
    if (name && el.attribs.onclick.includes('this.classList.add(effect)'))
      collect(el, 'animation', activated(el, name), { group: '单击 · ' + label(el) }, name)
  }
  const triggers = { click: '单击', dblclick: '双击', enter: '进入页面', state: '进入状态', swipe: '滑动', drag: '连续拖动',
    drop: '拖入', time: '媒体时间', ended: '媒体结束', animationend: '动画结束', event: '程序事件' }
  const selectedBy = (key: string) => all.find(e => key === 'body' ? e.name === 'body' :
    e.attribs.id && glxGestureId(e.attribs.id) === key)
  for (const gesture of source.includes('animate(') ? readGlxGestures(source) : []) {
    const el = selectedBy(gesture.selector)
    if (!el || gesture.enabled === false) continue
    const t = gesture.trigger
    const event = t.kind === 'enter' ? '进入页面' : [triggers[t.kind], t.name ?? t.direction ?? t.target ??
      (t.seconds === undefined ? undefined : t.seconds + ' 秒'), label(el)]
      .filter(v => v !== undefined).join(' · ')
    gesture.branches.forEach((branch, branchIndex) => {
      let sequence = 0, click = 1
      for (const action of branch.actions) {
        if (action.nextClick && sequence) { click++; sequence = 0 }
        if (!action.parallel || !sequence) sequence++
        if (action.kind !== 'animate' || !action.target || action.disabled) continue
        const group = event + (click > 1 ? ' · 第 ' + click + ' 次单击' : '') +
          (gesture.branches.length > 1 ? ' · 分支 ' + (branchIndex + 1) : '') +
          (sequence > 1 ? ' · 第 ' + sequence + ' 组（接续）' : '') + (action.delay ? ' · 延后 ' + action.delay + ' 秒' : '')
        const groupKey = group === '进入页面' ? 'enter' :
          JSON.stringify([gesture.selector, t, branchIndex, click, sequence, action.delay ?? 0])
        const subject = action.element ? selectedBy(action.element) : el
        if (subject) collect(subject, 'animation', activated(subject, action.target), { group, groupKey, gesture, action }, action.target)
      }
    })
  }
  const users = new Map<number, Set<Element>>(), references = new Map<Definition, number>()
  for (const { definition, el, row } of sources) {
    if (definition) references.set(definition, (references.get(definition) ?? 0) + 1)
    for (const d of Object.values(row)) if (!d.inline) {
      if (!users.has(d.order)) users.set(d.order, new Set())
      users.get(d.order)!.add(el)
    }
  }
  const results: ProjectMotionTrack[] = []
  for (const track of sources) {
    const { family, el, name, definition, timing, row, index, trigger } = track
    const item = address(el)
    if (!item) continue
    if (item.selected && !trigger && hit?.motion) {
      const computed = family === 'animation' ? hit.motion.animationName : hit.motion.transitionProperty
      const observed = computed?.split(',')[index]?.trim()
      // The held selection still describes the pre-edit keyframe name.
      // Only a local copy created on this very object can supersede it.
      const isolated = observed && row.name?.inline === el && name.startsWith(observed) &&
        /^(?:Copy\d+)+$/.test(name.slice(observed.length))
      if (observed !== name && !isolated) continue
    }
    const shared = Math.max(definition && references.get(definition) || 1, definition?.sheet?.references ?? 1,
      ...Object.values(row).map(d => Math.max(!d.inline && users.get(d.order)?.size || 1, d.sheet?.references ?? 1)))
    const group = trigger?.group ?? (family === 'animation' ? '进入页面' : '样式变化 · ' + item.label)
    const owner = item.path.map(step => step.index).join('.')
    const groupKey = trigger?.groupKey ?? (trigger ? 'click:' + owner : family === 'animation' ? 'enter' : 'transition:' + owner)
    const rule = trigger?.gesture
    const automatic = !row.play || row.play.parts[index % row.play.parts.length].value === 'running'
    const brushStart = !trigger ? automatic && family === 'animation' ? 'enter' : undefined
      : !rule ? 'click' : rule.branches.length === 1 && !rule.branches[0].when?.length &&
        (rule.trigger.kind === 'click' || rule.trigger.kind === 'enter') ? rule.trigger.kind : undefined
    // Moving a cue retimes its whole group. Keep the active row selected.
    const identity = rule?.trigger.kind === 'time' ? 'time:' + rule.selector : groupKey
    const id = family + ':' + owner + ':' + index + ':' + identity + ':' + results.length
    const cue = rule && rule.trigger.kind === 'time' && rule.trigger.seconds !== undefined
      ? { seconds: rule.trigger.seconds, write(seconds: number) {
        if (!Number.isFinite(seconds) || seconds < 0) throw new Error('请输入有效的媒体秒点。')
        return writeGlxGesture(source, { ...rule, trigger: { ...rule.trigger, seconds } }, rule)
      } } : undefined
    const frameSource = definition?.sheet?.source ?? source
    const writeFrames = (changes: Replacement[], scope: 'one' | 'all') =>
      scope === 'one' && shared > 1 ? isolateEffect(source, track, changes)
        : writeMotion(source, files, changes.map(edit => ({ ...edit, sheet: definition?.sheet })))
    const curve = definition?.editable ? motionCurve(frameSource, definition, row.curve, writeFrames, (d, scope) => {
      const decl = row.curve!, token = decl.parts[0].token!
      const value = 'path("' + d + '")'
      const local = el.attribs.style ?? ''
      if (scope === 'one' && !decl.inline && Math.max(users.get(decl.order)?.size ?? 0, decl.sheet?.references ?? 1) > 1) {
        if (trigger) return isolateEffect(source, track, [], undefined, value)
        const css = local + (local && !local.trim().endsWith(';') ? '; ' : '') + 'offset-path: ' + value +
          (decl.important ? ' !important' : '') + ';'
        return revise(source, [attribute(source, el, 'style', css)])
      }
      const edit = { ...token, value, sheet: decl.sheet }
      return decl.inline ? revise(source, [attribute(source, el, 'style', revise(local, [edit]))]) : writeMotion(source, files, [edit])
    }) : undefined
    const stylesheet = timingOrigin(track, 'duration').owner.sheet?.path
    results.push({ ...item, id, name, kind: family, group, groupKey, cue, shared, selector: row.name!.selector, ...timing,
      stylesheet, frameStylesheet: definition?.sheet?.path,
      frames: definition?.stops.map(({ percent, values }) => ({ percent, values })) ?? [],
      editableFrames: !!definition?.editable, curve, brushStart,
      write(patch, scope = 'one') {
        validateTiming(patch, timing)
        const isolate = scope === 'one' && shared > 1
        if (isolate && trigger) return isolateEffect(source, track, [], patch)
        return writeMotion(source, files, timingChanges(source, track, patch, isolate))
      },
      editFrame(change, scope = 'one') {
        if (!definition) throw new Error('未找到可定位的关键帧定义。')
        return writeFrames(frameChanges(frameSource, definition, change), scope)
      },
      copy: definition && Object.keys(timing).length === 6
        ? to => '<style>\n' + copyStyle(source, track, to, timing) + '\n</style>' : undefined,
    })
  }
  return [...results, ...apiMotions(source, doc, all, address)]
}
