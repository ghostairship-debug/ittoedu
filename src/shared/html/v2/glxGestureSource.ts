import { indexHtmlElements, scanHtmlSource } from '../htmlSourceScanner'
import type { GlxAction, GlxBranch, GlxCondition, GlxGesture, GlxTrigger } from './glxGesture'
import { gestureCode, revealTarget, ruleCode, triggerValue } from './glxGestureCode'
import { glxGestureStart } from './glxGesture'

const unknown = () => new Error('这段互动已由程序接管，请从源码修改。')
type Script = { from: number; to: number; selector: string; rules?: GlxGesture[] }

// Only read the literal operands of our native statements. The regenerated source
// must account for every statement before we offer a rewrite. Never run an input script.
function action(code: string): GlxAction {
  const reveal = /^reveal\(("(?:[^"\\]|\\.)*"), \(\) => (.+)\)$/.exec(code)
  if (reveal) {
    const inner = action(reveal[2])
    if (inner.reveal || revealTarget(inner) !== JSON.parse(reveal[1])) throw unknown()
    return { ...inner, reveal: true }
  }
  if (code === 'window.reader.back(event)') return { kind: 'back' }
  let match = /^window\.reader\.(go|outlet|camera)\((.*), event\)$/.exec(code)
  if (match) return { kind: match[1] === 'go' ? 'page' : match[1] as GlxAction['kind'], target: JSON.parse(match[2]) }
  match = /^document\.querySelector\((.*)\)\.(hidden = true|hidden = false|toggleAttribute\("hidden"\)|play\(\)|pause\(\))$/.exec(code)
  if (match) {
    const kind = match[2] === 'hidden = true' ? 'hide' : match[2] === 'hidden = false' ? 'show' :
      match[2].startsWith('toggle') ? 'toggle' : match[2] === 'play()' ? 'play' : 'pause'
    return { kind, target: JSON.parse(match[1]) }
  }
  match = /^element\.dispatchEvent\(new CustomEvent\((.*), \{ bubbles: true, detail \}\)\)$/.exec(code)
  if (match) return { kind: 'event', target: JSON.parse(match[1]) }
  match = /^animate\(("(?:[^"\\]|\\.)*")(?:, document\.querySelector\((.*)\))?\)$/.exec(code)
  if (match) return { kind: 'animate', target: JSON.parse(match[1]), ...(match[2] && { element: JSON.parse(match[2]) }) }
  throw unknown()
}

function condition(line: string): GlxCondition {
  const match = /^matches\((.+), value => value (===|!==|>=|<=|>|<) (.+), "(?:string|boolean|number)"\)$/.exec(line)
  if (!match) throw unknown()
  const [, expression, operator, expected] = match
  const test = { op: operator.slice(0, 2) as GlxCondition['op'], value: JSON.parse(expected) }
  const cell = /^window\.workbook\?\.sheet\((.*), (\d+)\)\?\.cell\((.*)\)$/.exec(expression)
  if (cell) return { source: 'cell', sheet: JSON.parse(cell[1]), ...(Number(cell[2]) && { occurrence: Number(cell[2]) }), target: JSON.parse(cell[3]), ...test }
  const detail = /^(.+)\.split\("\."\)\.reduce\(\(data, key\) => data\?\.\[key\], detail\)$/.exec(expression)
  if (detail) return { source: 'event', target: JSON.parse(detail[1]), ...test }
  const field = /^document\.querySelector\((.+)\)\?\.(value|checked|textContent)$/.exec(expression)
  if (!field) throw unknown()
  return { source: field[2] === 'textContent' ? 'text' : field[2] as GlxCondition['source'], target: JSON.parse(field[1]), ...test }
}

function branch(body: string): GlxBranch {
  const actions: GlxAction[] = []
  const when: GlxCondition[] = []
  let parallel = false, any = false, nextClick = false
  for (const line of body.split('\n').map(s => s.trim())) {
    if (line.startsWith('matches(')) when.push(condition(line.replace(/,$/, '')))
    if (line.startsWith('].some(')) any = true
    if (/^if \(click\d+Step\d+ === [1-9]\d*\)/.test(line)) nextClick = true
    if (line === 'await Promise.all([') parallel = false
    const match = /^after\(visit, (.+?), (true|false), \(\) => (.+)\),$/.exec(line)
    if (match) {
      const delay = Number(match[1])
      actions.push({ ...action(match[3]), ...(nextClick && { nextClick }), ...(parallel && { parallel }),
        ...(delay && { delay }), ...(match[2] === 'false' && { disabled: true }) })
      nextClick = false
      parallel = true
    }
  }
  return { ...(when.length > 0 && { when, ...(any && { match: 'any' as const }) }), actions }
}

function trigger(kind: GlxTrigger['kind'], arg: string | undefined): GlxTrigger {
  const value = arg === undefined ? undefined : JSON.parse(arg)
  switch (kind) {
    case 'time': return { kind, seconds: value }
    case 'drop': return value ? { kind, target: value } : { kind }
    case 'swipe': return { kind, direction: value }
    case 'animationend':
    case 'event': return value ? { kind, name: value } : { kind }
    case 'click': case 'dblclick': case 'drag': case 'enter': case 'ended': return { kind }
    default: throw unknown()
  }
}

