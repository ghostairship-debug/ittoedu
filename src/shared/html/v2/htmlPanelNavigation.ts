import type { MenuRoute } from './htmlMenuRoutes'

export interface HtmlPanel {
  kind: 'tab' | 'menu' | 'slide' | 'segment' | 'heading'
  title: string
  active?: boolean
  disabled?: boolean
  context?: string
  owner?: string
}

/** Shared by the author outline and the compact tab-only player. */
export function htmlTabNavigation(doc:Document, turns:ReturnType<typeof panelTurns>, navigation?: {field:string;ids:string[]}) {
  const { visible, confirmed } = turns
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
      || group.matches('nav,[role=navigation]') && !!group.querySelector('[aria-current="step"]') &&
        tab.matches('button[data-go],button[data-step],button[data-page]')
      || Array.from(tab.classList).some(name => /(?:^|[-_])tab$/i.test(name))
  }
  function entries() {
    const rows: {node:HTMLElement;panel:HtmlPanel}[] = []
    const scope = Array.from(doc.querySelectorAll('dialog[open],[role=dialog][aria-modal=true]')).find(visible) ?? doc
    // An active answer, step or playback control isn't a tab. Require tab
    // semantics, one current item, and no form submission or external links.
    for (const group of scope.querySelectorAll('[role=tablist],nav,[role=navigation]')) {
      if (!visible(group)) continue
      const tabs = Array.from(group.querySelectorAll<HTMLElement>('[role=tab],button'))
        .filter(node => node.closest('[role=tablist],nav,[role=navigation]') === group && visible(node))
      if (navigation) {
        const {field,ids} = navigation
        if (tabs.length !== ids.length || !tabs.every((tab,i) => tab instanceof HTMLButtonElement &&
          (!tab.form || tab.type === 'button') && tab.getAttribute(field)?.replace(/^#/,'') === ids[i])) continue
        // The application's own listener may refuse a turn. A selected
        // button alone cannot prove that the requested panel became visible.
        const active = ids.map(id => doc.getElementById(id)).map(target => !!target && visible(target))
        if (active.filter(Boolean).length !== 1) continue
        tabs.forEach((node,i) => rows.push({ node, panel: {
          kind:'tab', title:label(node), active:active[i], disabled:node.matches(':disabled,[aria-disabled=true]'),
        } }))
        continue
      }
      if (tabs.filter(selected).length !== 1 || !tabs.every(tab => tabControl(group, tab))) continue
      if (tabs.length === 1 && !group.matches('[role=tablist]') && !tabs[0].matches('[role=tab]') &&
        !Array.from(tabs[0].classList).some(name => /(?:^|[-_])tab$/i.test(name))) continue
      for (const node of tabs) rows.push({ node, panel: {
        kind: 'tab', title: label(node), active: selected(node), disabled: node.matches(':disabled,[aria-disabled=true]'),
      } })
    }
    return { rows, scope }
  }
  function read() { return entries().rows.map(row=>row.panel) }
  async function locate(index:number,panel:HtmlPanel,activate:(node:HTMLElement)=>void = node=>node.click()) {
    const match = () => {
      const row = entries().rows[index]
      return row?.panel.title === panel.title ? row : undefined
    }
    const row = match()
    if (!row) return false
    if (row.panel.active) return true
    if (row.panel.disabled) return false
    // Only an explicit user request to open this particular tab gets here.
    // Let the original program own the turn and check its rendered selection.
    activate(row.node)
    return confirmed(() => {
      const after = match()
      if (!after?.panel.active) return false
      const id = after.node.getAttribute('aria-controls')
      const target = id && doc.getElementById(id)
      return !id || !!target && visible(target)
    })
  }
  return { label, selected, entries, read, locate }
}

/** Serialized into the editor frame. Read the actual mounted view on demand,
 * including compiled or deferred markup. Nothing here changes the author DOM. */
export function htmlPanelNavigation(doc: Document, turns = panelTurns(doc), menu: MenuRoute[] = [],
  activate: (node: HTMLElement) => void = node => node.click(), tabs = htmlTabNavigation(doc,turns)) {
  const { visible, confirmed, turn } = turns
  const { label, selected } = tabs
  const heading = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  type Entry = { node: HTMLElement; panel: HtmlPanel; original?: HTMLElement; views?:string[]; marker?:string }

  // The original program keeps its cursor and guards. For a deck that has
  // already mounted all its slides, isolate just the editor's view in CSS.
  let projection: {sheet:CSSStyleSheet; target:HTMLElement; active:HTMLElement}|undefined
  const deckSelector='section[data-title],article[data-title],section.slide,article.slide'
  function restore() {
    if (!projection) return
    const {sheet} = projection
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(item=>item!==sheet)
    projection=undefined
  }
  function slides(scope:Document|Element): Entry[] {
    if (!doc.adoptedStyleSheets) return []
    let pages = Array.from(scope.querySelectorAll<HTMLElement>(deckSelector))
    // Some web apps keep a set of mutually exclusive screens as siblings
    // with hidden attributes. Only expose existing DOM in the editing view.
    // In particular, do not click Continue, resolve a form or change hidden.
    if (!pages.length && scope === doc) {
      const direct = Array.from(doc.querySelectorAll<HTMLElement>('body > section,body > main > section'))
      if (direct.length > 1 && direct.every(p => p.parentElement === direct[0].parentElement &&
          (p.id || p.querySelector(heading))) && direct.some(p => p.hidden)) pages = direct
    }
    if (!pages.length || pages.some(p=>p.parentElement!==pages[0].parentElement || p.matches('[inert],[aria-hidden=true]'))) return []
    // A single article's data-title by itself says nothing about pagination.
    // A remaining active slide or the last member of a deck still owns its place.
    if (pages.length === 1 && !pages[0].matches('.slide,[aria-roledescription=slide]') &&
      !pages[0].parentElement?.matches('.slides,.deck,[aria-roledescription=carousel]')) return []
    const active = pages.some(p => p.hidden) ? pages.filter(p => !p.hidden) : pages.filter(selected)
    if (active.length!==1) return []
    if (projection && (projection.active!==active[0] || !pages.includes(projection.target))) restore()
    const current = projection?.target ?? active[0]
    if (pages.some(p=>(getComputedStyle(p).display!=='none')!==(p===current))) return []
    return pages.map((node,i)=>({node, original:active[0], panel:{kind:'slide',active:node===current,
      title:node.dataset.title || label(node.querySelector(heading) ?? node) || '第 '+(i+1)+' 页'}}))
  }
  function project(node:HTMLElement, active?:HTMLElement) {
    restore()
    if (!active || active===node) return active===node
    function selector(target:HTMLElement) {
      const parts:string[]=[]
      for(let e:Element|null=target;e?.parentElement;e=e.parentElement)
        parts.unshift(':nth-child('+(Array.from(e.parentElement.children).indexOf(e)+1)+')')
      return ':root>'+parts.join('>')
    }
    const sheet = new CSSStyleSheet()
    const style = getComputedStyle(active)
    sheet.replaceSync(selector(active)+'{display:none!important}'+selector(node)+'{display:'+style.display+
      '!important;flex-direction:'+style.flexDirection+'!important;animation:none!important}')
    projection={sheet,active,target:node}
    doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,sheet]
    if (node.getClientRects().length && node.checkVisibility?.({ checkOpacity:true, checkVisibilityCSS:true }) !== false && !visible(active)) return true
    restore()
    return false
  }

  function menus(scope: Document|Element):Entry[] {
    if (!menu.length) return []
    const name = (node: HTMLElement) => node.getAttribute('aria-label')?.trim() ||
      node.innerText?.split(/\r?\n/).map(part=>part.trim()).find(part=>/[\p{L}\p{N}]/u.test(part))?.slice(0,100) || label(node)
    const controls = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
      .filter(node=>!node.form && !node.closest('a,form,[role=tablist]') &&
        !node.hasAttribute('onclick') && !node.hasAttribute('popovertarget') && visible(node))
    const names = ['route','page','screen','view']
    const markers = names.map(name=>'[data-'+name+']').join(',')
    const rows:Entry[] = []
    const owners = new Map<HTMLElement, string | undefined>()
    function menuOwner(host: HTMLElement) {
      if (!owners.has(host)) {
        let title: string | undefined
        for (const selector of ['h1', 'h2', '[role=heading]', '.title,.heading']) {
          const headings = Array.from(host.querySelectorAll(selector)).filter(node => node.closest(markers) === host &&
            !node.closest('button,a,[role=button],[role=tab],form') && visible(node))
          if (headings.length === 1) title = label(headings[0])
          if (headings.length) break
        }
        owners.set(host, title || undefined)
      }
      return owners.get(host)
    }
    for (const command of menu) {
      const nodes = controls.filter(node=>node.dataset[command.key]===command.value)
      // A collection can be reduced to a single destination. Require the
      // remaining choice to carry its own item identity, unlike a one-off
      // action such as "finish" or "pause" in the same dispatch table.
      if (!nodes.length || !command.home && nodes.length === 1 && !Object.keys(nodes[0].dataset)
        .some(key => key !== command.key && !/^glx|^guoling/.test(key) && !!nodes[0].dataset[key])) continue
      const host = nodes[0].closest<HTMLElement>(markers)
      const marker = host && names.find(name=>!!host.dataset[name])
      if (!host || !marker || !nodes.every(n=>n.closest(markers)===host)) continue
      const before = host.dataset[marker]!
      if (command.views.includes(before)) continue
      // Repeated commands must carry a distinct target per item. Plain
      // choices and one-off actions never become numbered pages.
      const identity = nodes.map(node=>JSON.stringify(Object.entries(node.dataset)
        .filter(([key])=>!/^glx|^guoling/.test(key))))
      if (new Set(identity).size!==nodes.length) continue
      const labels = nodes.map(name)
      const owner = menuOwner(host)
      const unique = new Set(labels).size===labels.length
      for (const [i,node] of nodes.entries()) {
        let title = labels[i]
        if (!title) continue
        if (command.home) title = '回到首页'
        else if (!unique) {
          const sibling = node.parentElement?.querySelector('button')
          if (sibling && sibling!==node) title+=' · '+name(sibling)
          else title+=' · '+(i+1)
        }
        const context=JSON.stringify([before,identity[i]])
        rows.push({node,marker,views:command.views,panel:{kind:'menu',title,context,...(owner && {owner}),
          disabled:node.matches(':disabled,[aria-disabled=true]')}})
      }
    }
    return rows
  }

  function entries():Entry[] {
    const {rows,scope} = tabs.entries()
    if (!rows.length) rows.push(...menus(scope))
    if (!rows.length) {
      const deck = slides(scope)
      if (deck.length) return deck
    }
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
  let shown:WeakSet<HTMLElement>|undefined
  function read() {
    const rows = entries()
    if (menu.length) shown = new WeakSet(rows.map(row=>row.node))
    return rows.map(row => row.panel)
  }
  async function locate(index: number, panel: HtmlPanel) {
    if (panel.kind === 'tab') return tabs.locate(index,panel,activate)
    const match = () => {
      const row = entries()[index]
      return row && row.panel.kind === panel.kind && row.panel.title === panel.title &&
        row.panel.context === panel.context && row.panel.owner === panel.owner ? row : undefined
    }
    const row = match()
    if (!row) return false
    if (row.panel.kind === 'slide') return project(row.node, row.original)
    if (row.panel.kind === 'menu') {
      if (!shown?.has(row.node) || row.panel.disabled || !row.marker || !row.views) return false
      const {marker,views} = row
      const before = row.node.closest('[data-'+marker+']')
      const parent = before?.parentElement
      if (!parent || Array.from(parent.children).some(node=>
        views.includes(node.getAttribute('data-'+marker) ?? '') && visible(node))) return false
      // Never replay or probe a menu command. A user chose this exact
      // rendered control. A changed active view is the receipt.
      shown = undefined
      activate(row.node)
      return confirmed(()=>Array.from(parent.children).some(node=>
        views.includes(node.getAttribute('data-'+marker) ?? '') && visible(node)))
    }
    row.node.scrollIntoView({ behavior: 'instant', block: panel.kind === 'segment' ? 'center' : 'start', inline: 'nearest' })
    return true
  }
  return { read, locate, turn, restore }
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
