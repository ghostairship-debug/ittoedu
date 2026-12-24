import type { GlxAction, GlxBranch, GlxCondition, GlxGesture, GlxTrigger } from './glxGesture'
import { nativeListeners } from './glxGestureEvents'

// These expressions are the original's executable source. No copy of the rules is put in the project.
export const js = (value: string | boolean | number | null) => JSON.stringify(value).replaceAll('<', '\\u003c')
function variableValue(value: GlxAction['value']) {
  if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('请填写有效的变量值。')
  return js(value)
}
const required = (s?: string) => {
  if (!s?.trim()) throw new Error('请补全触发或动作目标。')
  return s
}
const seconds = (n?: number) => {
  if (n == null || !Number.isFinite(n) || n < 0) throw new Error('请填写有效的秒数。')
  return n
}
export function triggerValue(trigger: GlxTrigger) {
  switch (trigger.kind) {
    case 'swipe': return required(trigger.direction)
    case 'drop': return trigger.target ?? ''
    case 'state': case 'event': return required(trigger.name)
    case 'animationend': return trigger.name ?? ''
    case 'time': return seconds(trigger.seconds)
    default: return undefined
  }
}

function predicate(condition: GlxCondition) {
  const { source, target, op, value, sheet, occurrence } = condition
  if (source === 'variable') {
    if (op === 'exists' && typeof value !== 'boolean') throw new Error('请选择变量是否存在。')
    return `await window.reader.testVariable(${js(required(target).trim())}, ${js(op)}, ${variableValue(value)})`
  }
  const node = 'document.querySelector(' + js(required(target)) + ')'
  if (occurrence !== undefined && (!Number.isSafeInteger(occurrence) || occurrence < 0)) throw new Error('工作表序号无效。')
  const input = source === 'cell' ? `window.workbook?.sheet(${js(required(sheet))}, ${occurrence ?? 0})?.cell(${js(target)})`
    : source === 'event' ? `${js(target)}.split(".").reduce((data, key) => data?.[key], detail)`
    : node + '?.' + (source === 'text' ? 'textContent' : source)
  if (!['==', '!=', '>', '>=', '<', '<='].includes(op) || typeof value === 'number' && !Number.isFinite(value))
    throw new Error('请检查比较方式和条件值。')
  const operator = op === '==' || op === '!=' ? op + '=' : op
  return `matches(${input}, value => value ${operator} ${js(value)}, "${typeof value}")`
}

function actionCall(action: GlxAction, site = ''): string {
  if (action.reveal) return `reveal(${js(revealTarget(action))}, () => ${actionCall({ ...action, reveal: false }, site)})`
  if (action.kind === 'back') return `window.reader.back(event${site})`
  const arg = js(required(action.target)), target = 'document.querySelector(' + arg + ')'
  switch (action.kind) {
    // A resumed visit redraws its visible DOM without counting the arrival twice.
    case 'clearVariable': return `!event.glxRestore && window.reader.clearVariable(${js(action.target!.trim())})`
    case 'setVariable':
    case 'addVariable':
      if (action.kind === 'addVariable' && typeof action.value !== 'number') throw new Error('请填写增加的数值。')
      return `!event.glxRestore && window.reader.${action.kind}(${js(action.target!.trim())}, ${variableValue(action.value)})`
    case 'pptStep':
      if (!Number.isSafeInteger(action.step) || !action.step || action.step < 1) throw new Error('请点选有效的 PPT 放映步骤。')
      return `window.reader.pptStep(${arg}, ${action.step}).then(confirmPptStep)`
    case 'page': return `window.reader.go(${arg}, event${site})`
    case 'camera': return `window.reader.camera(${arg}, event${site})`
    case 'state': return `window.reader.state(${arg}, event${site})`
    case 'outlet': return `window.reader.outlet(${arg}, event${site})`
    case 'event': return `element.dispatchEvent(new CustomEvent(${arg}, { bubbles: true, detail }))`
    case 'hide': return target + '.hidden = true'
    case 'show': return target + '.hidden = false'
    case 'toggle': return target + '.toggleAttribute("hidden")'
    case 'play': return target + '.play()'
    case 'pause': return target + '.pause()'
    case 'togglePlayback': return '(media => media.paused ? media.play() : media.pause())(' + target + ')'
    case 'animate': return `animate(${arg}${action.element ? ', document.querySelector(' + js(action.element) + ')' : ''})`
    default: throw new Error('无法识别这项动作。')
  }
}