function decode(selector: string, code: string): GlxGesture[] {
  const rules: GlxGesture[] = []
  for (const match of code.matchAll(/^    const ([a-z]+)(\d+)Enabled = (true|false)\n(?:    const \1\2Target = (.+)\n)?    async function \1\2\(.+?\n([\s\S]*?)^    \}$/gm)) {
    const branches = match[5].split(/^      if \( *(\[|true)/m)
    const rule: GlxGesture = { selector, trigger: trigger(match[1] as GlxTrigger['kind'], match[4]), branches: [],
      ...(match[3] === 'false' && { enabled: false }) }
    for (let i = 2; i < branches.length; i += 2) rule.branches.push(branch(branches[i]))
    rules.push(rule)
  }
  if (!rules.length || gestureCode(selector, rules) !== code && gestureCode(selector, rules, true) !== code) throw unknown()
  return rules
}

export function gestureScripts(source: string): Script[] {
  if (!source.includes('const element = document.querySelector(')) return []
  const { tokens } = scanHtmlSource(source)
  const found: Script[] = []
  for (const [i, token] of tokens.entries()) {
    if (token.rawKind !== 'script' || tokens[i + 1]?.kind !== 'end-tag') continue
    const open = tokens[i - 1]
    if (open.attributes?.length) continue
    const code = source.slice(token.span.start, token.span.end).trim().replaceAll('\r\n', '\n')
    const head = /^\{\n  const element = document\.querySelector\((.+)\)\n  if \(element\) \{/.exec(code)
    if (!head) continue
    let selector
    try { selector = JSON.parse(head[1]) } catch { continue }
    if (typeof selector !== 'string') continue
    const script: Script = { selector, from: open.span.start, to: tokens[i + 1].span.end }
    try { script.rules = decode(selector, code) } catch { /* Preserve manual code verbatim. */ }
    found.push(script)
  }
  return found
}

function guardTarget(source: string, rule: GlxGesture) {
  const { selector, trigger } = rule
  if (!['body'].includes(selector) && glxGestureStart(source, selector) === undefined)
    throw new Error('触发对象不存在或有重名，请重新选择。')
  if (trigger.kind === 'drop' && trigger.target && glxGestureStart(source, trigger.target) === undefined)
    throw new Error('拖入目标不存在或有重名。')
  if (trigger.kind === 'event' && (trigger.name === 'glx.branch' || rule.branches.some(branch =>
    branch.actions.some(action => action.kind === 'event' && action.target === trigger.name))))
    throw new Error('请勿让事件触发自己。')
  const actions = rule.branches.flatMap(b => b.actions)
  if (actions.some(a => a.nextClick) && (selector === 'body' || trigger.kind !== 'click'))
    throw new Error('逐次单击需要指定一个具体的单击对象。')
  if (actions.some(a => a.reveal)) {
    const { elements } = indexHtmlElements(source, scanHtmlSource(source).tokens)
    const start = glxGestureStart(source, selector)
    const pointer = ['click', 'dblclick', 'drag', 'drop', 'swipe'].includes(trigger.kind)
    for (const item of actions.filter(a => a.reveal && !a.disabled)) {
      const at = glxGestureStart(source, revealTarget(item))
      const target = elements.find(el => el.full.start === at)
      if (!target) throw new Error('显现对象不存在或有重名，请重新选择。')
      if (pointer && (selector === 'body' || start !== undefined && target.full.start <= start && target.full.end > start))
        throw new Error('请选择独立的触发对象，不能先隐藏它或它所在的区域。')
    }
  }
  if (!['click', 'dblclick'].includes(trigger.kind)) return
  const start = glxGestureStart(source, selector)
  const tag = scanHtmlSource(source).tokens.find(token => token.span.start === start)
  if (tag?.attributes?.some(a => ['onclick', 'ondblclick', 'data-jump', 'data-state', 'data-camera'].includes(a.name)
    || a.name === 'href' && a.decodedValue && a.decodedValue !== '#'))
    throw new Error('对象已绑定链接或点击操作，请先修改现有互动。')
}

export function gestureSource(source: string, gesture: GlxGesture | null, previous?: GlxGesture) {
  if (!gesture && !previous) return source
  if (gesture) guardTarget(source, gesture)
  const scripts = gestureScripts(source)
  const edits: { from: number; to: number; value: string }[] = []
  for (const selector of new Set([previous?.selector, gesture?.selector])) {
    if (!selector) continue
    const hits = scripts.filter(script => script.selector === selector)
    const script = hits[0]
    if (hits.length > 1 || script && !script.rules) throw unknown()
    const rules = script?.rules?.slice() ?? []
    let index = rules.length
    if (previous?.selector === selector) {
      index = rules.findIndex(rule => ruleCode(rule, 0) === ruleCode(previous, 0))
      if (index < 0) throw new Error('这条互动已改变，请重新选择。')
      rules.splice(index, 1)
    }
    if (gesture?.selector === selector) {
      if (rules.some(rule => rule.trigger.kind === gesture.trigger.kind && triggerValue(rule.trigger) === triggerValue(gesture.trigger)))
        throw new Error('该事件已有互动，请为原互动添加分支或动作。')
      rules.splice(index, 0, gesture)
    }
    const value = rules.length ? '<script>\n' + gestureCode(selector, rules) + '\n</script>' : ''
    if (script) edits.push({ ...script, value })
    else {
      const end = scanHtmlSource(source).tokens.find(t => t.kind === 'end-tag' && (t.name === 'body' || t.name === 'html'))
      const offset = end?.span.start ?? source.length
      edits.push({ from: offset, to: offset, value })
    }
  }
  for (const { from, to, value } of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, from) + value + source.slice(to)
  return source
}
