import type { MenuRoute } from './htmlMenuRoutes'

/** Serialized into a shared menu's frame. Keep the live application's own
 * menu and back stack, including the opening screen before any selection. */
export function sharedMenuControl(menu: MenuRoute[], notify: () => void,
  keys?: readonly (string|undefined)[] | Record<number,string>) {
  const markers = ['data-route', 'data-page', 'data-screen', 'data-view']
  const selector = markers.map(name => '[' + name + ']').join(',')
  const visible = (node: Element) => !node.closest('[hidden],[inert],[aria-hidden=true]') &&
    node.checkVisibility?.({ checkVisibilityCSS: true }) !== false
  const controls = (scope: ParentNode) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
    .filter(node => !node.form && !node.closest('a,form,[role=tablist]') &&
      !node.matches('[onclick],[popovertarget]') && visible(node))
  const matches = (node: HTMLButtonElement, route: MenuRoute) => node.dataset[route.key] === route.value
  function discover() {
    const buttons = controls(document)
    const groups = []
    for (const route of menu) {
      if (route.home) continue
      const rows = buttons.filter(button => matches(button, route))
      // The button's own data-page can be the action, not the screen.
      const host = rows[0]?.parentElement?.closest(selector)
      const marker = host && markers.find(name => host.getAttribute(name))
      if (!host?.parentElement || !marker || rows.some(row => row.parentElement?.closest(selector) !== host)) continue
      const home = host.getAttribute(marker)!
      if (route.views.includes(home)) continue
      // Match the collection's own record key, independent of titles or
      // ordinal labels. A one-off command does not identify a collection.
      for (const field of Object.keys(rows[0].dataset)) {
        if (field === route.key || /^(glx|guoling)/i.test(field)) continue
        const ids = rows.map(row => row.dataset[field]!)
        // A copied group can expose just a subset of the original records.
        // Preserve native ordinals rather than compacting the selected rows.
        if (ids.some(id => !id) || new Set(ids).size !== ids.length ||
          keys && Object.entries(keys).some(([i,key]) => key && ids[Number(i)] !== key)) continue
        groups.push({ route, marker, home, parent: host.parentElement, field, ids })
        break
      }
    }
    return groups.length === 1 ? groups[0] : undefined
  }

  let group: ReturnType<typeof discover>
  let active: number | undefined, pending: number | undefined
  let turning = false
  const observer = new MutationObserver(sync)
  let watched: Element | undefined
  function mount() {
    group ??= discover()
    if (!group) return
    const { parent, marker } = group
    const host = Array.from(parent.children).find(node => node.hasAttribute(marker) && visible(node))
    // Observe only a screen replacement or a change to that screen's
    // marker. Timers, answers and effects inside the screen stay local.
    if (host && host !== watched) {
      observer.disconnect()
      observer.observe(parent, { childList: true })
      observer.observe(host, { attributeFilter: [marker, 'hidden', 'aria-hidden'] })
      watched = host
    }
    return host
  }
  function sync() {
    const host = mount()
    if (!group || !host) return
    const view = host.getAttribute(group.marker)!
    const previous = active
    if (view === group.home) active = undefined
    else if (pending !== undefined && group.route.views.includes(view)) {
      active = pending
      pending = undefined
    }
    if (!turning && active !== previous) notify()
    return host
  }
  // Read the chosen identity before an author handler replaces the menu.
  // A click alone is never a receipt. The expected screen must mount.
  document.addEventListener('click', event => {
    const node = event.target instanceof Element && event.target.closest('button')
    if (!node) return
    const host = mount()
    const index = group && host?.contains(node) && matches(node, group.route)
      ? group.ids.indexOf(node.dataset[group.field]!) : -1
    pending = index >= 0 ? index : undefined
  }, true)
  async function activate(button: HTMLButtonElement | undefined, check: () => boolean) {
    if (!button || button.matches(':disabled,[aria-disabled=true]') ||
      Array.from(document.querySelectorAll('dialog[open],[role=dialog][aria-modal=true]')).some(visible)) return false
    button.click()
    for (const ms of [0, 16, 32, 64, 128, 256, 256]) {
      if (ms) await new Promise<void>(resolve => setTimeout(resolve, ms))
      else await Promise.resolve()
      sync()
      if (check()) return true
    }
    return false
  }
  async function show(index: number, key?: string) {
    let host = sync()
    if (!group || !host || turning || !Number.isInteger(index) || !group.ids[index]) return false
    const { marker, home, route, ids, field } = group
    if (key !== undefined && key !== ids[index]) return false
    if (active === index) return true
    turning = true
    try {
      if (host.getAttribute(marker) !== home) {
        const guard = Reflect.get(window, Symbol.for('guoling.menuGuard.' + route.key + ':' + route.value))
        if (typeof guard === 'function' && guard() === false) return false
        const back = menu.filter(item => item.views.length === 1 && item.views[0] === home)
        const button = controls(host).find(node => back.some(item => matches(node, item)))
        if (!await activate(button, () => mount()?.getAttribute(marker) === home)) return false
        host = mount()
        if (!host) return false
      }
      const rows = controls(host).filter(node => matches(node, route) && node.dataset[field] === ids[index])
      return rows.length === 1 && await activate(rows[0], () => active === index)
    } finally {
      pending = undefined
      turning = false
    }
  }
  return { current: () => active, show }
}
