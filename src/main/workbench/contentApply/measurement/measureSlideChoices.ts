import type { HtmlAssemblyDiagnostic } from '../../../../core/contentApply/assembly/htmlAssembly'
import { builtinChoiceExpression } from '../../../../core/course/courseRecipeRuntimeSource'
import type { JsonObject } from '../../../../shared/contracts/component-platform'
import { measuredChoiceData } from '../application/typedProfessionalHtml'
import type { PreparedMeasurementDocument } from './prepareMeasurementDocument'

type Choice = { sourcePath: number[]; data: JsonObject }

/** The only executable input is the software's own choice implementation. */
export function slideChoiceMeasurementScript(prepared: PreparedMeasurementDocument): string {
  if (prepared.documentProgramReason) return 'undefined'
  const choices = prepared.nativeElements.flatMap(({ node, sourcePath }) => {
    const data = measuredChoiceData(node)
    return data ? [{ sourcePath, data }] : []
  })
  return choices.length
    ? `() => (${measureSlideChoices.toString()})(${JSON.stringify(choices)}, ${builtinChoiceExpression()})`
    : 'undefined'
}

/** Runs before the passive capture freezes CSS layout into independent slide frames. */
function measureSlideChoices(choices: Choice[], builtin: { mount(input: object): { dispose(): void } }): HtmlAssemblyDiagnostic[] {
  const diagnostics: HtmlAssemblyDiagnostic[] = []
  for (const { sourcePath, data } of choices) {
    const element = sourcePath.reduce<Node | undefined>((parent, index) => parent?.childNodes[index], document.body)
    if (!(element instanceof HTMLElement) || element.localName !== 'guoling-native'
      || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const style = getComputedStyle(element)
    const inset = (side: string) => parseFloat(style.getPropertyValue('padding-' + side)) + parseFloat(style.getPropertyValue('border-' + side + '-width'))
    const contentSize = (size: string, padding: number) => parseFloat(size) - (style.boxSizing === 'border-box' ? padding : 0)
    const width = contentSize(style.width, inset('left') + inset('right')), vertical = inset('top') + inset('bottom')
    const height = contentSize(style.height, vertical)
    if (!(width > 0 && height >= 0)) continue
    const options = data.options as { id: string; text: string; feedback?: string }[], correct = data.correctOptionIds as string[]
    const label = String(data.prompt || options[0]!.text).slice(0, 48)
    const host = document.createElement('div')
    host.style.cssText = 'all:initial!important;position:fixed!important;visibility:hidden!important;pointer-events:none!important'
    const root = host.attachShadow({ mode: 'closed' }).appendChild(document.createElement('div'))
    root.style.cssText = `width:${width}px;height:${height}px`
    const paint = Object.fromEntries(Array.from(style, key => [key, style.getPropertyValue(key)]))
    const inspect = (name: string, optionIds?: string[]) => {
      const state = new Map()
      if (optionIds) state.set('component:q:choice', { optionIds, submitted: true })
      const view = builtin.mount({ root, instance: { id: 'q', data, style: paint },
        scope: { state, isActive: () => true, cleanup() {} } })
      const panel = root.querySelector<HTMLElement>('.teaching-interaction')!
      // The runtime sizes the whole group, including reset, and an empty
      // feedback region occupies no space. Measure its final layout directly.
      const required = panel.scrollHeight
      const result = { name, required, overflow: required > panel.clientHeight || panel.scrollTop > 0 }
      view.dispose()
      return result
    }
    const measure = () => {
      const initial = inspect('首屏')
      if (data.selectionMode === 'single' && options.some(option => option.feedback))
        return [initial, ...options.map((option, i) => inspect('选 ' + String.fromCharCode(65 + i) + ' 后', [option.id]))]
      const all = options.map(option => option.id)
      if (!data.graded) return [initial, inspect('提交后', data.selectionMode === 'multiple' ? all : [all[0]!])]
      const wrong = data.selectionMode === 'multiple'
        ? all.length === correct.length ? all.slice(1) : all
        : [all.find(id => !correct.includes(id))!]
      return [initial, inspect('答错后', wrong), inspect('答对后', correct)]
    }
    document.documentElement.append(host)
    let states
    try { states = measure() } finally { host.remove() }
    const box = element.getBoundingClientRect()
    const outside = (rect: DOMRect) => rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1
    if (outside(box)) diagnostics.push({ level: 'warning', code: 'html-choice-outside-viewport', sourcePath,
      message: `原生题「${label}」超出 ${innerWidth}×${innerHeight} 画面，实测 x=${Math.round(box.left)}–${Math.round(box.right)}、y=${Math.round(box.top)}–${Math.round(box.bottom)} px。请将题框放回画面内。` })
    const overflowing = states.filter(state => state.overflow)
    if (!overflowing.length) continue
    const required = Math.max(...overflowing.map(state => state.required))
    // A min-height is a lower bound. Let CSS place an intrinsic-size child in
    // otherwise empty space. Keep fixed heights and adjacent objects intact.
    const typed = (element as HTMLElement & { computedStyleMap?(): { get(name: string): unknown } }).computedStyleMap?.()
    if (!outside(box) && String(typed?.get('height')) === 'auto' && !element.shadowRoot
      && ![...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) {
      const parent = element.parentElement!
      const neighbors = [parent, ...parent.children].filter(node => node !== element).map(node => [node, node.getBoundingClientRect()] as const)
      const shadow = element.attachShadow({ mode: 'closed' })
      const spacer = shadow.appendChild(document.createElement('div'))
      spacer.style.height = required + 'px'
      const fitted = element.getBoundingClientRect()
      const bounds = parent.getBoundingClientRect()
      if (!outside(fitted) && fitted.width === box.width && contentSize(style.height, vertical) >= required
        && fitted.top >= bounds.top && fitted.bottom <= bounds.bottom
        && neighbors.every(([node, before]) => {
          const after = node.getBoundingClientRect()
          return before.x === after.x && before.y === after.y && before.width === after.width && before.height === after.height
            && (node === parent || after.left >= fitted.right || after.top >= fitted.bottom || after.bottom <= fitted.top || after.right <= fitted.left)
        })) continue
      shadow.replaceChildren(document.createElement('slot'))
    }
    const list = overflowing.map(state => state.name + '需 ' + state.required + 'px').join('、')
    diagnostics.push({ level: 'warning', code: 'html-choice-content-overflow', sourcePath,
      message: `原生题「${label}」可用高度 ${Math.round(height)}px，${list}，需在题内滚动。请给题框本身至少 ${Math.ceil(required + vertical)}px 总高，或调整内容与字号。题框外留白不用于显示反馈。` })
  }
  return diagnostics
}
