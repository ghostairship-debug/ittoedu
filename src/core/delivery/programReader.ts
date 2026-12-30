import type { ProjectData } from '../v2/guolingProject'

type PageView = NonNullable<ProjectData['deck']['pages'][number]['view']>
type Step = PageView & { id: string }
type Session = {
  steps: Map<number, string>
  frame?: HTMLIFrameElement
  pending?: Promise<string | false>
  entered?: boolean
}
type ViewBridge = {
  current(): number | undefined
  show(index: number, key?: string, relative?: 1 | -1): Promise<boolean>
}

// Serialized into the offline reader. A session owns a browsing context,
// while a page owns its layers, camera, exits and position in the book.
export function programReader(pages: HTMLElement[], entries: Step[],
  load: (frame: HTMLIFrameElement) => Promise<boolean>,
  active: () => HTMLElement | undefined,
  follow: (id: string, arrived: boolean) => boolean | Promise<boolean>,
  allowed?: (id: string) => boolean,
) {
  const byId = new Map(entries.map(item => [item.id, item]))
  const groups = new Map<string, Session>()
  for (const step of entries) {
    let group = groups.get(step.group)
    if (!group) groups.set(step.group, group = { steps: new Map() })
    group.steps.set(step.index, step.id)
  }
  const bridge = (frame: HTMLIFrameElement) =>
    (frame.contentWindow as unknown as Record<symbol,ViewBridge> | null)?.[Symbol.for('guoling.pages')]
  function original(page: HTMLElement) {
    return page.querySelector<HTMLTemplateElement>(':scope > template[data-frame]')
  }
  function ensure(page: HTMLElement, group: Session) {
    if (!group.frame) {
      const slot = original(page)!
      const frame = slot.content.querySelector('iframe')!
      slot.replaceWith(frame)
      group.frame = frame
    }
    return group.frame
  }
  async function prepare(page: HTMLElement, turn: 1 | -1 | undefined, current: () => boolean, opening?: 'entry' | 'program') {
    const step = byId.get(page.dataset.page!)!
    const group = groups.get(step.group)!
    const frame = ensure(page, group)
    const previous = group.pending
    // Let an accepted switch settle before starting the next one. Replaying a
    // click after a cancellation can otherwise create two answers or timers.
    const request = group.pending = (async (): Promise<string | false> => {
      if (previous) await previous.catch(() => false)
      if (!current() || !await load(frame) || !current()) return false
      const pageApi = bridge(frame)
      const before = pageApi?.current()
      // A program can reopen its own saved scene before it emits any change.
      // Adopt that position once, without playing a turn or adding a history item.
      if (opening) {
        if (before === undefined || before === 0) return step.id
        const resumed = group.steps.get(before)
        if (resumed && opening === 'program') {
          group.entered = true
          return resumed
        }
      }
      if (!pageApi) return false
      // At startup zero can mean the opening cover. After a successful turn
      // zero is a real scene too; entering it again may reset an activity.
      if (before === step.index && (step.index || group.entered)) return step.id
      const relative = turn && before !== undefined && before + turn === step.index ? turn : undefined
      const ok = await pageApi.show(step.index, step.key, relative)
      if (ok) {
        group.entered = true
        return step.id
      }
      // A relative button can follow the actual story trail or jump to a
      // verdict. Adopt that observed destination without replaying the click.
      if (relative && before !== undefined && current()) {
        const after = pageApi.current()
        if (after !== undefined && after !== before) {
          const reached = group.steps.get(after)
          if (reached && (!allowed || allowed(reached))) {
            group.entered = true
            return reached
          }
          await pageApi.show(before)
        }
      }
      return false
    })()
    try { return await request }
    finally { if (group.pending === request) group.pending = undefined }
  }
  function activate(page: HTMLElement) {
    const step = byId.get(page.dataset.page!)
    if (!step) return page
    const frame = ensure(page, groups.get(step.group)!)
    const owner = frame.parentElement!
    if (page === owner) return page
    const placeholder = original(page)
    placeholder?.remove()
    const target = page as HTMLElement & { moveBefore?(node: Node, anchor: Node | null): void }
    if (target.moveBefore) {
      target.moveBefore(frame, target.firstChild)
      return page
    }
    // Reparenting an iframe with appendChild restarts its scripts. On older
    // engines keep it stationary and exchange the two page envelopes.
    const a = pages.indexOf(owner), b = pages.indexOf(page)
    const old = [...owner.children].filter(el => el !== frame)
    owner.append(...page.children)
    page.append(...old)
    for (const name of new Set([...owner.getAttributeNames(), ...page.getAttributeNames()])) {
      const was = owner.getAttribute(name), next = page.getAttribute(name)
      if (next === null) owner.removeAttribute(name)
      else owner.setAttribute(name, next)
      if (was === null) page.removeAttribute(name)
      else page.setAttribute(name, was)
    }
    pages[a] = page
    pages[b] = owner
    return owner
  }
  // Native actions report the new position only once the authored guard
  // allowed the turn. Explicit destinations stay local. A relative turn
  // visits an interposed GLX page before returning to the advanced program.
  window.addEventListener('message', async event => {
    const page = active(), message = event.data
    if (!page || message?.type !== 'glx.view.changed') return
    const step = byId.get(page.dataset.page!)
    if (!step) return
    const group = groups.get(step.group)!
    if (group.pending || !group.frame || group.frame.contentWindow !== event.source) return
    const api = bridge(group.frame)
    if (!api || api.current() !== message.index) return
    group.entered = true
    const index = message.index ?? (step.kind === 'menu' ? 0 : undefined)
    const direct = group.steps.get(index)
    if (!direct || direct === step.id) return
    const offset = message.relative
    const adjacent = (offset === 1 || offset === -1) && pages[pages.indexOf(page) + offset]?.dataset.page
    const id = adjacent && byId.get(adjacent)?.group !== step.group ? adjacent : direct
    if (!await follow(id, id === direct) && active() === page && !group.pending && api.current() === message.index)
      await api.show(step.index, step.key)
  })
  function origin(id: string) { return groups.get(byId.get(id)!.group)!.steps.get(0) }
  function frame(page: HTMLElement) {
    const group = byId.get(page.dataset.page!)?.group
    return group ? groups.get(group)?.frame : undefined
  }
  return { has: (id: string) => byId.has(id), prepare, activate, origin, frame }
}
