import { parse, type AnyNode } from 'acorn'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { readerCall } from '../../shared/html/glxBehaviorOutlets'
import { property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { mapCssEdit } from '../../shared/html/v2/cssThemeAndMotionEdit'
import { glxMotionTracks } from '../../shared/html/v2/glxMotion'
import { glxGestureId, readGlxGestures } from '../../shared/html/v2/glxGesture'
import { elementAt, type EditorHit } from './glxSourceEditing'
import { editSequence, motionRule, motionSequence, type Accent, type AccentEdit, type Sequence } from './glxBehaviorMotion'

export { glxBehaviorOutlets } from '../../shared/html/glxBehaviorOutlets'

function plainCall(code: string) {
  try {
    const body = parse(code, { ecmaVersion: 'latest' }).body
    if (body.length === 1 && body[0]?.type === 'ExpressionStatement') return readerCall(body[0].expression)
  } catch { /* Leave unfinished scripts intact. */ }
}

const jump = 'if (this.dataset.jump) window.reader.go(this.dataset.jump)'

// The click belongs to the source document. With an emphasis effect, prevent
// the delegated data-jump handler from following the link before completion.
function pulseHandler(name: string, action: string, legacy = false) {
  return `event.preventDefault()
const effect = '${name}'
${legacy ? 'if (this.classList.contains(effect)) return' : `if (this.classList.contains(effect)) {
  const previous = this.getAnimations().find(item => item.animationName === effect)
  if (previous && previous.playState !== 'finished') return
  this.classList.remove(effect)
  void this.offsetWidth
}`}
const next = () => {
  ${action}
}
${legacy ? "if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return next()" : 'let retain = false'}
this.classList.add(effect)
const motion = this.getAnimations().find(item => item.animationName === effect)
if (!motion) {
  this.classList.remove(effect)
  return next()
}
${legacy ? '' : `if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  if (motion.effect?.getTiming().iterations === Infinity) {
    this.classList.remove(effect)
    return next()
  }
  motion.finish()
}
`}const handler = this.onclick, destination = this.dataset.jump
let active = true
const cancel = () => { active = false; motion.cancel() }
window.addEventListener('pagehide', cancel)
window.addEventListener('glx.pagehide', cancel)
motion.finished.then(() => {
  if (active && this.isConnected && this.classList.contains(effect) &&
      this.onclick === handler && this.dataset.jump === destination) ${legacy ? 'next()' : `{
    retain = ['forwards', 'both'].includes(motion.effect?.getTiming().fill)
    if (retain && getComputedStyle(this).visibility === 'hidden') {
      this.hidden = true
      retain = false
    }
    next()
  }`}
}, () => {}).finally(() => {
  window.removeEventListener('pagehide', cancel)
  window.removeEventListener('glx.pagehide', cancel)
  ${legacy ? '' : 'if (!retain) '}this.classList.remove(effect)
})`
}

function pulseStyle(name: string, duration: string, steps: Sequence = [['强调']]) {
  return `<style>
.${name} { animation: ${name} ${duration} ease-in-out${steps.at(-1)?.includes('淡出') ? ' forwards' : ''}; }
${motionRule(name, steps)}
</style>`
}

