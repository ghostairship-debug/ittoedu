import { z } from 'zod'

// This observation is local to one frame. It is never an address in another
// document, or evidence that a string matching the visible text can be edited.
export const liveTargetSchema = z.object({
  selector: z.string().min(1).max(2048).regex(/^(?:[\p{L}\p{N}_\-.#:()> ]|\[(?:data-[a-z-]+|aria-label)="[\p{L}\p{N}_.:/@+% ，、·（）-]{0,192}"\])+$/u),
  tag: z.string(), text: z.string().optional(), index: z.int().nonnegative().optional(), isolated: z.boolean().optional(),
  localText: z.boolean().optional(),
  selectValues: z.array(z.object({ id: z.string(), value: z.string() })).optional(),
  textSlotCount: z.int().positive().optional(),
  ordinal: z.boolean().optional(),
  workbookCell: z.object({
    block: z.string().min(1), page: z.string().min(1),
    address: z.string().optional(),
    grid: z.object({ row: z.int().nonnegative(), column: z.int().nonnegative(), rows: z.array(z.array(z.string())) }).optional(),
  }).optional(),
  textBox: z.object({
    width: z.number().positive(), height: z.number().positive(), fontSize: z.number().positive(),
    fontFamily: z.string(), fontWeight: z.string(), fontStyle: z.string(), lineHeight: z.string(),
    letterSpacing: z.string(), wordSpacing: z.string(), whiteSpace: z.string(), textTransform: z.string(),
    wordBreak: z.string(), overflowWrap: z.string(), writingMode: z.string(), textIndent: z.string(),
  }).optional(),
  guard: z.union([
    z.object({ up: z.int().positive(), path: z.array(z.int().nonnegative()), text: z.string().max(192) }),
    z.object({ react: z.string().min(1).max(1024) }),
    z.object({ view: z.object({ selector: z.string().min(1).max(2048), text: z.string().max(192) }) }),
  ]).optional(),
  display: z.string(), movable: z.boolean(), rotatable: z.boolean(),
  translate: z.string(), rotate: z.string(), scale: z.string(),
})
export type LiveTarget = z.infer<typeof liveTargetSchema>

/** Read only the selected host's committed chain. A list component may
 * reuse its host element across records. Ignore the inactive alternate and
 * transient selection state. Do not serialize any other component props. */
export function liveReactRecord(element: Element) {
  const name = Object.keys(element).find(k => k.startsWith('__reactFiber$'))
  if (!name) return
  let item = Reflect.get(element, name)
  let root = item
  while (root?.return) root = root.return
  if (root?.stateNode?.current !== root) item = item?.alternate
  const ids: [string, string][] = []
  for (; item; item = item.return) {
    if (typeof item.type === 'string' || !item.memoizedProps) continue
    for (const [key, value] of Object.entries(item.memoizedProps)) {
      if (/^(children|ref|active|selected|hover|focus|current|progress)/i.test(key)) continue
      const id = /^(id|.*Id|.*Key)$/.test(key) ? value : value && typeof value === 'object'
        ? Object.getOwnPropertyDescriptor(value, 'id')?.value : undefined
      if ((typeof id === 'string' || typeof id === 'number') && String(id)) ids.push([key, String(id)])
    }
  }
  if (ids.length) return JSON.stringify(ids)
}

/** Shared by both frame bridges. Run on a hit, never
 * once per element in the paint/discovery pass. Prefer a stable record key
 * over the selected class or the item's current position in a list. */
export function liveTarget(el: Element, node?: Node | null, readRecord = typeof liveReactRecord === 'function' ? liveReactRecord : undefined): LiveTarget | undefined {
  const doc = el.ownerDocument, view = doc.defaultView
  if (!view || !el.isConnected || el.getRootNode() !== doc || /^(body|html|head|script|style)$/.test(el.localName)) return
  const token = /^(?!-(?:\d|$))[\p{L}_-][\p{L}\p{N}_-]*$/u
  // Tabs and filtered lists frequently mount only one record. A selector
  // that is unique right now can point at its successor on the next paint.
  const keyName = /^data-(?:[a-z]+-)*(?:id|key|uid|uuid|code|slug)$/
  const recordKey = (a: Attr) => keyName.test(a.name) || /^data-(v|row|item)$/.test(a.name)
  let record: Element | null = el, vacant: Element | null = null
  while (record) {
    const keys = Array.from(record.attributes).filter(recordKey)
    if (keys.some(a => a.value.trim())) break
    // An empty key can mark the unselected view. Retain this constraint
    // without letting it mask an enclosing record with an actual key.
    if (keys.length) vacant ??= record
    record = record.parentElement
  }
  record ??= vacant
  let boundary = record
  // Local row keys can repeat under a different list. Keep all enclosing
  // record keys, even if only one list is currently mounted.
  for (let outer = record?.parentElement; outer && outer !== doc.body; outer = outer.parentElement)
    if (Array.from(outer.attributes).some(a => keyName.test(a.name) && a.value.trim())) boundary = outer
  let guard: LiveTarget['guard']
  // A numeric control value can just be a position in the current list.
  // When adjacent controls refer to that same row, its displayed name is
  // an additional condition for replay, never an address on its own.
  const weak = record && boundary === record && Array.from(record.attributes).find(a =>
    /^data-(v|row|item)$/.test(a.name) && /^\d+$/.test(a.value))
  if (!record || record === vacant || weak) {
    const react = readRecord?.(el)
    if (react && react.length <= 1024) guard = { react }
  }
  // A page renderer may reuse exactly the same subtree (and captions).
  // Observe the existing navigation state, without injecting marks in it.
  if (!guard && (!record || record === vacant || weak) && !el.closest('nav,header,footer,[role="navigation"]')) {
    for (const label of doc.querySelectorAll('footer [id],header [id],nav [id],[role="navigation"] [id]')) {
      const text = label.textContent
      if (!text || !token.test(label.id) || !/^\s*\d+\s*\/\s*\d+\s*$/.test(text) || label.contains(el)) continue
      guard = { view: { selector: '#' + label.id, text } }
      break
    }
    if (!guard) {
      const selected = '[role="tab"][aria-selected="true"],nav [aria-current="page"],nav .active,.tab.is-active'
      const tabs = doc.querySelectorAll(selected)
      const text = tabs[0]?.textContent
      if (tabs.length === 1 && text?.trim() && text.length <= 192 && !tabs[0].contains(el))
        guard = { view: { selector: selected, text } }
    }
  }
  // Some paged lists reuse the row number in every section. Prefer the
  // unique sprite next to its heading over any editable heading or row text.
  if (!guard && weak) {
    const headings = doc.querySelectorAll('h1,h2,[role="heading"],.title,.heading')
    const region = headings.length === 1 && headings[0].parentElement?.parentElement
    if (region && region !== doc.body) for (const art of region.querySelectorAll('[class]')) {
      if (art.textContent || art.contains(el) || art.closest('button,a,nav')) continue
      const classes = Array.from(art.classList).filter(name => token.test(name) &&
        !/^(?:is|has|cw|glx)-/.test(name))
      if (!classes.some(name => /\d/.test(name))) continue
      const key = '.' + classes.join('.')
      if (key.length <= 2048 && doc.querySelectorAll(key).length === 1) {
        guard = { view: { selector: key, text: '' } }
        break
      }
    }
  }
  if (!guard && weak && record?.parentElement) {
    const owner = record.parentElement
    const peers = Array.from(owner.children).filter(other => other !== record && other.getAttribute(weak.name) === weak.value)
    if (peers.length === 1) {
      const label = [peers[0], ...peers[0].querySelectorAll('*')].find(e =>
        e.childNodes.length === 1 && e.firstChild?.nodeType === 3 && /\p{L}/u.test(e.firstChild.nodeValue ?? ''))
      const text = label?.firstChild?.nodeValue
      if (label && text && text.length <= 192) {
        const path: number[] = []
        for (let p = label; p !== owner; p = p.parentElement!)
          path.unshift(Array.prototype.indexOf.call(p.parentElement!.children, p))
        let up = 0
        for (let p = el; p !== owner; p = p.parentElement!) up++
        const duplicate = Array.from(owner.parentElement?.children ?? []).some(sibling =>
          sibling !== owner && path.reduce<Element | undefined>((p, i) => p?.children[i], sibling)?.textContent === text)
        if (!duplicate) guard = { up, path, text }
      }
    }
  }
  let includeRecord = !!boundary
  let selector = '', unique = false, duplicate = false
  let rowPattern = ''
  for (let item: Element | null = el; item && item !== doc.documentElement; item = item.parentElement) {
    const tag = item.localName
    if (!token.test(tag)) return
    const classes = Array.from(item.classList).filter(name => token.test(name) &&
      !/^(?:(?:is|has|cw|glx)-|(?:active|selected|current|disabled|hidden|on|off|open|show|visible|hover|focus|playing|correct|wrong)$)/i.test(name))
    const attributes = Array.from(item.attributes).filter(a =>
      /^data-(?:(?:[a-z]+-)*(?:id|key|index|uid|uuid|value|code|slug|name)|v|do|page|action|row|item|choice|option|col|column)$/.test(a.name) &&
      /^[\p{L}\p{N}_.:/@+% -]{0,192}$/u.test(a.value))
    // Never silently drop an unrepresentable record key and move the next
    // item mounted at the same address instead.
    if ((item === record || item === boundary) && !attributes.some(a => recordKey(a) && (item === vacant || a.value.trim()))) return
    const stable = attributes.filter(a => keyName.test(a.name) && a.value.trim())
    const keys = (stable.length ? stable : attributes).map(a => '[' + a.name + '="' + a.value + '"]').join('')
    if (item === boundary) includeRecord = false
    let part = item.id && token.test(item.id) ? '#' + item.id + keys :
      (keys || !classes.length ? tag : '') + classes.slice(0, 3).map(name => '.' + name).join('') + keys
    const tail = selector ? ' > ' + selector : ''
    if (part.length + tail.length > 2048) return
    let matches = doc.querySelectorAll(part + tail)
    if (matches.length > 1 && !stable.length && item.parentElement &&
      Array.from(item.parentElement.children).some(s => s !== item && s.matches(part))) {
      const label = item.getAttribute('aria-label')
      const key = item !== el && label && /^[\p{L}\p{N}_.:/@+% ，、·（）-]{1,192}$/u.test(label)
        ? '[aria-label="' + label + '"]' : ''
      if (node && !duplicate) {
        const at = Array.prototype.indexOf.call(el.childNodes, node)
        duplicate = Array.from(matches).some(other =>
          other !== el && other.childNodes[at]?.nodeValue === node.nodeValue)
      }
      if (key && doc.querySelectorAll(part + key + tail).length === 1) part += key
      else {
        if (item === el.parentElement) rowPattern = part
        part += ':nth-child(' + (Array.prototype.indexOf.call(item.parentElement.children, item) + 1) + ')'
      }
      matches = doc.querySelectorAll(part + tail)
    }
    selector = part + tail
    if (!includeRecord && matches.length === 1 && matches[0] === el && (keys || part.startsWith('#') || classes.length || item === doc.body)) {
      unique = true
      break
    }
  }
  if (!unique || selector.length > 2048) return
  // Copies often retain the same attributes as their original. Record the
  // distinct adjacent text only when it actually distinguishes these peers.
  if (!guard && selector.includes(':nth-child(') && el.parentElement?.parentElement) {
    const owner = el.parentElement
    const peers = Array.from(owner.parentElement!.children).filter(other =>
      other !== owner && (rowPattern ? other.matches(rowPattern) : other.localName === owner.localName))
    // A paged list may repeat the same position and text. Its action controls
    // often carry the record key printed in a nearby label. Use the label in
    // that row, not a header, an editable description or the action's state.
    if (rowPattern && peers.length) {
      const keys = new Set(Array.from(owner.querySelectorAll('*')).flatMap(child =>
        Array.from(child.attributes).filter(recordKey).map(a => a.value).filter(v => v && !/^\d+$/.test(v))))
      if (keys.size) for (const child of owner.querySelectorAll('*')) {
        if (child === el || child.childNodes.length !== 1 || child.firstChild?.nodeType !== 3 ||
          child.closest('button,a,input,select,textarea,[aria-live]')) continue
        const text = child.firstChild.nodeValue
        if (!text || text.length > 192 || !text.split(/[^\p{L}\p{N}_-]+/u).some(t => keys.has(t))) continue
        const path: number[] = []
        for (let p = child; p !== owner; p = p.parentElement!)
          path.unshift(Array.prototype.indexOf.call(p.parentElement!.children, p))
        if (!peers.every(other => {
          const label = path.reduce<Element | undefined>((p, i) => p?.children[i], other)
          return label?.localName === child.localName && label.textContent !== text
        })) continue
        guard = { up: 1, path, text }
        break
      }
    }
    if (!guard && peers.length) for (const [i, child] of Array.from(owner.children).entries()) {
      if (child === el || child.childNodes.length !== 1 || child.firstChild?.nodeType !== 3) continue
      const text = child.firstChild.nodeValue
      if (!text?.trim() || text.length > 192 || !peers.every(other =>
        other.children[i]?.localName === child.localName && other.children[i].textContent !== text)) continue
      guard = { up: 1, path: [i], text }
      break
    }
  }
  const style = view.getComputedStyle(el)
  const movable = !/^(none|contents|table-column(?:-group)?)$/.test(style.display) &&
    !(el as HTMLElement).style?.getPropertyPriority('translate') && el.getClientRects().length === 1
  const rotatable = movable && !(el as HTMLElement).style?.getPropertyPriority('rotate') &&
    (!style.rotate || style.rotate === 'none' || /^[-+.\de]+deg$/i.test(style.rotate))
  const slots = node?.nodeType === 3 ? Array.from(el.childNodes).filter(child => child.nodeType === 3) : []
  const index = slots.findIndex(child => child === node)
  // A renderer can select a source record via a separate drop-down. Take
  // just the selected keys on text hits, without inspecting form inputs.
  const selectValues = index >= 0 && el.id ? Array.from(doc.querySelectorAll<HTMLSelectElement>('select[id]'))
    .filter(s => s.id && !s.multiple && s.selectedIndex >= 0).map(s => ({ id: s.id, value: s.value })) : []
  // A generated id ending in a loop counter is no stronger than nth-child
  // when every record has the same caption and no other key.
  if (!guard && index >= 0 && /#[\w-]+-\d+(?: > |$)/.test(selector)) {
    const peers = selector.replace(/#([\w-]+-)\d+(?= > |$)/, '[id^="$1"]')
    duplicate ||= Array.from(doc.querySelectorAll(peers)).some(other => other !== el && other.textContent === el.textContent)
  }
  const localText = index >= 0 && (!duplicate || !!guard) &&
    !el.closest('input,textarea,select,output,time,script,style,[contenteditable="true"],[aria-live]:not([aria-live="off"]),[role="timer"],[role="progressbar"]')
  // A line or step number belongs to a sequence of sibling labels. Never
  // infer this from the value alone (a score of 1 is not a line number).
  let ordinal = false
  if (localText && /^\s*0*[1-9]\d*\s*$/.test(node!.nodeValue!)) {
    const route: number[] = []
    for (let item = el; item.parentElement && route.length < 4; item = item.parentElement) {
      const owner = item.parentElement
      const siblings = Array.from(owner.children).filter(c => c.localName === item.localName)
      const at = siblings.indexOf(item)
      if (siblings.length > 1 && at + 1 === Number(node!.nodeValue)) {
        const peer = at ? at - 1 : 1
        const label = route.reduce<Element | undefined>((p, i) => p?.children[i], siblings[peer])
        if (label?.localName === el.localName && Number(label.textContent) === peer + 1) {
          ordinal = true
          break
        }
      }
      route.unshift(Array.prototype.indexOf.call(owner.children, item))
    }
  }
  const isolated = index >= 0 && !el.childElementCount &&
    Array.from(el.childNodes).every(child => child === node || child.nodeType !== 3 || !child.nodeValue?.trim())
  // Use local CSS pixels. A screen rectangle also includes the surface zoom,
  // any rotation, the border and padding. None are available for wrapping.
  let textBox: LiveTarget['textBox']
  if (isolated && /^(block|inline-block|flow-root|list-item)$/.test(style.display)) {
    const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const height = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    const fontSize = parseFloat(style.fontSize)
    if (width > 0 && height > 0 && fontSize > 0) textBox = { width, height, fontSize,
      fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontStyle: style.fontStyle, lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, whiteSpace: style.whiteSpace,
      textTransform: style.textTransform, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap,
      writingMode: style.writingMode, textIndent: style.textIndent }
  }
  let workbookCell: LiveTarget['workbookCell']
  if (isolated && (el.localName === 'td' || el.localName === 'th')) {
    const cell = el as HTMLTableCellElement
    const table = cell.closest('table')
    const block = table?.parentElement?.getAttribute('data-block')
    const page = table?.closest('[data-page]')?.getAttribute('data-page')
    if (table && block && page) {
      if (table.classList.contains('workbook') && cell.title) workbookCell = { block, page, address: cell.title }
      else if (!table.classList.contains('workbook') && Object.getOwnPropertyDescriptor(view, 'workbook')?.value) {
        // A reader can replace its numbered worksheet with a semantic
        // thead/tbody/tfoot table. Observe the real table order on demand.
        const rows = Array.from(table.rows)
        const row = rows.findIndex(tr => tr === cell.parentElement)
        if (row >= 0 && rows.every(tr => Array.from(tr.cells).every(c => c.colSpan === 1 && c.rowSpan === 1 && !c.childElementCount)))
          workbookCell = { block, page, grid: { row, column: cell.cellIndex,
            rows: rows.map(tr => Array.from(tr.cells, c => c.textContent ?? '')) } }
      }
    }
  }
  return { selector, tag: el.localName, display: style.display, movable, rotatable,
    ...(selectValues.length && { selectValues }),
    ...(index >= 0 && !isolated && el.id && { textSlotCount: slots.length }),
    ...(workbookCell && { workbookCell }),
    translate: style.translate || 'none', rotate: style.rotate || 'none', scale: style.scale || 'none',
    ...(guard && { guard }),
    ...(index >= 0 && { index, text: node!.nodeValue ?? '', isolated, textBox, localText, ...(ordinal && { ordinal }) }) }
}
