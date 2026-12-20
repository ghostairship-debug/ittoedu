import type { ComponentAuthorBinding, ComponentAuthorRouteStep } from '../../shared/contracts/component-platform/runtime'
import type { AuthorScenePart } from '../../components/web/authoringLocation'

export interface ObservedProgramText { path: number[]; text: string; heading: boolean; control: boolean; elementPath: number[]; textIndex: number }
type ObservedStep = ComponentAuthorRouteStep & { key?: string }
export interface ObservedProgramState {
  steps: ObservedStep[]
  texts: ObservedProgramText[]
  anchors: NonNullable<ComponentAuthorBinding['context']>
  completion?: boolean
  preview: AuthorScenePart[]
}
export interface ObservedProgram {
  initialChoice?: boolean
  reset: ComponentAuthorRouteStep
  states: ObservedProgramState[]
}

// Serialized into the isolated document. It owns neither editor APIs nor a
// player instance. All clicks, including reset discovery, happen in this copy.
export function observeProgram(nonce: string) {
  const before = new Set(document.querySelectorAll('button'))
  let error = false
  window.addEventListener('error', () => { error = true })
  const pathOf = (node: Node) => {
    const path: number[] = []
    while (node !== document.body) {
      const parent = node.parentNode!
      path.unshift(Array.prototype.indexOf.call(parent.childNodes, node))
      node = parent
    }
    return path
  }
  const at = (path: number[]) => path.reduce<Node | undefined>((node, index) => node?.childNodes[index], document.body)
  const visible = (element: Element) => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
  const textsIn = (root: HTMLElement) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const texts: ObservedProgramText[] = []
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      const parent = child.parentElement!, text = child.textContent ?? ''
      if (!text.trim() || parent.closest('script,style,noscript,template,[role="status"],[aria-hidden="true"]') || !visible(parent)) continue
      const elementPath: number[] = []
      for (let element = parent; element !== document.body; element = element.parentElement!)
        elementPath.unshift(Array.prototype.indexOf.call(element.parentElement!.children, element))
      const textIndex = [...parent.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).indexOf(child as Text)
      texts.push({ path: pathOf(child), text, elementPath, textIndex, heading: !!parent.closest('h1,h2,h3,h4,h5,h6,strong,[role="heading"]'), control: !!parent.closest('button') })
    }
    return texts
  }
  const buttons = () => [...document.querySelectorAll('button')].filter(b => !b.disabled && !b.form && visible(b))
  // A text readout may switch from plain text to nested markup. Keep its
  // original complete value, so a single anchor works for both renderings.
  const anchorsOf = (texts: ObservedProgramText[]): ObservedProgramState['anchors'] => {
    const anchors = new Set<Element>()
    for (const text of texts) {
      const parent = at(text.path)?.parentElement
      if (!parent || text.control) continue
      anchors.add(parent)
      const region = parent.closest('[id]')
      if (region) anchors.add(region)
    }
    return [...anchors].flatMap(element => {
      if (element === document.body || element.querySelector('button,script,style')) return []
      const path: ComponentAuthorBinding['path'] = []
      for (let current = element; current !== document.documentElement; current = current.parentElement!) {
        const siblings = [...current.parentElement!.children]
        const tag = current.localName, id = current.id
        path.unshift({ tag, index: siblings.indexOf(current), ...(id ? { attributes: { id } } : {}) })
      }
      return [{ path, value: element.textContent ?? '' }]
    })
  }
  const stepOf = (button: HTMLButtonElement): ObservedStep => {
    const field = textsIn(button)[0]
    // A direct callback such as () => select('blue') names its own branch.
    // Do not persist code, visible copy or the DOM ordinal as a branch key.
    const call = button.onclick && /^\s*\(\s*\)\s*=>\s*[\w$]+\(\s*(['"])([\w.-]+)\1\s*\)\s*;?\s*$/.exec(button.onclick.toString())
    const key = button.dataset.key || button.dataset.id || button.id || call?.[2]
    return { path: pathOf(button), label: field?.text.trim() ?? '', labelPath: field?.path, key }
  }
  const click = (step: ComponentAuthorRouteStep) => {
    const button = at(step.path)
    if (!(button instanceof HTMLButtonElement) || !button.isConnected || button.form || button.disabled || !visible(button)
      || !step.label || stepOf(button).label !== step.label) return false
    button.click()
    return !error
  }
  const inspect = (): ObservedProgram | undefined => {
    // Discover peer choices as a group. A lone hint, restart or back button
    // does not become a story branch just because it is clickable.
    const initial = buttons(), groups = new Map<HTMLElement, HTMLButtonElement[]>()
    for (const button of initial) {
      const box = button.parentElement!, group = groups.get(box) ?? []
      group.push(button); groups.set(box, group)
    }
    const peers = [...groups.values()].filter(group => group.length >= 2 && group.length <= 8 && group.every(b =>
      !before.has(b) || b.id || b.hasAttribute('data-key') || b.className && b.className === group[0]!.className))
    if (peers.length !== 1) return
    const choices = peers[0]!, groupPath = pathOf(choices[0]!.parentElement!)
    const remaining = initial.filter(button => !choices.includes(button))
    if (remaining.length > 8) return
    // An exclusive group can return through the option that was initially
    // active. Require the actual selection and the display to come back.
    const selection = remaining.length ? undefined : (['aria-pressed', 'aria-selected'] as const).find(name =>
      choices.every(b => ['true', 'false'].includes(b.getAttribute(name) ?? ''))
      && choices.filter(b => b.getAttribute(name) === 'true').length === 1)
    if (!remaining.length && !selection) return
    const openingChoice = selection && choices.find(b => b.getAttribute(selection) === 'true')
    const next = () => {
      const box = at(groupPath)
      return buttons().filter(b => b.parentElement === box)
    }
    const signature = (texts: ObservedProgramText[]) => JSON.stringify(texts.map(t => [t.path, t.text]))
    const opening = textsIn(document.body), baseline = signature(opening)
    const first = choices.map(stepOf), identity = JSON.stringify(first)
    const restored = () => signature(textsIn(document.body)) === baseline && JSON.stringify(next().map(stepOf)) === identity
      && (!selection || next().every(b => b.getAttribute(selection) === String(b === openingChoice)))
    // Only the isolated document receives choices. Remember which parts its
    // handlers actually redraw, including initially empty or hidden feedback.
    // Paths are relative to the stable opening, never to a recreated button.
    const paths = new Map(Array.from(document.body.querySelectorAll('*'), el => [el, pathOf(el)] as const))
    const observer = new MutationObserver(() => {})
    observer.observe(document.body, { attributes: true, childList: true, subtree: true })
    const views: Node[] = []
    const states: ObservedProgramState[] = []
    const remember = (steps: ObservedStep[], texts: ObservedProgramText[], completion?: boolean) => {
      states.push({ steps, texts, completion, anchors: anchorsOf(texts), preview: [] })
      views.push(document.body.cloneNode(true))
    }
    remember([], opening)
    // A candidate must restore the observed opening from a changed state, and
    // from every subsequent destination. Status announcements are transient.
    if (!first.some(step => click(step) && !restored())) return
    const reset = (openingChoice ? [openingChoice] : remaining).map(stepOf).find(step => click(step) && restored())
    if (!reset) return
    const queue = first.map(step => [step])
    let persistent = true
    for (let probes = 0; queue.length && probes < 24; probes++) {
      const steps = queue.shift()!
      if (!steps.every(click)) return
      const texts = textsIn(document.body), options = next(), actions = options.map(stepOf)
      // A fixed palette reopens its cards. Test the combined visit once, not
      // every ordering of read flags. Recreated choice groups can branch again.
      const fixed = options.every((button, i) => button === choices[i]) && JSON.stringify(actions) === identity
      if (selection && (!fixed || options.some(b => b.getAttribute(selection) !== String(b === at(steps[0]!.path))))) return
      if (steps.length === 1 && !fixed) persistent = false
      if (signature(texts) !== baseline) {
        remember(steps, texts)
        if (!fixed && steps.length < 3 && actions.length <= 8) for (const action of actions) queue.push([...steps, action])
      }
      if (!click(reset) || !restored()) return
    }
    if (!selection && persistent && first.every(click)) {
      const texts = textsIn(document.body)
      const known = new Set(states.flatMap(s => s.texts.map(t => t.path.join('/'))))
      if (texts.some(t => !t.control && !known.has(t.path.join('/')))) remember(first, texts, true)
      if (!click(reset) || !restored()) return
    }
    if (error || states.length < 2) return
    const changed = new Map<Element, Set<string>>()
    for (const record of observer.takeRecords()) {
      const el = record.target as Element
      if (el === document.body) return
      if (!paths.has(el)) continue
      const fields = changed.get(el) ?? new Set<string>()
      fields.add(record.attributeName ?? 'children')
      changed.set(el, fields)
    }
    observer.disconnect()
    for (const [el, fields] of changed) {
      let parent = el.parentElement
      while (parent && !changed.get(parent)?.has('children')) parent = parent.parentElement
      if (parent || !el.isConnected) continue
      const path = paths.get(el)!
      for (const [i, state] of states.entries()) {
        const node = path.reduce<Node | undefined>((n, index) => n?.childNodes[index], views[i])
        if (!(node instanceof HTMLElement) || node.localName !== el.localName || node.id !== el.id) return
        const part: AuthorScenePart = { path, tag: node.localName, id: node.id }
        if (fields.has('children')) part.children = node.innerHTML
        if (fields.has('aria-pressed')) part.pressed = node.getAttribute('aria-pressed')
        if (fields.has('aria-selected')) part.selected = node.getAttribute('aria-selected')
        if (fields.has('class')) part.className = node.getAttribute('class')
        if (fields.has('disabled')) part.disabled = node.hasAttribute('disabled')
        if (fields.has('hidden')) part.hidden = node.getAttribute('hidden')
        if (fields.has('style')) part.transform = node.style.transform
        state.preview.push(part)
      }
    }
    return { reset, states, initialChoice: !!openingChoice }
  }
  window.addEventListener('DOMContentLoaded', () => {
    let result: ObservedProgram | undefined
    try { result = inspect() } finally { parent.postMessage({ nonce, result }, '*') }
  }, { once: true })
}