function pulseAt(code: string) {
  const name = /const effect = '(pulseAction\d+)'/.exec(code)?.[1]
  const action = /const next = \(\) => \{\n  ([\s\S]+?)\n\}\n(?:if \(window\.matchMedia|let retain = false)/.exec(code)?.[1]
  if (name && action && (code === pulseHandler(name, action) || code === pulseHandler(name, action, true))) return { name, action }
}

function durationAt(source: string, name: string, hit: EditorHit) {
  // The shorthand literal only identifies our pristine template. A later
  // longhand or inline override must be read and edited by the same cascade
  // as the timeline. A shared track is isolated before writing.
  try {
    const tracks = glxMotionTracks(source, hit, true).filter(t => t.kind === 'animation' && t.name === name)
    const track = tracks.length === 1 ? tracks[0] : tracks.find(t => t.path.length === hit.path.length &&
      t.path.every((step, i) => step.index === hit.path[i].index && step.name === hit.path[i].name))
    if (track?.duration === undefined) return
    const span = mapCssEdit(source, { kind: 'css', selector: '.' + name, property: 'animation', part: 'duration' })
    const literal = span.status === 'mapped' ? span.value : track.duration + 's'
    return { seconds: track.duration, literal, shared: track.shared, write(value: number) {
      return track.write({ duration: value })
    } }
  } catch { /* The source editor remains available for unresolved CSS. */ }
}

function navigation(node: HtmlSourceNode) {
  const a = node.attributes
  return ['onclick', 'data-jump', 'data-jump-when', 'data-camera', 'data-state'].some(k => k in a) ||
    !!a.href && a.href !== '#'
}

// A program may already own this exact button even when the start tag has
// no onclick attribute. Recognize simple direct assignments and listeners
// without executing the program or inferring what its callbacks do.
function scriptOwnsClick(source: string, path: HtmlSourceNode[], all: HtmlSourceNode[]) {
  if (!/\.\s*(?:addEventListener|onclick)\b/.test(source)) return false
  const ast = syntax(scripts(source).inputs.filter(input => !input.attribute))
  const refs = new Set<AnyNode>()
  const selected = (value: AnyNode) => {
    if (value.type === 'Identifier') {
      const declaration = ast.bindingAt(value, value.name)
      return declaration ? refs.has(declaration) : path.some(n => n.attributes.id === value.name)
    }
    if (value.type !== 'CallExpression' || value.callee.type !== 'MemberExpression') return false
    const fn = value.callee
    if (fn.object.type !== 'Identifier' || fn.object.name !== 'document') return false
    const method = property(fn.property, fn.computed), key = string(value.arguments[0])
    if (!key) return false
    if (method === 'getElementById') return path.some(n => n.attributes.id === key)
    if (method !== 'querySelector') return false
    const first = all.find(n => n.kind === 'element' && (n.name === key || n.attributes.id && '#' + n.attributes.id === key ||
      n.attributes.class?.split(/\s+/).some(c => '.' + c === key)))
    return !!first && path.includes(first)
  }
  for (const n of ast.nodes) {
    if (n.type === 'VariableDeclarator' && n.init && selected(n.init)) refs.add(n.id)
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' &&
      property(n.left.property, n.left.computed) === 'onclick' && selected(n.left.object)) return true
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' &&
      property(n.callee.property, n.callee.computed) === 'addEventListener' &&
      string(n.arguments[0]) === 'click' && selected(n.callee.object)) return true
  }
  return false
}

type BehaviorTarget = {
  label: string
  issue?: string
  outlet?: string
  path?: EditorHit['path']
  fixed?: { pageId: string; write(id: string): string }
  add?: (accent?: Accent) => string
  brush?(copy: (name: string) => string): string
  emphasis?: {
    name: string
    duration?: ReturnType<typeof durationAt>
    steps?: Sequence
    copy?(name: string): string
    edit?(operation: AccentEdit, accent: Accent, beat: number): string
    remove?: () => string
  }
}

/** The original DOM element owns the click. Don't put a second navigation
 * on the image inside an existing button, or on an ancestor with an action. */
