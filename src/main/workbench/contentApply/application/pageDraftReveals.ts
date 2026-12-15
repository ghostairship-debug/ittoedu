import type { ComponentEdit, ComponentInstance, ComponentPresentationState, ComponentSurface } from '../../../../shared/contracts/component-platform'
import { equalComponentValue } from '../../../../shared/componentValue'
import { pageFromHtml } from '../../../../shared/html/presentationScriptPages'
import type { ContentApplyDiagnostic, ContentChangeRequest } from './types'

/** A coupled layout (e.g. a viewport grid) must stay in its original document.
 * States change only inherited CSS variables. One copy of the source remains editable on the master. */
function webRevealStates(instances: ComponentInstance[], reveals: NonNullable<ContentChangeRequest['reveals']>,
  createId: () => string): ComponentPresentationState[] | undefined {
  const matches = instances.flatMap(instance => {
    const data = instance.data
    if (!['guoling.web', 'guoling.html-program'].includes(instance.definitionId) || instance.implementationOverride || !data
      || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string' || !data.html.includes('data-guoling-reveal')) return []
    const groups = pageFromHtml(data.html, instance.name ?? '步骤', 0, 1, [], 'inline').reveals
    return equalComponentValue(groups, reveals) ? [{ instance, data }] : []
  })
  if (matches.length !== 1) return
  const { instance, data } = matches[0]!
  const names = reveals.map((_, index) => '--guoling-reveal-' + (index + 1))
  const rules = reveals.map(({ title }, index) => {
    const escaped = title.replace(/["\\<>\r\n\f]/g, char => '\\' + char.charCodeAt(0).toString(16) + ' ')
    return '[data-guoling-reveal="' + escaped + '"]{visibility:var(' + names[index] + ',var(--guoling-reveal-preview,hidden))!important}'
  })
  data.css = [data.css, ...rules].filter(Boolean).join('\n')
  return reveals.map(({ title }, index) => ({
    id: createId(), title, overrides: { [instance.id]: { style: { ...instance.style,
      ...Object.fromEntries(names.map((name, step) => [name, step <= index ? 'visible' : 'hidden'])) } } },
  }))
}

/** Resolve labels on the newly allocated draft while it still belongs to this one page. */
export function pageDraftRevealEdits(surface: Readonly<ComponentSurface> | undefined, instances: ComponentInstance[],
  reveals: NonNullable<ContentChangeRequest['reveals']>, createId: () => string, diagnostics: ContentApplyDiagnostic[]): ComponentEdit[] {
  const unresolved = (message: string): ComponentEdit[] => {
    diagnostics.push({ level: 'error', code: 'page-reveal-unresolved', message, repairable: true })
    return []
  }
  if (surface?.kind !== 'slide') return unresolved('逐步揭示需要 Slide 页面。')

  const named = new Map<string, ComponentInstance[]>()
  const parents = new Map<string, ComponentInstance>()
  for (const instance of instances) {
    if (instance.name) {
      const matches = named.get(instance.name) ?? []
      matches.push(instance)
      named.set(instance.name, matches)
    }
    for (const id of instance.childIds ?? []) parents.set(id, instance)
  }
  const firstStep = new Map<string, number>()
  const problems: string[] = []
  for (const [index, step] of reveals.entries()) {
    if (!step.title || !step.show.length) problems.push(`第 ${index + 1} 步需要状态名称和要显示的对象名`)
    for (const label of new Set(step.show)) {
      const matches = named.get(label) ?? []
      if (matches.length !== 1) problems.push(`“${step.title}”的“${label}”${matches.length ? '对应多个对象' : '没有对应的独立对象'}`)
      else if (!firstStep.has(matches[0]!.id)) firstStep.set(matches[0]!.id, index)
    }
  }
  for (const [id, index] of firstStep) {
    for (let parent = parents.get(id); parent; parent = parents.get(parent.id)) {
      const parentStep = firstStep.get(parent.id)
      if (parentStep !== undefined && parentStep > index) {
        problems.push(`“${reveals[index]!.title}”要显示的对象位于稍后才揭示的“${parent.name}”内`)
        break
      }
    }
  }
  // The base is step zero. Prefer independently addressable native objects.
  const states = problems.length ? webRevealStates(instances, reveals, createId) : reveals.map<ComponentPresentationState>((step, index) => ({
    id: createId(), title: step.title,
    overrides: Object.fromEntries([...firstStep].filter(([, first]) => first <= index).map(([id]) => [id, { visible: true }])),
  }))
  if (!states) return unresolved(`“${surface.title}”未创建逐步揭示：${problems.join('；')}。`)
  if (!problems.length) for (const instance of instances) if (firstStep.has(instance.id)) instance.visible = false
  return [{ type: 'surface.presentation.set', surfaceId: surface.id, presentation: { ...surface.presentation,
    states: [...surface.presentation?.states ?? [], ...states] } }]
}