export function revealTarget(action: GlxAction) {
  if (action.kind === 'animate') return required(action.element)
  if (action.kind === 'show') return required(action.target)
  throw new Error('首次显现需要指定显示或动画对象。')
}

function branchCode(branch: GlxBranch, index: number, name: string, preview?: GlxTrigger) {
  const conditions = branch.when?.map(predicate) ?? []
  const test = conditions.length ? '[\n        ' + conditions.join(',\n        ') + '\n      ].' +
    (branch.match === 'any' ? 'some' : 'every') + '(Boolean)' : 'true'
  const steps: { groups: string[][]; enabled: boolean }[] = []
  const reason = conditions.length
    ? '第 ' + (index + 1) + ' 条分支命中，' + (branch.match === 'any' ? '至少一个条件满足' : '全部条件满足')
    : index ? '前 ' + index + ' 条分支未命中，执行“否则”' : '已触发动作'
  if (!branch.actions.length) throw new Error('请添加动作。')
  for (const [ordinal, action] of branch.actions.entries()) {
    if (action.nextClick || !steps.length) steps.push({ groups: [], enabled: false })
    const current = steps.at(-1)!
    if (!action.disabled) current.enabled = true
    const { groups } = current
    if (!action.parallel || !groups.length) groups.push([])
    // In a preview, carry the executed branch through delays and pointer capture.
    const drop = preview?.kind === 'drop' && preview.target ? ', dropTarget:' + js(preview.target) : ''
    const site = preview ? `, {element, trigger:${js(preview.kind === 'swipe' ? 'swipe-' + preview.direction : preview.kind)}, branch:${index}, action:${ordinal}${drop}}` : ''
    groups.at(-1)!.push(`          after(visit, ${seconds(action.delay ?? 0)}, ${!action.disabled}, () => ${actionCall(action, site)}),`)
  }
  const sequence = name + 'Step' + index
  const code = steps.map(({ groups, enabled }, i) => {
    const actions = groups.map(group => '        await Promise.all([\n' + group.join('\n') + '\n        ])').join('\n')
    if (steps.length === 1) return actions
    return `        if (${sequence} === ${i}) {
${actions.replace(/^/gm, '  ')}
          if (active && visit === epoch) ${sequence}++${enabled ? '\n          return' : ''}
        }`
  }).join('\n')
  return `      if (${test}) {
        report("${name}", ${index}, ${js(reason)})
${code}
        return
      }`
}

export function ruleCode(rule: GlxGesture, index: number, preview = false) {
  const name = rule.trigger.kind + index, value = triggerValue(rule.trigger)
  if (!rule.branches.length || rule.branches.slice(0, -1).some(item => !item.when?.length))
    throw new Error('只有最后一条分支可作为“否则”。')
  const steps = rule.branches.map((b, i) => b.actions.some((a, j) => j && a.nextClick) ? `    let ${name}Step${i} = 0\n` : '').join('')
  return `${steps}    const ${name}Enabled = ${rule.enabled !== false}${value !== undefined ? '\n    const ' + name + 'Target = ' + js(value) : ''}
    async function ${name}(event, detail = event.detail) {
      if (!${name}Enabled || !active) return
      const visit = epoch
${rule.branches.map((item, n) => branchCode(item, n, name, preview ? rule.trigger : undefined)).join('\n')}
      report("${name}", -1, "没有分支满足条件，请检查输入后重试。")
    }`
}

const comparison = `    function matches(input, compare, type) {
      if (input == null) return false
      if (type === "number") return String(input).trim() !== "" && Number.isFinite(Number(input)) && compare(Number(input))
      return compare(type === "string" ? String(input) : input)
    }
`

