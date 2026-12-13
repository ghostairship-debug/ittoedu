import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import {
  componentSurface, isComponentVisibleAtSurface, resolveComponentPresentation,
  type ComponentInstance, type CourseProjectV10,
} from '../../../shared/contracts/component-platform/project'
import { navigationGuardHasSource } from '../../../shared/courseNavigationGuards'
import { MAX_VIEW_CHECK_STEPS } from '../../../shared/workbench/viewObservation'
import { viewCheckInputSchema, type ViewCheckInput } from '../../tools/ViewActionTools'
import { authoredChoiceExperienceCheck } from './choiceExperienceCheck'

type Check = { available: false } | { available: true; input: ViewCheckInput }
type NavigationCheck = { available: false } | { available: true; input: ViewCheckInput; mode: 'entry' | 'reveal' }
type PlaybackChecks = { reveal: NavigationCheck; choice: Check }
type Step = ViewCheckInput['steps'][number]
type Node = DefaultTreeAdapterTypes.ChildNode
type AuthorButton = { action: 'step.next' | 'step.previous'; label: string }

const click = (label: string, expect: Step['expect']): Step => ({ action: 'click', target: { label, role: 'button' }, expect })

function textContent(node: Node): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(textContent).join('') : ''
}

/** Only the explicit button declaration implemented by the native Web projection advances a step. */
function authorButtons(instance: ComponentInstance, project: CourseProjectV10): AuthorButton[] {
  const data = instance.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string'
    || !/data-guoling-nav/i.test(data.html)) return []
  const implementation = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
  if (implementation?.kind !== 'builtin' || !['guoling.web', 'guoling.html-program'].includes(implementation.key)) return []
  const buttons: AuthorButton[] = []
  const visit = (node: Node) => {
    if (!('tagName' in node)) return
    const attrs = Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value]))
    if (['template', 'noscript', 'a', 'form'].includes(node.tagName) || 'hidden' in attrs || 'inert' in attrs
      || attrs['aria-hidden'] === 'true') return
    const action = attrs['data-guoling-nav']
    if (node.tagName === 'button' && (action === 'step.next' || action === 'step.previous') && !('disabled' in attrs)
      && attrs['aria-disabled'] !== 'true' && !('onclick' in attrs) && !('formaction' in attrs)) {
      const label = (attrs['aria-label'] ?? attrs.title ?? textContent(node)).trim()
      if (label) buttons.push({ action, label })
    } else node.childNodes.forEach(visit)
  }
  parseFragment(data.html).childNodes.forEach(visit)
  return buttons
}

function visiblePageObjects(project: CourseProjectV10, surfaceId: string) {
  const objects: ComponentInstance[] = []
  const visit = (id: string) => {
    const instance = project.instances[id]
    if (!instance || !isComponentVisibleAtSurface(instance, surfaceId) || instance.playbackInitialVisibility === 'hidden') return
    objects.push(instance)
    if (!instance.container) instance.childIds?.forEach(visit)
  }
  project.instances[surfaceId]?.childIds?.forEach(visit)
  return objects
}

/** Suggestions describe the acknowledged author revision. Only view.check can establish an observed result. */
export function pagePlaybackChecks(project: CourseProjectV10, targets: readonly { surfaceId: string; path: string }[],
  selector?: string): PlaybackChecks {
  const suggestions: PlaybackChecks = { reveal: { available: false }, choice: { available: false } }
  const buttonCache = new WeakMap<ComponentInstance, AuthorButton[]>()
  const buttonFor = (objects: ComponentInstance[], action: AuthorButton['action']) => {
    const buttons = objects.flatMap(instance => {
      let result = buttonCache.get(instance)
      if (!result) { result = authorButtons(instance, project); buttonCache.set(instance, result) }
      return result
    }).filter(button => button.action === action)
    return buttons.length === 1 ? buttons[0]!.label : undefined
  }
  const check = (path: string, steps: Step[]): Check => {
    const parsed = viewCheckInputSchema.safeParse({ ...(selector ? { project: selector } : {}), path, purpose: 'diagnostic', steps })
    return parsed.success ? { available: true, input: parsed.data } : { available: false }
  }
  const guarded = (from: string, to: string) => project.logic?.navigationGuards.some(guard => guard.toSurfaceIds.includes(to) && navigationGuardHasSource(guard, from))
  for (const { surfaceId, path } of targets) {
    if (suggestions.reveal.available && suggestions.reveal.mode === 'reveal' && suggestions.choice.available) break
    const surface = componentSurface(project, surfaceId)
    const order = project.rootIds.indexOf(surfaceId)
    const destination = order >= 0 ? project.rootIds[order + 1] : undefined
    if (surface?.kind !== 'slide' || surface.presentation?.initialStateId) continue
    let objects = visiblePageObjects(project, surfaceId)
    const states = surface.presentation?.states ?? []
    const canAdvance = destination ? !guarded(surfaceId, destination) : order >= 0 && states.length > 0
    let button = canAdvance ? buttonFor(objects, 'step.next') : undefined
    if (destination && button && !states.length && !suggestions.reveal.available && surfaceId === (project.entry?.rootInstanceId ?? project.rootIds[0])) {
      const steps = [click(button, { locationId: destination })]
      const nextPage = componentSurface(project, destination)
      if (nextPage?.kind === 'slide' && !nextPage.presentation?.initialStateId && !guarded(destination, surfaceId)) {
        const back = buttonFor(visiblePageObjects(project, destination), 'step.previous')
        if (back) steps.push(click(back, { locationId: surfaceId }))
      }
      const entry = check(path, steps)
      if (entry.available) suggestions.reveal = { ...entry, mode: 'entry' }
    }
    if (!suggestions.choice.available) {
      const choices = objects.flatMap(instance => authoredChoiceExperienceCheck(instance, project.definitions[instance.definitionId]) ?? [])
      if (choices.length === 1) {
        const { incorrect, correct } = choices[0]!
        const feedback = (answer: typeof correct) => click(answer.label, { label: answer.feedback, role: 'status' })
        // With authored states, the first next click stays on this slide.
        const correctPath = [feedback(correct)]
        if (!states.length && button && destination) correctPath.push(click(button, { locationId: destination }))
        const both = incorrect && check(path, [feedback(incorrect), ...correctPath])
        suggestions.choice = both?.available ? both : check(path, correctPath)
      }
    }
    if (!button || !states.length || suggestions.reveal.available && suggestions.reveal.mode === 'reveal') continue
    if (states.length + (destination ? 1 : 0) > MAX_VIEW_CHECK_STEPS) continue
    const steps: Step[] = []
    for (const state of states) {
      const previouslyVisible = new Set(objects.map(object => object.id))
      objects = visiblePageObjects(resolveComponentPresentation(project, surfaceId, state.id), surfaceId)
      const revealsContent = objects.some(object => !previouslyVisible.has(object.id) && state.overrides[object.id]?.visible === true)
      if (!revealsContent || !button) break
      steps.push(click(button, { locationId: surfaceId, stateId: state.id }))
      button = buttonFor(objects, 'step.next')
    }
    if (steps.length !== states.length) continue
    if (destination) {
      if (!button) continue
      steps.push(click(button, { locationId: destination }))
    }
    const reveal = check(path, steps)
    if (reveal.available) suggestions.reveal = { ...reveal, mode: 'reveal' }
  }
  return suggestions
}
