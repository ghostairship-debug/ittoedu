import { z } from 'zod'

const row = z.object({
  index:z.number().int().nonnegative(), name:z.string(), id:z.string(), x:z.number(), y:z.number(), width:z.number(), height:z.number(),
  font:z.string(), color:z.string(), background:z.string(), lineHeight:z.number(), letterSpacing:z.string(), textAlign:z.string(),
  writingMode:z.string().optional(), emphasis:z.string().optional(), emphasisPosition:z.string().optional(), alignContent:z.string().optional(),
})
export const glxPassageObservation = z.object({
  rows:z.array(row).min(1), active:z.number().int().nonnegative(), ordinal:z.number().int(), offset:z.number().int(),
})
export type PassageObservation = z.infer<typeof glxPassageObservation>

// Serialized into the existing author sandbox. Measure text here, but map it to
// the actual authored tags, comments and text ranges on the editor side.
export function observeGlxPassage(el:Element, run:Text | undefined, offset = 0, target:Element=el,
  textRun?: (node:Text) => {fragments:Text[]}|undefined):PassageObservation | undefined {
  const block = el.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6,li,blockquote')
  const owner = block?.parentElement
  if (!block || !owner) return
  const control = target.closest('button,input,textarea,select,svg,[role=button],[role=dialog],[contenteditable=true],a,[onclick],[data-jump]')
  const note = control?.matches('.reading-note[role=group] > button[popovertarget]')
  if (control && !note) return
  const items = Array.from(owner.children), at = items.indexOf(block)
  const paragraph = (item?:Element) => item && /^(p|h[1-6]|li|blockquote)$/.test(item.localName) &&
    !item.querySelector('p,h1,h2,h3,h4,h5,h6,li,blockquote,iframe,video,table') && !item.matches('[hidden],[role=button],[onclick],[data-jump]')
  if (!paragraph(block)) return
  let a = at, b = at
  while (paragraph(items[a-1])) a--
  while (paragraph(items[b+1])) b++
  const section = items.slice(a,b+1)
  const titledSection = owner.matches('main,section,aside') && section.some(p => p.matches('p,blockquote')) &&
    section.some(p => p.matches('h1,h2,h3,h4,h5,h6'))
  if (!note && !owner.closest('article,[role=article]') && getComputedStyle(owner).columnCount==='auto' &&
      !titledSection &&
      ![items[a-1],items[b+1]].some(n=>n?.matches('figure.reading-media')) &&
      section.filter(p => p.matches('p,li,blockquote')).length < 2) return
  if (/grid|flex/.test(getComputedStyle(owner).display) && getComputedStyle(owner).flexDirection !== 'column') return
  const rows:PassageObservation['rows'] = []
  for (const [i, item] of section.entries()) {
    const rect = item.getBoundingClientRect(), s = getComputedStyle(item)
    if (/absolute|fixed/.test(s.position) || !rect.width || s.visibility === 'hidden' || s.transform !== 'none') return
    let background = 'white'
    for (let ancestor: Element | null = item; ancestor; ancestor = ancestor.parentElement) {
      const c = getComputedStyle(ancestor).backgroundColor
      if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { background = c; break }
    }
    const inset = parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth)
    rows.push({ index:a+i, id:item.id, name:item.localName, x:rect.left + inset,
      y:rect.top + parseFloat(s.paddingTop) + parseFloat(s.borderTopWidth),
      width:rect.width - inset - parseFloat(s.paddingRight) - parseFloat(s.borderRightWidth),
      height:rect.height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom),
      font:s.fontStyle + ' ' + s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily,
      lineHeight:parseFloat(s.lineHeight) || parseFloat(s.fontSize)*1.2,
      color:s.color, background, textAlign:s.textAlign, letterSpacing:s.letterSpacing, writingMode:s.writingMode,
      emphasis:s.textEmphasisStyle, emphasisPosition:s.textEmphasisPosition, alignContent:s.alignContent })
  }
  const ordinal = run ? Array.from(el.childNodes).filter(n => n.nodeType === 3 &&
    (!textRun || (textRun(n as Text)?.fragments[0] ?? n) === n)).indexOf(run) : -1
  return {rows, active:at-a, ordinal, offset}
}