export function glxBehaviorAt(source: string, hit: EditorHit): BehaviorTarget | undefined {
  const tree = inspectHtmlSource(source)
  const item = elementAt(tree, hit.path, hit.imageIndex)
  if (!item || ['html', 'body'].includes(item.name)) return
  const all = flattenHtmlSourceNodes(tree.roots)
  const parents = new Map<HtmlSourceNode, HtmlSourceNode>()
  for (const node of all) for (const child of node.children) parents.set(child, node)
  const path: HtmlSourceNode[] = []
  for (let at: HtmlSourceNode | undefined = item; at; at = parents.get(at)) path.push(at)
  const actions = path.filter(navigation)
  const target = actions[0] ?? path.find(n => n.name === 'button' || n.name === 'a' || n.attributes.role === 'button') ?? item
  const address = target.address
  if (!address) return
  const a = target.attributes
  const targetPath = hit.path.slice(0, hit.path.length - path.indexOf(target))
  const targetHit = target === item ? hit : { ...hit, path: targetPath, imageIndex: undefined }
  const label = a['aria-label'] || a.alt || (target.name === 'img' ? '图片' : hit.text?.trim() || target.name)
  const original = a.onclick || ''
  const pulse = pulseAt(original)
  const action = pulse?.action ?? original
  const direct = action && action !== jump ? plainCall(action) : undefined
  const selectors = new Set(path.flatMap(n => n.attributes.id ? [glxGestureId(n.attributes.id)] : []))
  if (selectors.size && readGlxGestures(source).some(g => selectors.has(g.selector) && ['click', 'dblclick'].includes(g.trigger.kind)))
    return { label, issue: '单击由下方手势管理。' }
  if (actions.length > 1 || 'data-jump-when' in a || 'data-camera' in a || 'data-state' in a ||
    a.href && a.href !== '#' || (action && !direct && !(pulse && action === jump)) ||
    (direct && 'data-jump' in a) || flattenHtmlSourceNodes(target.children).some(navigation) ||
    scriptOwnsClick(source, path, all)) {
    return { label, issue: '已有链接或程序动作，请在源码中编辑。',
      emphasis: pulse && { name: pulse.name, duration: durationAt(source, pulse.name, targetHit) } }
  }
  const change = (patch: Record<string, string | null>) => {
    const result = applyHtmlSourceEdit(source, { type: 'attributes', target: address, patch })
    if (!result.ok) throw new Error(result.message)
    return result.source
  }
  const fixed = direct?.kind === 'outlet' ? undefined : {
    pageId: direct?.id ?? a['data-jump'] ?? '',
    write(id: string) {
      if (!direct) return change({ 'data-jump': id || null })
      const replaced = id ? action.slice(0, direct.arg.start) + JSON.stringify(id) + action.slice(direct.arg.end) : ''
      return change({ onclick: pulse ? pulseHandler(pulse.name, replaced || jump) : replaced || null })
    },
  }
  const result: BehaviorTarget = { label, fixed, outlet: direct?.kind === 'outlet' ? direct.id : undefined,
    path: targetPath }
  // A brush only carries a self-contained CSS rule. Keep this object's
  // destination, outlet and other listeners, never clone a source handler.
  result.brush = copy => {
    let i = 1
    while (source.includes('pulseAction' + i)) i++
    const name = 'pulseAction' + i
    const style = copy(name)
    const changed = change({ onclick: pulseHandler(name, direct ? action.trim() : jump) })
    const head = all.find(n => n.name === 'head')?.contentSpan
    const at = head?.to ?? all.find(n => n.name === 'body')?.address?.from ?? changed.length
    return changed.slice(0, at) + style + changed.slice(at)
  }
  if (pulse) {
    const duration = durationAt(source, pulse.name, targetHit)
    const steps = motionSequence(tree.rules, pulse.name)
    result.emphasis = { name: pulse.name, duration, remove() {
      const code = change({ onclick: pulse.action === jump ? null : pulse.action })
      // Only prune the exact, unshared rule we created. Leave authored styles intact.
      if (!duration || !steps) return code
      const style = pulseStyle(pulse.name, duration.literal, steps)
      const rest = code.replace(style, '')
      return rest.includes(pulse.name) ? code : rest
    } }
    // Never overwrite a manually edited or shared keyframe declaration when
    // only the timing or the destination still has an unambiguous source.
    if (steps && duration) {
      const style = pulseStyle(pulse.name, duration.literal, steps)
      const refs = source.replace(style, '').match(new RegExp('\\b' + pulse.name + '\\b', 'g'))
      if (source.includes(style) && refs?.length === 1) {
        result.emphasis.steps = steps
        result.emphasis.copy = name => pulseStyle(name, duration.literal, steps)
        result.brush = copy => change({ onclick: pulseHandler(pulse.name, pulse.action) }).replace(style, () => copy(pulse.name))
        result.emphasis.edit = (operation, accent, beat) => {
          const next = editSequence(steps, operation, accent, beat)
          const seconds = operation === '追加' ? +(duration.seconds * next.length / steps.length).toFixed(6) : duration.seconds
          const nextTime = seconds === duration.seconds ? duration.literal : seconds + 's'
          const base = next.at(-1)?.includes('淡出') && original === pulseHandler(pulse.name, pulse.action, true)
            ? change({ onclick: pulseHandler(pulse.name, pulse.action) }) : source
          return base.replace(style, pulseStyle(pulse.name, nextTime, next))
        }
      }
    }
  } else {
    result.add = (accent = '强调') => result.brush!(name => pulseStyle(name, '0.45s', [[accent]]))
  }
  return result
}
