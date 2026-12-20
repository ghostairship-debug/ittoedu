import type { ComponentAuthorBinding, ComponentAuthorLocation, ComponentAuthorRoute } from '../../shared/contracts/component-platform/runtime'
import type { createDomAuthoring } from './authoringDom'

// Only the local program analyzer issues a route. A serialized project, DOM
// report, or stale directory entry cannot supply a scene preview.
type TextContext = { path: number[]; text: string; context: NonNullable<ComponentAuthorBinding['context']> }
export interface AuthorScenePart {
  path: number[]
  tag: string
  id: string
  children?: string
  className?: string | null
  pressed?: string | null
  selected?: string | null
  disabled?: boolean
  hidden?: string | null
  transform?: string
}
type AuthorPlan = ComponentAuthorRoute & { fields?: TextContext[]; preview: AuthorScenePart[] }
const routes = new WeakMap<ComponentAuthorRoute, { html: string; plan: AuthorPlan }>()
export function verifiedAuthorRoute<T extends ComponentAuthorRoute>(html: string, route: T, preview: AuthorScenePart[], fields?: TextContext[]): T {
  const { reset, steps, expected } = route
  routes.set(route, { html, plan: structuredClone({ reset, steps, expected, preview, ...(fields?.length ? { fields } : {}) }) })
  return route
}

export function authorRouteForSource(html: string | undefined, route: ComponentAuthorRoute) {
  const entry = routes.get(route)
  return entry && entry.html === html ? entry.plan : undefined
}

/** Serialized into the live editor realm. Preview only the display fields
 * observed in the disposable copy. Retain the actual nodes and their event
 * handlers for playback, without touching the program's answers or history. */
export async function revealWebAuthorLocation(location: ComponentAuthorLocation, dom: ReturnType<typeof createDomAuthoring>,
  scene: { restore?: () => void }): Promise<boolean> {
  const normalize = (text?: string | null) => text?.replace(/\s+/g, ' ').trim()
  const at = (path: number[]) => path.reduce<Node | undefined>((node, index) => node?.childNodes[index], document.body)
  const matches = (node: Node, text: string) => normalize(node.textContent) === normalize(text)
    || normalize(dom.describe(node)?.record.binding.baseline) === normalize(text)
  const elementOf = (node?: Node) => node instanceof Element ? node : node?.parentElement
  const { route, authorKey, elementId, tag, index, text } = location
  let destination: Element | null | undefined
  if (route) {
    const { preview, fields } = route as AuthorPlan
    if (!preview?.length) return false
    scene.restore?.()
    const changes: (() => void)[] = [], undo: (() => void)[] = []
    for (const part of preview) {
      const el = at(part.path)
      if (!(el instanceof HTMLElement) || el.localName !== part.tag || el.id !== part.id) return false
      if (part.children !== undefined) {
        if (el.matches('script,style,template,noscript')) return false
        // Dynamic markup is display data. A template is inert until adopted.
        // Do not mount active elements or resource references from the probe.
        const fragment = document.createElement('template')
        fragment.innerHTML = part.children
        for (const child of fragment.content.querySelectorAll('*')) {
          if (!/^(?:button|div|span|small|strong|em|b|i|p|h[1-6]|br|li|ul|ol|mark|sup|sub)$/.test(child.localName)) return false
          for (const { name, value } of child.attributes) {
            if (name === 'style' ? /[\\()@]/.test(value) : !/^(?:id$|class$|hidden$|disabled$|role$|type$|title$|lang$|aria-|data-)/.test(name)) return false
          }
        }
        const children = [...el.childNodes]
        changes.push(() => el.replaceChildren(fragment.content))
        undo.push(() => el.replaceChildren(...children))
      }
      for (const [name, value] of [['class', part.className], ['hidden', part.hidden], ['disabled', part.disabled],
        ['aria-pressed', part.pressed], ['aria-selected', part.selected]] as const) {
        if (value === undefined) continue
        const original = el.getAttribute(name)
        const set = (v: string | null | boolean) => v === null || v === false ? el.removeAttribute(name) : el.setAttribute(name, v === true ? '' : v)
        changes.push(() => set(value))
        undo.push(() => set(original))
      }
      if (part.transform !== undefined) {
        const original = el.style.transform
        changes.push(() => { el.style.transform = part.transform! })
        undo.push(() => { el.style.transform = original })
      }
    }
    const { scrollX, scrollY } = window
    scene.restore = () => {
      scene.restore = undefined
      for (const restore of undo) restore()
      dom.refresh()
      if (window.scrollX !== scrollX || window.scrollY !== scrollY)
        window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' })
    }
    for (const apply of changes) apply()
    dom.refresh()
    const expected = at(route.expected.path)
    if (!expected || !matches(expected, route.expected.text)) { scene.restore(); return false }
    for (const field of fields ?? []) {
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
  if (!destination?.getClientRects().length) { if (route) scene.restore?.(); return false }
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
