import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlElementIndexEntry, type HtmlSpan } from './htmlSourceScanner'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { styleRules } from './htmlSourceStructure'
import { scripts, syntax, type Syntax } from './programRouteSyntax'
import { domPageCursor } from './domPageCursor'
import { domPageBindings } from './domPageBindings'
import { remapLiveAddresses } from './liveEdit'
import { patchCompositionInlineStyle } from '../composition/inlineStyle'
import type { ProgramRouteEdit } from './programRoutes'

type Patch = HtmlSpan & { text: string }
/** Element IDs changed by one page edit. A null target means the element was removed. */
export type DOMPageChanges = Map<string, string | null>
type Element = HtmlElementIndexEntry
export type DOMPageInactive = { hidden: boolean; display: boolean; marker?: string; ariaHidden?: boolean }
type Page = { id: string; title: string; copyId?: string; copyIssue?: string; deleteIssue?: string; inactive?: DOMPageInactive }
type Kind = 'sections' | 'slide' | 'reveal' | 'tab'
type Program = { ast: Syntax; selector: string; active?: string; inactive?: ReadonlySet<'hidden' | 'aria-hidden' | 'display'>
  fixed: boolean; setter: boolean }
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ')
const inRange = (span: HtmlSpan, owner: HtmlSpan) => span.start >= owner.start && span.end <= owner.end
const raw = (source: string, span: HtmlSpan) => source.slice(span.start, span.end)

function apply(source: string, changes: Patch[], span = { start: 0, end: source.length }) {
  let at = span.start, text = ''
  for (const change of changes.sort((a,b) => a.start - b.start)) {
    if (change.start < at || change.end > span.end) return
    text += source.slice(at, change.start) + change.text
    at = change.end
  }
  return text + source.slice(at, span.end)
}

