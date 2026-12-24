export interface HtmlPanel {
  kind: 'tab' | 'segment' | 'heading'
  title: string
  active?: boolean
  disabled?: boolean
  context?: string
}

/** Serialized into the editor frame. Read the actual mounted view on demand,
 * including compiled or deferred markup. Nothing here changes the author DOM. */
export function htmlPanelNavigation(doc: Document, turns = panelTurns(doc)) {
  const { visible, confirmed, turn } = turns
  const label = (node: Element) => (node.getAttribute('aria-label')?.trim()
    || Array.from(node.childNodes, child => child.textContent).join(' ')).trim().replace(/\s+/g, ' ').slice(0, 100)
  const selected = (node: Element) => node.matches('[aria-selected=true],[aria-current]:not([aria-current=false])')
    || Array.from(node.classList).some(name => /^(?:is-)?(?:active|current|selected)$/i.test(name))
  function tabControl(group: Element, tab: HTMLElement) {
    if (!label(tab) || (tab instanceof HTMLButtonElement && tab.form && tab.type !== 'button')) return false
    const link = tab.closest('a[href]')
    if (link) {
      const href = link.getAttribute('href')!
      if (link !== tab || !href.startsWith('#') || !doc.getElementById(href.slice(1))
        || doc.querySelector('base[href],base[target]') || link.matches('[download],[target]')) return false
    }
    return group.matches('[role=tablist]') || tab.matches('[role=tab]')
      || Array.from(tab.classList).some(name => /(?:^|[-_])tab$/i.test(name))
  }
  const heading = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  type Entry = { node: HTMLElement; panel: HtmlPanel }

  function entries(tabsOnly = false): Entry[] {
    const rows: Entry[] = []
    const scope = Array.from(doc.querySelectorAll('dialog[open],[role=dialog][aria-modal=true]')).find(visible) ?? doc
    // An active answer, step or playback control isn't a tab. Require tab
    // semantics, one current item, and no form submission or external links.
    for (const group of scope.querySelectorAll('[role=tablist],nav,[role=navigation]')) {
      if (!visible(group)) continue
      const tabs = Array.from(group.querySelectorAll<HTMLElement>('[role=tab],button'))
        .filter(node => node.closest('[role=tablist],nav,[role=navigation]') === group && visible(node))
      if (tabs.length < 2 || tabs.filter(selected).length !== 1 || !tabs.every(tab => tabControl(group, tab))) continue
      for (const node of tabs) rows.push({ node, panel: {
        kind: 'tab', title: label(node), active: selected(node), disabled: node.matches(':disabled,[aria-disabled=true]'),
      } })
    }
    if (tabsOnly) return rows
    if (rows.length) {
      const context = rows.filter(row => row.panel.active).map(row => row.panel.title).join(' · ')
      // Go to a visible row by scrolling. Do not play, answer, or expand it.
      const segments = new Map<Element, HTMLElement[]>()
      for (const node of scope.querySelectorAll<HTMLElement>('article,li,[role=listitem]')) {
        if (!node.parentElement || node.closest('nav,[role=navigation],[role=tablist]') || !visible(node)) continue
        const siblings = segments.get(node.parentElement) ?? []
        siblings.push(node)
        segments.set(node.parentElement, siblings)
      }
      for (const group of segments.values()) {
        if (group.length < 2) continue
        for (const node of group) {
          const title = node.getAttribute('aria-label') || label(node.querySelector(heading)
            ?? node.querySelector('[aria-label]') ?? node)
          if (title) rows.push({ node, panel: { kind: 'segment', title, context } })
        }
      }
    } else {
      for (const node of scope.querySelectorAll<HTMLElement>(heading)) {
        if (visible(node) && label(node)) rows.push({ node, panel: { kind: 'heading', title: label(node) } })
      }
    }
    return rows
  }
  function read() { return entries().map(row => row.panel) }
  async function locate(index: number, panel: HtmlPanel) {
    const match = () => {
      const row = entries(panel.kind === 'tab')[index]
      return row && row.panel.kind === panel.kind && row.panel.title === panel.title &&
        row.panel.context === panel.context ? row : undefined
    }
    const row = match()
    if (!row) return false
    if (panel.kind !== 'tab') {
      row.node.scrollIntoView({ behavior: 'instant', block: panel.kind === 'segment' ? 'center' : 'start', inline: 'nearest' })
      return true
    }
    if (row.panel.active) return true
    if (row.panel.disabled) return false
    // Only an explicit user request to open this particular tab gets here.
    // Let the original program own the turn and check its rendered selection.
    row.node.click()
    return confirmed(() => {
      const after = match()
      if (!after?.panel.active) return false
      const id = after.node.getAttribute('aria-controls')
      const target = id && doc.getElementById(id)
      return !id || !!target && visible(target)
    })
  }
  return { read, locate, turn }
}

/** The editor and a user-started offline presentation use exactly the same
 * test of the visible panel. No synthetic link or tab clicks are involved. */
export function panelTurns(doc: Document) {
  const visible = (node: Element) => !node.closest('[hidden],[inert],[aria-hidden="true"]')
    && node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false
  async function confirmed(check: () => boolean) {
    for (const delay of [16, 32, 64, 128, 256, 256]) {
      if (check()) return true
      await new Promise<void>(resolve => setTimeout(resolve, delay))
    }
    return check()
  }
  function turn(selector: string, index: number, count: number, show: (index: number) => unknown) {
    function current() {
      const nodes = Array.from(doc.querySelectorAll(selector))
      if (nodes.length !== count) return -1
      const shown = nodes.filter(visible)
      return shown.length === 1 ? nodes.indexOf(shown[0]) : -1
    }
    const before = current()
    // A highlighted card or answer may also be tracked with classList.toggle.
    // Never call its setter when the other cards are still visible.
    if (before < 0) return false
    if (before === index) return true
    return show(index) !== false && confirmed(() => current() === index)
  }
  return { visible, confirmed, turn }
}