// A CSS animation without forwards fill disappears from getAnimations() on
// completion. Restart just that name; keep its other tracks and inline style.
const restart = `      if (!effects.length) {
        const names = getComputedStyle(target).animationName.split(",").map(item => item.trim())
        if (names.includes(name)) {
          const value = target.style.animationName
          const priority = target.style.getPropertyPriority("animation-name")
          target.style.setProperty("animation-name", names.map(n => n === name ? "none" : n).join(", "), "important")
          target.getAnimations()
          target.style.setProperty("animation-name", value, priority)
          effects = own()
        }
      }
`
const animation = (legacy: boolean) => `    const playing = new Set()
    window.addEventListener("glx.pagehide", () => {
      for (const effect of playing) effect.cancel()
    })
    async function animate(name, target = element) {
      if (!target) throw new Error("找不到动画对象")
      const hidden = target.hidden
      target.hidden = false
      const own = () => target.getAnimations().filter(item => item.animationName === name)
      let effects = own()
      if (effects.some(effect => playing.has(effect))) throw new Error("动画正在播放")
${legacy ? '' : restart}      const added = !effects.length && !target.classList.contains(name)
      if (added) {
        target.classList.add(name)
        effects = own()
      }
      let finished = false
      try {
        if (!effects.length) throw new Error("未找到动画 " + name)
        for (const effect of effects) {
          playing.add(effect)
          if (effect.playState === "finished" || effect.playState === "paused") effect.play()
          if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches && effect.effect?.getComputedTiming().endTime < Infinity)
            effect.finish()
        }
        await Promise.all(effects.map(effect => effect.finished))
        finished = true
        if (getComputedStyle(target).visibility === "hidden") target.hidden = true
      } finally {
        for (const effect of effects) playing.delete(effect)
        if (!finished) target.hidden = hidden
        if (added && (!finished || target.hidden || !effects.some(effect => ["forwards", "both"].includes(effect.effect?.getTiming().fill))))
          target.classList.remove(name)
      }
    }
`

function reveals(rules: GlxGesture[]) {
  const targets = new Set(rules.filter(r => r.enabled !== false).flatMap(rule =>
    rule.branches.flatMap(b => b.actions.filter(a => !a.disabled && a.reveal).map(revealTarget))))
  if (!targets.size) return ''
  return `    const waiting = new Map()
    function prepare(selector) {
      const target = document.querySelector(selector)
      if (!target || waiting.has(target)) return
      waiting.set(target, [target.style.visibility, target.style.getPropertyPriority("visibility")])
      target.style.setProperty("visibility", "var(--glx-before-reveal, hidden)", "important")
    }
    async function reveal(selector, action) {
      const target = document.querySelector(selector)
      if (!target) throw new Error("找不到显现对象")
      const before = waiting.get(target)
      if (before) {
        waiting.delete(target)
        target.style.setProperty("visibility", ...before)
      }
      try { await action() }
      catch (error) {
        if (before) prepare(selector)
        throw error
      }
    }
${[...targets].map(target => '    prepare(' + js(target) + ')').join('\n')}
`
}

// The HTML owns the click cursor. Register each active placement once on
// load, not on every page return. A failed step must leave the cursor intact.
function pptSteps(rules: GlxGesture[]) {
  const placements = new Set<string>()
  let defined = false
  for (const rule of rules) for (const branch of rule.branches) for (const action of branch.actions) {
    if (action.kind !== 'pptStep') continue
    defined = true
    if (rule.enabled !== false && !action.disabled) placements.add(required(action.target))
  }
  if (!defined) return ''
  return `    function confirmPptStep(ok) {
      if (!ok) throw new Error("PPT 步骤未完成，请检查当前放置后重试。")
    }
` + [...placements].map(id => `    if (window.reader?.pptStep) window.reader.pptStep(${js(id)}, 0)\n`).join('')
}

export function gestureCode(selector: string, rules: GlxGesture[], legacy = false, legacyTiming = false, preview = false) {
  const hasConditions = rules.some(r => r.branches.some(b => b.when?.length))
  const hasAnimation = rules.some(r => r.branches.some(b => b.actions.some(a => a.kind === 'animate')))
  return `{
  const element = document.querySelector(${js(selector)})
  if (element) {
    let active = true, epoch = 0
    function report(trigger, branch, reason) {
      element.dispatchEvent(new CustomEvent("glx.branch", { bubbles: true, detail: { trigger, branch, reason } }))
    }
${legacyTiming ? '' : '    const clock = window[Symbol.for("guoling.previewClock")] || window\n'}    async function after(visit, seconds, enabled, action) {
      if (!enabled) return
      if (seconds${legacyTiming ? '' : ' || clock.paused === true'}) await new Promise(resolve => ${legacyTiming ? '' : 'clock.'}setTimeout(resolve, seconds * 1000))
      if (active && visit === epoch && element.isConnected) await action()
    }
${hasConditions ? comparison : ''}${hasAnimation ? animation(legacy) : ''}${pptSteps(rules)}${reveals(rules)}${rules.map((rule, i) => ruleCode(rule, i, preview)).join('\n')}
${nativeListeners(rules, legacyTiming)}
  }
}`
}
