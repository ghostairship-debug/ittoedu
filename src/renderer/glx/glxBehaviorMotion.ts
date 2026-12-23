import type { HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'

import type { EditorHit } from './glxSourceEditing'

export const accents = {
  强调: ['scale', '1.06'],
  浮起: ['translate', '0 -10px'],
  轻摆: ['rotate', '-5deg'],
  淡入: ['opacity', '0'],
  淡出: ['opacity', '0'],
} as const
export type Accent = keyof typeof accents
export type Sequence = Accent[][]
export type AccentEdit = '替换' | '叠加' | '追加'

// A click starts one ordinary CSS animation. Simultaneous effects share a
// keyframe. A neutral keyframe between beats returns each property to rest.
export function motionFrames(steps: Sequence) {
  const neutral = Object.fromEntries(steps.flat().map(key => [accents[key][0], accents[key][0] === 'opacity' ? '1' : 'none']))
  const frames: { percent: number; values: Record<string, string> }[] = []
  if (steps[0].includes('淡入')) frames.push({ percent: 0, values: { opacity: '0' } })
  for (let i = 0; i < steps.length; i++) {
    const offset = (n: number) => +(n * 100 / steps.length).toFixed(6)
    if (i) frames.push({ percent: offset(i), values: neutral })
    const middle = steps[i].map(key => accents[key]).filter(([property]) => property !== 'opacity')
    if (middle.length) frames.push({ percent: offset(i + .5), values: Object.fromEntries(middle) })
  }
  // Visibility is discrete at the end of the fade. A transparent overlay
  // alone would still intercept clicks on the objects underneath.
  if (steps.at(-1)?.includes('淡出')) frames.push({ percent: 100, values: { opacity: '0', visibility: 'hidden' } })
  return frames
}

export function motionRule(name: string, steps: Sequence) {
  const body = motionFrames(steps).map(({ percent, values }) =>
    `${percent}% { ${Object.entries(values).map(([key, value]) => key + ': ' + value + ';').join(' ')} }`)
  return `@keyframes ${name} { ${body.join(' ')} }`
}

// Gesture playback adds this ordinary class to the chosen element. Keep
// timing on each CSS rule so the same track remains editable on the timeline.
export function gestureMotionCss(name: string, accent: Accent, delay = 0) {
  return `.${name} { animation: ${name} 0.45s ease-in-out ${delay}s backwards; }\n` + motionRule(name, [[accent]])
}

export function motionSequence(rules: HtmlSourceStyleRule[], name: string): Sequence | undefined {
  const rows = rules.filter(rule => rule.context[0] === '@keyframes ' + name)
  if (!rows.length) return
  const rest = (row: HtmlSourceStyleRule) => /: (none|1);/.test(row.declarations)
  const steps: Sequence = Array.from({ length: 1 + rows.filter(rest).length }, () => [])
  for (const row of rows) {
    if (rest(row)) continue
    if (row.selector === '0%') { steps[0].push('淡入'); continue }
    if (row.selector === '100%') { steps.at(-1)!.push('淡出'); continue }
    const group = steps[Math.floor(parseFloat(row.selector) * steps.length / 100)]
    if (!group) return
    for (const declaration of row.declarations.split(';').map(s => s.trim()).filter(Boolean)) {
      const key = (Object.keys(accents) as Accent[]).find(k => accents[k].join(': ') === declaration)
      if (!key || accents[key][0] === 'opacity' || group.includes(key)) return
      group.push(key)
    }
  }
  if (steps.every(group => group.length)) return steps
}

export function sequenceConflict(steps: Sequence, operation: AccentEdit, accent: Accent, beat: number) {
  if (operation === '叠加' && steps[beat].includes(accent)) return '这一段已有相同效果。'
  if (accent === '淡入' && (operation === '追加' || beat !== 0)) return '淡入效果应放在第一段。'
  if (operation === '追加' && steps.at(-1)?.includes('淡出')) return '请先替换末段的淡出效果。'
  if (accent === '淡出' && operation !== '追加' && beat !== steps.length - 1) return '淡出效果应放在最后一段。'
  if (operation === '叠加' && accents[accent][0] === 'opacity' && steps[beat].some(a => accents[a][0] === 'opacity'))
    return '淡入与淡出请分段播放。'
}

export function editSequence(steps: Sequence, operation: AccentEdit, accent: Accent, beat: number) {
  const conflict = sequenceConflict(steps, operation, accent, beat)
  if (conflict) throw new Error(conflict)
  const next = steps.map(group => group.slice())
  if (operation === '追加') next.push([accent])
  else if (operation === '叠加') next[beat].push(accent)
  else next[beat] = [accent]
  return next
}

let sequence = 0
export type MotionReceiver = { issue?: string; inlineBlock?: boolean }
type MotionReply = { ok?: boolean; rows?: MotionReceiver[] }
function motionRequest(frame: HTMLIFrameElement | null | undefined, payload: object, reply: string) {
  const win = frame?.contentWindow, request = ++sequence
  const missing = '当前画面已变化，请重新选择对象再试。'
  if (!win || !frame?.isConnected || frame.closest('[hidden], [data-awaiting=true]') ||
      frame.dataset.stale === 'true' || frame.dataset.syncing === 'true') return Promise.reject(new Error(missing))
  return new Promise<MotionReply>((resolve, reject) => {
    function finish(result?: MotionReply) {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      if (result && frame?.isConnected && frame.contentWindow === win) resolve(result)
      else reject(new Error(missing))
    }
    function receive(event: MessageEvent) {
      if (event.source === win && event.data?.type === reply && event.data.request === request)
        finish(event.data)
    }
    const timer = window.setTimeout(finish, 1500)
    window.addEventListener('message', receive)
    win.postMessage({ ...payload, request }, '*')
  })
}

export async function previewMotion(frame: HTMLIFrameElement | null | undefined, path: EditorHit['path'],
  imageIndex: number | undefined, steps: Sequence, seconds: number) {
  const { ok } = await motionRequest(frame, { type: 'glx.edit.previewMotion', path, seconds, frames: motionFrames(steps),
    imageIndex: path.at(-1)?.name === 'img' ? imageIndex : undefined }, 'glx.edit.motionResult')
  if (!ok) throw new Error('当前画面已变化，请重新选择对象再试。')
}

export async function motionReceivers(frame: HTMLIFrameElement | null | undefined,
  targets: Pick<EditorHit, 'path' | 'imageIndex'>[], css?: string) {
  const properties = [...new Set(Array.from((css ?? '').matchAll(/(?:^|[;{])\s*(offset-path|transform|translate|scale|rotate)\s*:/gi),
    match => match[1].toLowerCase()))]
  const { rows } = await motionRequest(frame, { type: 'glx.edit.motionTargets', targets, properties,
    visibleOnly: css === undefined }, 'glx.edit.motionTargetsResult')
  if (!Array.isArray(rows) || rows.length !== targets.length) throw new Error('当前画面已变化，请重新选择动画对象。')
  return rows
}
