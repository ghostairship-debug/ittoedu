import type { HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'

import type { EditorHit } from './glxSourceEditing'

export const accents = {
  强调: ['scale', '1.06'],
  浮起: ['translate', '0 -10px'],
  轻摆: ['rotate', '-5deg'],
} as const
export type Accent = keyof typeof accents
export type Sequence = Accent[][]
export type AccentEdit = '替换' | '叠加' | '追加'

// A click starts one ordinary CSS animation. Simultaneous effects share a
// keyframe. A neutral keyframe between beats returns each property to rest.
export function motionFrames(steps: Sequence) {
  const neutral = Object.fromEntries(steps.flat().map(key => [accents[key][0], 'none']))
  const frames = []
  for (let i = 0; i < steps.length; i++) {
    const offset = (n: number) => +(n * 100 / steps.length).toFixed(6)
    if (i) frames.push({ percent: offset(i), values: neutral })
    frames.push({ percent: offset(i + .5), values: Object.fromEntries(steps[i].map(key => accents[key])) })
  }
  return frames
}

export function motionRule(name: string, steps: Sequence) {
  const body = motionFrames(steps).map(({ percent, values }) =>
    `${percent}% { ${Object.entries(values).map(([key, value]) => key + ': ' + value + ';').join(' ')} }`)
  return `@keyframes ${name} { ${body.join(' ')} }`
}

export function motionSequence(rules: HtmlSourceStyleRule[], name: string): Sequence | undefined {
  const rows = rules.filter(rule => rule.context[0] === '@keyframes ' + name)
  if (!rows.length || rows.length % 2 === 0) return
  const steps: Sequence = []
  for (let i = 0; i < rows.length; i += 2) {
    const group: Accent[] = []
    for (const declaration of rows[i].declarations.split(';').map(s => s.trim()).filter(Boolean)) {
      const key = (Object.keys(accents) as Accent[]).find(k => accents[k].join(': ') === declaration)
      if (!key || group.includes(key)) return
      group.push(key)
    }
    if (!group.length) return
    steps.push(group)
  }
  return steps
}

export function editSequence(steps: Sequence, operation: AccentEdit, accent: Accent, beat: number) {
  const next = steps.map(group => group.slice())
  if (operation === '追加') next.push([accent])
  else if (operation === '叠加') {
    if (next[beat].includes(accent)) throw new Error('这一段已有相同效果。')
    next[beat].push(accent)
  } else next[beat] = [accent]
  return next
}

let sequence = 0
export function previewMotion(frame: HTMLIFrameElement | null | undefined, path: EditorHit['path'],
  imageIndex: number | undefined, steps: Sequence, seconds: number) {
  const win = frame?.contentWindow, request = ++sequence
  const missing = '当前画面已变化，请重新选择对象再试。'
  if (!win || !frame?.isConnected || frame.closest('[hidden], [data-awaiting=true]') ||
      frame.dataset.stale === 'true' || frame.dataset.syncing === 'true') return Promise.reject(new Error(missing))
  return new Promise<void>((resolve, reject) => {
    function finish(ok: boolean) {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      if (ok) resolve()
      else reject(new Error(missing))
    }
    function receive(event: MessageEvent) {
      if (event.source === win && event.data?.type === 'glx.edit.motionResult' && event.data.request === request)
        finish(event.data.ok === true)
    }
    const timer = window.setTimeout(() => finish(false), 1500)
    window.addEventListener('message', receive)
    win.postMessage({ type: 'glx.edit.previewMotion', request, path, seconds, frames: motionFrames(steps),
      imageIndex: path.at(-1)?.name === 'img' ? imageIndex : undefined }, '*')
  })
}
