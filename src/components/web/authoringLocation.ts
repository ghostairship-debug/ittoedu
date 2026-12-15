import type { ComponentAuthorBinding, ComponentAuthorLocation, ComponentAuthorRoute } from '../../shared/contracts/component-platform/runtime'
import type { createDomAuthoring } from './authoringDom'

// Only the local program analyzer issues a route. A serialized project, DOM
// report, or stale directory entry cannot authorize a sequence of actions.
type TextContext = { path: number[]; text: string; context: NonNullable<ComponentAuthorBinding['context']> }
type AuthorPlan = ComponentAuthorRoute & { fields?: TextContext[] }
const routes = new WeakMap<ComponentAuthorRoute, { html: string; plan: AuthorPlan }>()
export function verifiedAuthorRoute<T extends ComponentAuthorRoute>(html: string, route: T, fields?: TextContext[]): T {
  const { reset, steps, expected } = route
  routes.set(route, { html, plan: structuredClone({ reset, steps, expected, ...(fields?.length ? { fields } : {}) }) })
  return route
}

export function authorRouteForSource(html: string | undefined, route: ComponentAuthorRoute) {
  const entry = routes.get(route)
  return entry && entry.html === html ? entry.plan : undefined
}

/** Serialized into the live editor realm. The original program owns its back
 * stack and rendering. No source HTML, substitute DOM or reader state is written. */
export async function revealWebAuthorLocation(location: ComponentAuthorLocation, dom: ReturnType<typeof createDomAuthoring>,
  activate: (button: HTMLButtonElement) => void): Promise<boolean> {
  const normalize = (text?: string | null) => text?.replace(/\s+/g, ' ').trim()
  const at = (path: number[]) => path.reduce<Node | undefined>((node, index) => node?.childNodes[index], document.body)
  const matches = (node: Node, text: string) => normalize(node.textContent) === normalize(text)
    || normalize(dom.describe(node)?.record.binding.baseline) === normalize(text)
  const elementOf = (node?: Node) => node instanceof Element ? node : node?.parentElement
  const { route, authorKey, elementId, tag, index, text } = location
  let destination: Element | null | undefined
  if (route) {
    for (const step of [route.reset, ...route.steps]) {
      const button = at(step.path)
      if (!(button instanceof HTMLButtonElement) || button.disabled || button.form) return false
      const label = step.labelPath ? at(step.labelPath) : dom.targets(button).find(node =>
        node.nodeType === Node.TEXT_NODE && !node.parentElement?.closest('[aria-hidden="true"]'))
      if (!label || !button.contains(label) || !matches(label, step.label)) return false
      activate(button)
    }
    dom.refresh()
    const expected = at(route.expected.path)
    if (!expected || !matches(expected, route.expected.text)) return false
    for (const field of (route as AuthorPlan).fields ?? []) {
      const node = at(field.path)
      if (node?.nodeType === Node.TEXT_NODE) dom.bindTextContext(node, field.text, field.context)
    }
    destination = elementOf(expected)
  }
  if (authorKey) {
    const node = dom.withReadScope(() => dom.targets().find(candidate => dom.describe(candidate)?.authorKey === authorKey))
    destination = elementOf(node)
  } else if (elementId) {
    destination = document.getElementById(elementId)
  } else if (tag) {
    const elements = [...document.getElementsByTagName(tag)]
    const indexed = index === undefined ? undefined : elements[index]
    const headingMatches = (element: Element) => {
      if (normalize(element.textContent) === normalize(text)) return true
      // Section titles omit decorations. A renamed heading may still be
      // addressed by the source text of the runs covered by author records.
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let visible = '', original = ''
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (!parent || parent.closest('script,style,template,[hidden],[aria-hidden="true"]') || parent.style.display === 'none') continue
        visible += node.textContent
        original += dom.describe(node)?.record.binding.baseline ?? node.textContent
      }
      return normalize(visible) === normalize(text) || normalize(original) === normalize(text)
    }
    if (!text || indexed && headingMatches(indexed)) destination = indexed
    else {
      const candidates = dom.withReadScope(() => elements.filter(headingMatches))
      destination = candidates.length === 1 ? candidates[0] : undefined
    }
  } else if (text) {
    const nodes = dom.withReadScope(() => dom.targets().filter(node => node.nodeType === Node.TEXT_NODE && matches(node, text)))
    destination = nodes.length === 1 ? elementOf(nodes[0]) : undefined
  }
  if (!destination?.getClientRects().length) return false
  destination.scrollIntoView({ behavior: 'instant', block: tag && /^h[1-6]$/i.test(tag) ? 'start' : 'center', inline: 'nearest' })
  // A newly displayed ending can start at opacity zero. Observe it after its
  // finite entrance so selection has the painted bounds, even on a fixed page.
  if (route && destination.getAnimations && !dom.visible(destination)) {
    const effects = destination.getAnimations().filter(animation => animation.playState === 'running'
      && Number.isFinite(animation.effect?.getComputedTiming().endTime))
    if (effects.length) await Promise.allSettled(effects.map(animation => animation.finished))
  }
  return destination.isConnected
}