// A reference belongs to the copied DOM only if its destination travels with
// it. Shared SVG defs, ordinary strings, colours and external URLs stay intact.
function references(name: string, value: string, resolve: (id: string) => string) {
  if (/^(?:for|form|list|headers|popovertarget|aria-(?:controls|describedby|labelledby|owns|details|activedescendant|errormessage))$/.test(name))
    return value.replace(/\S+/g, resolve)
  if (/^(?:href|xlink:href|src|action|formaction|data-(?:bs-)?target)$/.test(name))
    return value.replace(/^(#\/?)([^\s]+)$/, (_, mark, id) => mark + resolve(id))
  if (/^on[a-z]+$/.test(name))
    return value.replace(/(\b(?:getElementById|querySelector(?:All)?)\(\s*['"]#?)([^'"]+)(['"]\s*\))/g,
      (_, prefix, id, tail) => prefix + resolve(id) + tail)
  return value.replace(/(\burl\(\s*["']?#)([^"'()\s]+)(["']?\s*\))/gi, (_, head, id, tail) => head + resolve(id) + tail)
}
function fresh(id: string, used: Set<string>) {
  let name = id + '-copy', n = 2
  while (used.has(name)) name = id + '-copy-' + n++
  used.add(name)
  return name
}

// The same source plan backs a plain HTML section navigator, live .slide
// projections and the program analyzer's confirmed NodeList. No code runs
// during discovery. Rebuild the plan against the editor's current revision.
export function domPagePlan(source: string, labels?: readonly string[], program?: Program, expected?: Kind) {
  if (!program && !/<(?:section|article)\b/i.test(source)) return
  const { tokens } = scanHtmlSource(source)
  const index = indexHtmlElements(source, tokens), { elements } = index
  const starts = new Map(tokens.filter(token => token.kind === 'start-tag').map(t => [t.span.start, t]))
  const attrs = (el: Element) => starts.get(el.startTag.start)?.attributes ?? []
  const attr = (el: Element, name: string) => attrs(el).find(a => a.name === name)
  const value = (el: Element, name: string) => attr(el, name)?.decodedValue ?? ''
  const classes = (el: Element) => value(el, 'class').split(/\s+/).filter(Boolean)
  const parent = (el: Element) => el.parent === null ? undefined : elements[el.parent]
  const contains = (el: Element, other: Element) => inRange(other.full, el.content)
  const sections = elements.filter(el => el.name === 'section')
  let selected: Element[], kind: Kind
  let selector = program?.selector
  const decks = elements.filter(el => classes(el).includes('slides') && parent(el) && classes(parent(el)!).includes('reveal'))
  const isStack = (el: Element) => sections.some(child => parent(child) === el)
  if (selector) {
    const [tag, className] = selector.split('.')
    selected = elements.filter(el => (!tag || el.name === tag.toLowerCase()) && (!className || classes(el).includes(className)))
    kind = 'slide'
    if (program?.setter && !selected.every(el => /^(section|article)$/.test(el.name)
      || /<h[1-6]\b/i.test(raw(source, el.content)) || value(el,'aria-roledescription') === 'slide' || value(el,'role') === 'tabpanel')) return
  } else if (decks.length === 1 && (!expected || expected === 'reveal')) {
    const deck = decks[0]
    selected = sections.filter(el => {
      const owner = parent(el)
      return owner && (owner === deck || owner.name === 'section' && parent(owner) === deck)
        && value(el, 'data-visibility') !== 'hidden' && value(owner, 'data-visibility') !== 'hidden' && !isStack(el)
    })
    kind = 'reveal'
  } else {
    const slides = elements.filter(el => /^(?:article|section)$/.test(el.name) && (attr(el,'data-title') || classes(el).includes('slide')))
    if (expected !== 'sections' && slides.length && slides.every(el => el.parent === slides[0].parent)) {
      selected = slides
      kind = 'slide'
      selector = slides.every(el => classes(el).includes('slide')) ? '.slide' : slides[0].name
    } else {
      if (index.sectionsAmbiguous) return
      selected = index.sections.map(ref => elements[ref.elementIndex])
      kind = 'sections'
      selector = 'section'
    }
  }
  if (!selected.length ||
    selected.some(el => !el.endTag || kind !== 'reveal' && el.parent !== selected[0].parent)) return
  const text = (el: Element) => decodeHtmlEntities(raw(source,el.content).replace(/<!--[\s\S]*?-->|<[^>]+>/g,''))
  // A navigation group can address the panels even when its script is in
  // another file. A table of contents pointing at visible prose is not a deck.
  function linkedSections() {
    if (kind !== 'sections' || expected === 'sections' || selected.length < 2 ||
      selected.filter(el => !attr(el,'hidden') && value(el,'aria-hidden') !== 'true').length !== 1) return
    const ids = selected.map(el => el.id ?? '')
    const keys = new Set(ids)
    if (keys.has('') || keys.size !== ids.length || elements.filter(el => el.id && keys.has(el.id)).length !== ids.length) return
    const groups: {buttons: Element[]; field:string}[] = []
    for (const group of elements) {
      if (group.name !== 'nav' && !['navigation','tablist'].includes(value(group,'role'))) continue
      const buttons = elements.filter(el => parent(el) === group && el.name === 'button')
      if (buttons.length !== ids.length || buttons.some(button => !button.endTag || !normalize(value(button,'aria-label') || text(button))
        || value(button,'type') !== 'button' && (attr(button,'form') || elements.some(el => el.name === 'form' && contains(el,button))))) continue
      const field = attrs(buttons[0]).find(a => (a.name === 'aria-controls' || a.name.startsWith('data-')) &&
        buttons.every((button,i) => value(button,a.name).replace(/^#/,'') === ids[i]))?.name
      if (field) groups.push({buttons, field})
    }
    if (groups.length !== 1) return
    const {buttons, field} = groups[0]
    // Renumber only a separate, complete sequence of ordinal markers. Keep
    // numbers in the lesson text, scores and other button content untouched.
    const markers = buttons.map((button,i) => elements.find(el => parent(el) === button && el.endTag &&
      raw(source,el.content).trim() === String(i+1) && text(button).trim() !== String(i+1)))
    const numbers = markers.every(n => !!n) ? markers : undefined
    const titles = buttons.map((button,i) => {
      const marker = numbers?.[i]
      const content = marker ? source.slice(button.content.start, marker.full.start) + source.slice(marker.full.end,button.content.end)
        : raw(source,button.content)
      return normalize(value(button,'aria-label') || decodeHtmlEntities(content.replace(/<!--[^]*?-->|<[^>]+>/g,' '))).slice(0,100)
    })
    return { buttons, field, ids, numbers, titles }
  }
  const navigation = linkedSections()
  if (navigation) { kind = 'tab'; selector = undefined }
  if (expected && kind !== expected) return
  const children = selected.map(el => elements.filter(other => contains(el,other)))
  const pages: Page[] = selected.map((el, i) => {
    const heading = children[i].find(child => /^h[1-6]$/.test(child.name) || kind !== 'reveal' && value(child,'role') === 'heading')
    const body = text(heading ?? el).trim()
    let title: string
    if (navigation) title = navigation.titles[i]
    else if (program) title = normalize(body).slice(0,50)
    else if (kind === 'reveal') {
      const caption = !heading && attr(el,'data-markdown') ? body.split(/\r?\n/)[0].replace(/^#{1,6}\s+/,'') : body
      const image = children[i].find(child => child.name === 'img' && attr(child, 'alt'))
      title = normalize(caption).slice(0,80) || image && value(image,'alt') || el.id || ''
    } else title = value(el,'data-title') || normalize(value(heading ?? el,'aria-label') || body).slice(0,100)
    return { id: '@' + el.full.start, title: title || '第 ' + (i+1) + ' 页', copyId: '@copy-' + el.full.start }
  })
  if (labels && (pages.length !== labels.length || pages.some((page,i) => normalize(page.title) !== normalize(labels[i]) &&
    (!navigation || text(navigation.buttons[i]).replace(/\s+/g,'') !== labels[i].replace(/\s+/g,''))))) return

  const ast = program?.ast ?? (/<script\b|\son\w+\s*=/i.test(source) ? syntax(scripts(source,'html',undefined,'interactive').inputs) : undefined)
  const cursor = selector && ast ? domPageCursor(source, pages.length, selector, ast) : undefined
  const orderIssue = program?.fixed && !cursor ? '含指定页码的访问，请在源码中同步修改。' : cursor?.orderIssue
  const owned = selected.map((el,i) => [el, ...children[i]])
  const ids = new Map<string, number>()
  function block(i: number, issue:string) {
    const page = pages[i]
    delete page.copyId
    page.copyIssue ??= issue
    page.deleteIssue ??= issue
  }
  for (const [i, list] of owned.entries()) {
    if (pages.length === 1) pages[i].deleteIssue = '至少保留一页。'
    else pages[i].deleteIssue = cursor?.protected.get(i)
    if (navigation) block(i, '原程序按 ID 切换页面，请在源码中同步增删导航和内容。')
    for (const el of list) {
      if (el.id) ids.set(el.id, i)
      if (el.name === 'script' && !/^(?:application\/json|text\/template)$/i.test(value(el,'type')))
        block(i, '页内脚本可能重复执行或影响其他页面。')
    }
  }
  const ownerOf = (span: HtmlSpan) => selected.findIndex(el => inRange(span, el.full))
  const seen = new Set<string>()
  const protect = (id: string, span: HtmlSpan, code: boolean) => {
    const target = ids.get(id)
    if (target !== undefined && ownerOf(span) !== target) {
      if (code) block(target, '其他页面的程序使用了 #' + id + '。')
      else pages[target].deleteIssue ??= '其他位置仍引用 #' + id + '。'
    }
    return id
  }
  const bindings = ids.size && ast ? domPageBindings(ast, ids) : undefined
  if (ids.size) {
    for (const el of elements) {
      if (el.id) {
        if (seen.has(el.id) && ids.has(el.id)) block(ids.get(el.id)!, '页面中存在重复的元素 ID。')
        seen.add(el.id)
      }
      for (const a of attrs(el)) if (a.decodedValue && a.name !== 'id') references(a.name,a.decodedValue,id=>protect(id,a.span,false))
      if (el.name === 'style') references('style',raw(source,el.content),id=>protect(id,el.content,false))
    }
    // Event listeners and computed fields outside a page are not cloned
    // when a section is copied. Keep their unique destinations alive.
    if (ast) for (const node of ast.nodes) {
      if (node.type !== 'Literal' || typeof node.value !== 'string' || !node.value || bindings?.handled.has(node)) continue
      const script = ast.script(node), span = { start:script.offset + node.start, end:script.offset + node.end }
      const name = node.value.replace(/^#/,'')
      protect(name,span,true)
      const expression = ast.parent(node)
      if (expression?.type === 'BinaryExpression' && expression.operator === '+' && expression.left === node)
        for (const id of ids.keys()) if (id.startsWith(name)) protect(id,span,true)
    }
  }

  // Reveal hashes address horizontal slides, then a vertical stack, then
  // (optionally) a fragment. Moving a leaf must not flatten the stack.
  function addresses(slots: number[]) {
    let h = -1, v = 0, stack: Element | undefined
    return slots.map(index => {
      const owner = parent(selected[index])
      if (owner?.name === 'section' && owner === stack) v++
      else { h++; v = 0; stack = owner }
      return h + '/' + v
    })
  }
  const links: (HtmlSpan & { target:number; fragment:string })[] = []
  if (kind === 'reveal') {
    const destinations = addresses(selected.map((_,i) => i))
    for (const el of elements) {
      const href = attr(el,'href'), match = href?.decodedValue?.match(/^#\/(\d+)(?:\/(\d+))?(\/\d+)?$/)
      if (!match || !href?.valueSpan) continue
      const target = destinations.indexOf(match[1] + '/' + (match[2] || '0'))
      if (target === -1) continue
      if (target !== ownerOf(href.span)) pages[target].deleteIssue ??= '演示中仍有链接指向此页。'
      links.push({ ...href.valueSpan, target, fragment: match[3] || '' })
    }
  }
  const markers = program?.active ? [program.active] : ['active','is-active','current','is-current','selected','is-selected','on']
  const marker = markers.find(token => selected.filter(el => classes(el).includes(token)).length === 1)
  const position = marker ? selected.findIndex(el => classes(el).includes(marker)) : -1
  if (program?.active && !program.setter && position !== 0) return
  const displays = selected.map(el => value(el,'style').match(/(?:^|;)\s*display\s*:\s*([^;]+)/i)?.[1].trim())
  const visible = displays.flatMap((s,i) => /^none\b/i.test(s ?? '') ? [] : [i])
  const byDisplay = visible.length === 1 && (selected.length > 1 || !!program?.inactive?.has('display'))
  const flags = ['hidden','inert','aria-hidden','aria-current','aria-selected'].flatMap(key => {
    const values = selected.map(el => attr(el,key) && value(el,key))
    const active = values.flatMap((s,i) => (key === 'aria-current' || key === 'aria-selected'
      ? s !== undefined && s !== 'false' : key === 'aria-hidden' ? s !== 'true' : s === undefined) ? [i] : [])
    if (values.length < 2 || active.length !== 1) return []
    return [{ key, index:active[0], values }]
  })

  // The same slot flags used when moving or copying a page distinguish a
  // temporary inactive page from hidden content inside it.
  if (kind !== 'reveal' && !navigation) {
    const shown = flags.find(flag => flag.key === 'hidden')
    pages.forEach((page, i) => {
      const hidden = !!shown && i !== shown.index, display = byDisplay && i !== visible[0]
      const missing = i !== position ? marker : undefined
      // Initial attributes locate the page for copying. At run time only
      // the flags written by the actual page setter change on navigation.
      if (program) {
        const flags = program.inactive
        if (hidden || display || missing || program.active && position < 0 || flags?.has('aria-hidden'))
          page.inactive = { hidden: !!flags?.has('hidden'), display: !!flags?.has('display'), marker: program.active,
            ariaHidden: flags?.has('aria-hidden') }
      } else if (hidden || display || missing) page.inactive = { hidden, display, marker: missing }
    })
  }

  function edit(change: ProgramRouteEdit, elementsChanged?: DOMPageChanges) {
    if (orderIssue) return
    const pageIds = pages.map(page => page.id)
    const order = pages.map((_,i) => i)
    let clone = -1, remove = -1
    if (change.kind === 'order') {
      if (change.ids.length !== pageIds.length || new Set(change.ids).size !== pageIds.length) return
      change.ids.forEach((id, i) => order[i] = pageIds.indexOf(id))
      if (order.includes(-1)) return
    } else if (change.kind === 'delete' || change.kind === 'duplicate') {
      const i = pageIds.indexOf(change.id)
      if (i < 0) return
      if (change.kind === 'delete') {
        if (pages[i].deleteIssue) return
        remove = i
        order.splice(i,1)
      } else {
        if (!pages[i].copyId) return
        clone = i
        order.splice(i+1,0,i)
      }
    } else return
    const scriptChanges = cursor?.patch(order, clone >= 0 ? clone + 1 : undefined)
    if (cursor && !scriptChanges) return
    const patches: Patch[] = [], byPage = selected.map((): Patch[] => [])
    function add(patch: Patch) {
      const owner = ownerOf(patch)
      ;(byPage[owner] ?? patches).push(patch)
    }
    scriptChanges?.forEach(add)
    if (links.length) {
      const destination = addresses(change.kind === 'order' ? selected.map((_,i) => i) : order)
      for (const { start, end, target, fragment } of links) {
        if (target === remove) continue
        const next = destination[order.indexOf(target)]
        add({ start, end, text:'#/' + (fragment ? next : next.replace(/\/0$/,'')) + fragment })
      }
    }

    const names = new Map<string,string>()
    if (clone >= 0) {
      for (const el of owned[clone]) if (el.id) names.set(el.id, fresh(el.id,seen))
      // An external ID selector must style the copy as well. Preserve CSS
      // specificity, the cascade and media scopes without copying the rules.
      if (names.size) for (const tag of elements.filter(el => el.name === 'style' && el.id !== 'gl-live-style')) {
        for (const {selectorFrom, address} of styleRules(raw(source,tag.content),tag.content.start)) {
          const selector = source.slice(selectorFrom, address.from - 1)
          const text = selector.replace(/#([\w\-\u0080-\uffff]+)/g, (part,id) =>
            names.has(id) ? ':is(' + part + ',#' + names.get(id) + ')' : part)
          if (text !== selector) add({ start:selectorFrom, end:address.from - 1, text })
        }
      }
    }
    const radioNames = new Map<string,string>()
    const usedNames = new Set(elements.map(el => value(el,'name')))
    const copy = (id:string) => names.get(id) ?? id
    for (const binding of bindings?.changes ?? []) {
      if (binding.page === clone) add(binding.duplicate(copy))
      if (binding.page === remove) binding.remove.forEach(add)
    }
    function render(i: number, to: number, duplicate: boolean) {
      const el = selected[i], edits = byPage[i].slice()
      const modify = (node: Element, name: string, next?: string) => {
        const current = attr(node,name)
        if (current && next === current.decodedValue && next !== undefined || !current && next === undefined) return
        if (next !== undefined && current?.valueSpan)
          edits.push({ ...current.valueSpan, text:escapeHtmlAttribute(next,current.quote) })
        else {
          const at = current?.span.start ?? node.startTag.end - 1
          const end = current?.valueSpan ? current.valueSpan.end + current.quote.length : current?.span.end ?? at
          const text = next === undefined ? '' : (current ? '' : ' ') + name + '="' + escapeHtmlAttribute(next,'"') + '"'
          edits.push({ start:at, end, text })
        }
      }
      if (duplicate) {
        for (const node of owned[i]) for (const a of attrs(node)) {
          const before = a.decodedValue
          if (!before || node === el && byDisplay && a.name === 'style') continue
          let after = a.name === 'id' ? copy(before) : references(a.name,before,copy)
          if (a.name === 'name' && node.name === 'input' && value(node,'type').toLowerCase() === 'radio') {
            if (!radioNames.has(before)) radioNames.set(before, fresh(before,usedNames))
            after = radioNames.get(before)!
          }
          if (before !== after) modify(node,a.name,after)
        }
        if (attr(el,'data-title')) {
          const title = change.kind === 'duplicate' ? change.title?.trim() : undefined
          modify(el,'data-title',title || pages[i].title + ' 副本')
        }
      }
      if (kind !== 'reveal' && !navigation) {
        // The startup cursor is positional. Move the initial visibility
        // attributes to that slot without moving any unrelated classes.
        if (marker) {
          const active = to === Math.min(position, order.length-1)
          const tokens = classes(el)
          if (active !== tokens.includes(marker)) {
            const next = active ? [...tokens,marker] : tokens.filter(token => token !== marker)
            modify(el,'class',next.length ? next.join(' ') : undefined)
          }
        }
        for (const { key, index, values } of flags) {
          const donor = to === Math.min(index, order.length-1) ? index : to !== index && to < selected.length ? to : (index === 0 ? 1 : 0)
          modify(el,key,values[donor])
        }
        if (byDisplay) {
          const display = to === Math.min(visible[0],order.length-1) ? displays[visible[0]] : 'none'
          const before = value(el,'style'), css = duplicate ? references('style', before, copy) : before
          if (css !== before || display !== displays[i])
            modify(el,'style',patchCompositionInlineStyle(css, { display:display ?? null }) || undefined)
        }
        // After deletion down to one page there is no longer an inactive
        // sibling to copy the flag from. The setter still owns that fact.
        if (duplicate && selected.length === 1) {
          if (program?.inactive?.has('hidden')) modify(el,'hidden','')
          if (program?.inactive?.has('aria-hidden')) modify(el,'aria-hidden','true')
        }
      }
      return apply(source,edits,el.full)
    }
    // Keep comments, shared scripts and styles at their original boundaries.
    for (const [i, el] of selected.entries()) {
      if (i === remove) {
        const container = parent(el)
        const lastInStack = kind === 'reveal' && container?.name === 'section'
          && sections.filter(child => parent(child) === container).length === 1
        patches.push({ ...(lastInStack ? container.full : el.full), text:'' })
        continue
      }
      const from = change.kind === 'order' ? order[i] : i
      const at = change.kind === 'order' ? i : order.indexOf(i)
      if (navigation && from !== i) {
        const {buttons,numbers} = navigation
        const marker = numbers?.[from]
        const patchesForButton = marker ? [{ ...marker.content, text:raw(source,marker.content).replace(/\d+/,String(i+1)) }] : []
        const text = apply(source,patchesForButton,buttons[from].full)
        if (text === undefined) return
        patches.push({ ...buttons[i].full, text })
      }
      let text = render(from, at, false)
      if (text === undefined) return
      if (i === clone) {
        const extra = render(i,at+1,true)
        if (extra === undefined) return
        text += '\n' + extra
      }
      patches.push({ ...el.full, text })
    }
    const result = apply(source, patches)
    if (result === undefined) return
    if (elementsChanged) {
      for (const [id, next] of names) elementsChanged.set(id, next)
      if (remove >= 0) for (const { id } of owned[remove]) if (id) elementsChanged.set(id, null)
    }
    return remapLiveAddresses(result, address => {
      const { selector } = address
      const key = selector.match(/^#([\w\-\u0080-\uffff]+)/)?.[1]
      if (key && ids.has(key)) {
        if (ids.get(key) === remove) return []
        if (names.has(key)) return [address, { ...address, selector:'#' + copy(key) + selector.slice(key.length+1) }]
        return
      }
      // Only rewrite a positional part that uniquely identifies one of our
      // own slides. Other collections in the document keep their addresses.
      const match = /(?:^| > )([a-z][\w-]*)((?:\.[\w-]+)*):nth-child\((\d+)\)(?= > |$)/i.exec(selector)
      if (!match || kind === 'reveal') return
      const number = Number(match[3])
      const candidates = elements.filter(el => el.name === match[1] && el.siblingIndex + 1 === number &&
        match[2].split('.').slice(1).every(c => classes(el).includes(c)))
      if (candidates.length !== 1) return
      const group = navigation?.buttons.includes(candidates[0]) ? navigation.buttons : selected
      const origin = group.indexOf(candidates[0])
      if (origin < 0) return
      const slots = order.flatMap((page, to) => {
        if (page !== origin) return []
        if (change.kind === 'order') return [group[to].siblingIndex+1]
        return [number + to - origin]
      })
      if (slots.length === 1 && slots[0] === number) return
      return slots.map(slot => ({ ...address, selector:selector.replace(match[0], match[0].replace(/\d+\)$/,slot + ')')) }))
    })
  }
  return { overview:{ kind, pages, orderIssue, ...(navigation && { navigation: {field:navigation.field, ids:navigation.ids} }) }, edit }
}

export function inspectDOMPages(source: string, labels?: readonly string[], kind?: Kind) {
  return domPagePlan(source, labels, undefined, kind)?.overview
}

export function applyDOMPageEdit(source: string, edit: ProgramRouteEdit, labels?: readonly string[], kind?: Kind,
  elementsChanged?: DOMPageChanges) {
  return domPagePlan(source, labels, undefined, kind)?.edit(edit, elementsChanged)
}
