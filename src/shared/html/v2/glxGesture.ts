import { scanHtmlSource, type HtmlSourceToken } from '../htmlSourceScanner'
import { gestureScripts, gestureSource } from './glxGestureSource'
import type { VariableTest, VariableValue } from '../../workbench/glxVariables'

export type GlxTrigger = {
  kind: 'click' | 'dblclick' | 'swipe' | 'drop' | 'drag' | 'enter' | 'state' | 'time' | 'ended' | 'animationend' | 'event'
  direction?: 'left' | 'right' | 'up' | 'down'
  target?: string
  seconds?: number
  name?: string
}
export type GlxAction = {
  kind: 'page' | 'camera' | 'state' | 'back' | 'outlet' | 'show' | 'hide' | 'toggle' | 'play' | 'pause' | 'togglePlayback' | 'event' | 'animate' | 'pptStep'
    | 'setVariable' | 'addVariable' | 'clearVariable'
  value?: VariableValue
  target?: string
  /** For pptStep only, target is a placement ID and step is a 1-based click group. */
  step?: number
  element?: string
  disabled?: boolean
  parallel?: boolean
  nextClick?: boolean
  reveal?: boolean
  delay?: number
}
export type GlxCondition = {
  source: 'value' | 'checked' | 'text' | 'event' | 'cell' | 'variable'
  target: string
  sheet?: string
  occurrence?: number
  op: VariableTest['op']
  value: VariableValue
}
export type GlxBranch = { when?: GlxCondition[]; match?: 'all' | 'any'; actions: GlxAction[] }
export type GlxGesture = { selector: string; trigger: GlxTrigger; branches: GlxBranch[]; enabled?: boolean }

const attr = (tag: HtmlSourceToken, key: string) => tag.attributes?.find(a => a.name === key)?.decodedValue
const starts = (source: string) => scanHtmlSource(source).tokens.filter(t => t.kind === 'start-tag')
export { selectorOf as glxGestureId }
function selectorOf(id: string) {
  // Escape punctuation using standard CSS escapes. Never rename an existing application ID.
  return '#' + id.replace(/^(-?\d)|^-$|[^\w\u0080-\uFFFF-]/gu, text =>
    [...text].map(c => '\\' + c.codePointAt(0)!.toString(16) + ' ').join(''))
}
function selected(tags: HtmlSourceToken[], selector: string) {
  return tags.filter(tag => selector === 'body' ? tag.name === 'body'
    : attr(tag, 'id') && selectorOf(attr(tag, 'id')!) === selector)
}

export function glxGestureStart(source: string, selector: string): number | undefined {
  const tags = selected(starts(source), selector)
  return tags.length === 1 ? tags[0].span.start : undefined
}

export function glxGestureSelector(source: string, start: number) {
  const tags = starts(source)
  const tag = tags.find(t => t.span.start === start)
  if (!tag) throw new Error('对象位置已改变，请重新选择。')
  const id = attr(tag, 'id')
  if (id) {
    const selector = selectorOf(id)
    if (selected(tags, selector).length !== 1) throw new Error('该 ID 对应多个对象，请先在源码中区分。')
    return { source, selector }
  }
  if (tag.attributes?.some(a => a.name === 'id')) throw new Error('请先补全对象的空 ID。')
  let n = 1
  const ids = new Set(tags.map(t => attr(t, 'id')))
  while (ids.has('item-' + n)) n++
  const next = 'item-' + n
  const offset = start + 1 + tag.rawName!.length
  return { source: source.slice(0, offset) + ' id="' + next + '"' + source.slice(offset), selector: '#' + next }
}

export function readGlxGestures(source: string): GlxGesture[] {
  return gestureScripts(source).flatMap(script => script.rules ?? [])
}

export function gestureVariableUses(source: string | Uint8Array) {
  const uses:{name:string; selector:string; role:'condition'|'action'; disabled:boolean}[] = []
  if (typeof source !== 'string' || !source.includes('Variable')) return uses
  for (const {selector,enabled,branches} of readGlxGestures(source)) for (const branch of branches) {
    for (const item of branch.when ?? []) if (item.source === 'variable')
      uses.push({name:item.target,selector,role:'condition',disabled:enabled === false})
    for (const item of branch.actions) if (item.target && item.kind.endsWith('Variable'))
      uses.push({name:item.target,selector,role:'action',disabled:enabled === false || !!item.disabled})
  }
  return uses
}

export function writeGlxGesture(source: string, gesture: GlxGesture | null, previous?: GlxGesture): string {
  return gestureSource(source, gesture, previous)
}
