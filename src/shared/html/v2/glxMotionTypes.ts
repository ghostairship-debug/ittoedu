export type MotionHit = {
  path: { name: string; index: number; id: string; className: string }[]
  imageIndex?: number
  motion?: { animationName: string; transitionProperty: string; media: string[] }
}

export type MotionTiming = Partial<{
  duration: number
  delay: number
  easing: string
  iterations: number
  direction: string
  fill: string
}>
export type FrameEdit = { at?: number; percent?: number; values?: Record<string, string | null>; remove?: boolean }
export type MotionFrame = { percent: number; values: Record<string, string> }
export type MotionFiles = { path: string; files: Readonly<Record<string, unknown>> }
export type MotionSheet = { path: string; source: string; references: number }
export type MotionChange = { path: string; before: string; after: string }
export type MotionWrite = string | MotionChange[]
export type ProjectMotionTrack = GlxMotionTrack<MotionWrite>
export type GlxMotionTrack<Result = string> = Omit<MotionHit, 'motion'> & MotionTiming & {
  id: string
  name: string
  label: string
  kind: 'animation' | 'transition' | 'waapi'
  group: string
  groupKey?: string
  brushStart?: 'enter' | 'click'
  cue?: { seconds: number; write(value: number): string }
  curve?: { d?: string; canvas: boolean; write(value: string, scope?: 'one' | 'all'): Result }
  stylesheet?: string
  frameStylesheet?: string
  selector: string
  shared: number
  frames: MotionFrame[]
  readonly previewDelay?: number
  editableFrames: boolean
  write(patch: MotionTiming, scope?: 'one' | 'all'): Result
  editFrame(change: FrameEdit, scope?: 'one' | 'all'): Result
  copy?(targetName: string): string
}

export type Span = { from: number; to: number }
export type Replacement = Span & { value: string; sheet?: MotionSheet }
export function revise(source: string, edits: Replacement[]) {
  for (const edit of edits.sort((a, b) => b.from - a.from))
    source = source.slice(0, edit.from) + edit.value + source.slice(edit.to)
  return source
}
export function validateTiming(patch: MotionTiming, current: MotionTiming) {
  for (const [key, value] of Object.entries(patch)) {
    if (current[key as keyof MotionTiming] === undefined) throw new Error('该参数由源码控制，请在源码中修改。')
    if (key === 'iterations' && value === Infinity) continue
    if (['duration', 'delay', 'iterations'].includes(key)) {
      if (typeof value === 'number' && Number.isFinite(value) && (value >= 0 || key === 'delay')) continue
    } else if (typeof value === 'string') {
      if (key === 'fill' && /^(none|both|backwards|forwards)$/.test(value)) continue
      if (key === 'direction' && /^(normal|reverse|alternate|alternate-reverse)$/.test(value)) continue
      if (key === 'easing' && /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(?:steps|cubic-bezier|linear)\([-\w ,.%+]+\))$/.test(value)
        && (!globalThis.CSS?.supports || CSS.supports('animation-timing-function', value))) continue
    }
    throw new Error('请输入有效的动效参数。')
  }
}
