import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { Schema, type Mark, type Node as PMNode } from 'prosemirror-model'
import { TextSelection, type EditorState } from 'prosemirror-state'
import { splitBlockAs } from 'prosemirror-commands'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { decodeHtmlEntities } from '../../shared/html/htmlSourceScanner'
import { renderDocumentMath } from '../../shared/document/render'
import { readerMathFields } from '../../shared/document/readerMath'
import type { PassageObservation } from '../../shared/html/v2/glxPassageObservation'
import { textDestinations, type TextContext } from '../../shared/html/v2/glxTextWriter'
import { inlineCss } from './glxInlineFormat'
import type { EditorHit } from './glxSourceEditing'

type Row = PassageObservation['rows'][number]
type Element = Tree.Element
const elements = (parent:Tree.ParentNode) => parent.childNodes.filter((n):n is Element => 'tagName' in n)
const attr = (el:Element,key:string) => el.attrs.find(a => a.name===key)?.value || ''
const safeStyle = (style:string) => style.split(';').filter(pair =>
  /^\s*(font(-size|-family|-style|-weight)?|color|text-decoration(-line)?|background-color|vertical-align|letter-spacing)\s*:/i.test(pair) &&
  !/url\s*\(/i.test(pair)).join(';')
const declarations = (attrs:Record<string,string>) => Object.entries(attrs).map(([name,value]) => name+': '+value).join('; ')

// This is a transient view of one authored run of sibling paragraphs. No markup
// read from a file is mounted as HTML in the desktop document.
export const passageSchema = new Schema({
  nodes: {
    doc: { content:'paragraph+' },
    text: { group:'inline' },
    paragraph: { attrs:{ tag:{default:'p'}, open:{default:'<p>'}, close:{default:'</p>'}, gap:{default:'\n'},
      format:{default:''}, row:{default:null} }, content:'inline*',
      toDOM: n => ['div',{'data-kind':n.attrs.tag, style:n.attrs.format},0] },
    atom: { inline:true,group:'inline',atom:true, attrs:{raw:{},label:{},kind:{},style:{}},
      toDOM:n => {
        const span=document.createElement('span')
        span.dataset.passageAtom=n.attrs.kind
        span.contentEditable='false'
        span.textContent=n.attrs.label
        if (n.attrs.kind==='math') {
          const item=Array.from(readerMathFields(n.attrs.raw))[0]
          if (item) try {
            span.ariaLabel=n.attrs.label
            span.style.cssText=n.attrs.style
            span.innerHTML=renderDocumentMath(item.latex,item.display)
          } catch { /* Keep the accessible label for unfinished formulae. */ }
        }
        return span
      } },
    break: {inline:true,group:'inline',selectable:false,attrs:{raw:{default:'<br>'}},toDOM:()=>['br']},
  },
  marks: {
    source: {attrs:{open:{},close:{},tag:{},style:{},at:{}}, excludes:'',inclusive:false,
      toDOM:m => [m.attrs.tag === 'a' ? 'span' : m.attrs.tag, {'data-inline':m.attrs.tag,style:m.attrs.style},0]},
    original: {attrs:{value:{},raw:{}},inclusive:false,toDOM:()=>['span',0]},
    format: {attrs:{style:{}},toDOM:m => ['span',{style:declarations(inlineCss(m.attrs.style))},0]},
  },
})
const {nodes, marks} = passageSchema
export const splitPassage = splitBlockAs(node => {
  const tag = node.attrs.tag === 'li' ? 'li' : 'p'
  return {type:nodes.paragraph,attrs:{tag,open:'<'+tag+'>',close:'</'+tag+'>',format:node.attrs.tag===tag ? node.attrs.format : ''}}
})

function rowStyle(row:Row, left:number, previous?:Row) {
  const gap = previous ? Math.max(0,row.y-previous.y-previous.height) : 0
  return declarations({font:row.font,color:row.color,'text-align':row.textAlign, 'background-color':row.background,
    'line-height':row.lineHeight+'px','letter-spacing':row.letterSpacing,
    ...(row.writingMode && { 'writing-mode':row.writingMode }),
    ...(row.emphasis && { 'text-emphasis-style':row.emphasis }),
    ...(row.emphasisPosition && { 'text-emphasis-position':row.emphasisPosition }),
    ...(row.alignContent && { 'align-content':row.alignContent }),
    ...(row.writingMode?.startsWith('vertical') || row.alignContent && row.alignContent !== 'normal'
      ? { 'min-height':row.height+'px', ...(row.writingMode?.startsWith('vertical') && { height:row.height+'px' }) } : {}),
    'margin-left':(row.x-left)+'px','margin-top':gap+'px',width:row.width+'px'})
}

function locate(doc:Tree.Document, path:EditorHit['path']) {
  let current:Tree.ParentNode = doc
  for (const step of path) {
    const node: Element | undefined = elements(current)[step.index]
    if (!node || node.tagName !== step.name || attr(node,'id') !== step.id) return
    current = node
  }
  return current
}

export function passageAt(source:string,hit:EditorHit,context?:TextContext) {
  const observation = hit.passage
  if (!observation || hit.staticRun === false || hit.observedText || hit.programWrite || hit.jsxSite || hit.origin) return
  let {rows,active} = observation
  const {offset,ordinal} = observation
  const selected = rows[active]
  if (!selected) return
  const path = hit.path.slice()
  while (path.length && path.at(-1)?.name !== selected.name) path.pop()
  if (!path.length || path.at(-1)?.index !== selected.index) return
  const doc = parseHtmlSourceDocument(source)
  const parent = locate(doc,path.slice(0,-1))
  if (!parent) return
  const children = elements(parent)
  const target = locate(doc,hit.path)
  const targetParent = target && 'parentNode' in target ? target.parentNode : undefined
  const caret = target?.childNodes.filter(n => 'value' in n)[ordinal] as Tree.TextNode|undefined
  if (hit.text !== undefined && (!caret || caret.value !== hit.text)) return
  let blocks = rows.map(row => children[row.index])
  if (blocks.some((n,i) => !n?.sourceCodeLocation?.startTag || n.tagName!==rows[i].name || attr(n,'id')!==rows[i].id)) return
  // Keep the contiguous editable paragraphs under the caret. A selection
  // from their neighbour must never serialize a runtime field as prose.
  const overwritten = textDestinations(source, context)
  const dynamic = blocks.map(node => overwritten(node.sourceCodeLocation!.startOffset,node.sourceCodeLocation!.endOffset))
  if (dynamic[active]) return
  const restricted = dynamic.some(Boolean)
  if (restricted) {
    let from=active, to=active+1
    while (from>0 && !dynamic[from-1]) from--
    while (to<rows.length && !dynamic[to]) to++
    blocks=blocks.slice(from,to)
    rows=rows.slice(from,to)
    active-=from
  }
  const start = blocks[0].sourceCodeLocation!.startOffset, end = blocks.at(-1)!.sourceCodeLocation!.endOffset
  const left = Math.min(...rows.map(r => r.x)), width = Math.max(...rows.map(r => r.x+r.width))-left
  const geometry = {left,width,top:rows[0].y, bottom:rows.at(-1)!.y+rows.at(-1)!.height, background:rows[active].background}
  let position = 0, focus = 1, previous = start, atomic=false
  const content = blocks.map((node,i) => {
    const row = rows[i], loc = node.sourceCodeLocation!
    const data = {open:source.slice(loc.startOffset,loc.startTag!.endOffset), tag:row.name,
      close:loc.endTag ? source.slice(loc.endTag.startOffset,loc.endOffset) : '', gap:source.slice(previous,loc.startOffset),
      row:i,format:rowStyle(row,left,rows[i-1])}
    previous = loc.endOffset
    position++
    if (i===active) focus=position
    const spans:PMNode[] = []
    function visit(item:Tree.ChildNode, inherited:readonly Mark[]) {
      const loc = item.sourceCodeLocation
      if (!loc) return
      const raw = source.slice(loc.startOffset,loc.endOffset)
      if ('value' in item) {
        if (item===caret) focus = position + Math.min(offset,item.value.length)
        const original = raw !== escapeHtmlText(item.value)
        if (item.value) spans.push(passageSchema.text(item.value, original ?
          [...inherited, marks.original.create({raw,value:item.value})] : inherited))
        position += item.value.length
        return
      }
      if ('tagName' in item && item.tagName==='br') {
        spans.push(nodes.break.create({raw},null,inherited)); position++; return
      }
      const name = 'tagName' in item ? item.tagName : 'comment'
      const role = 'tagName' in item ? attr(item,'role') : ''
      if ('tagName' in item && 'startTag' in loc && loc.startTag && loc.endTag && item.childNodes.length &&
          /^(a|b|strong|em|i|u|s|small|span|mark|code|sub|sup|del|ins|abbr|kbd|cite|q|time)$/.test(name) && !['math','group'].includes(role)) {
        const mark = marks.source.create({tag:name,at:loc.startOffset,style:safeStyle(attr(item,'style')),
          open:source.slice(loc.startOffset,loc.startTag.endOffset),close:source.slice(loc.endTag.startOffset,loc.endOffset)})
        for (const child of item.childNodes) visit(child,[...inherited,mark])
        return
      }
      const kind = role || name
      const label = 'tagName' in item ? (attr(item,'aria-label') || attr(item,'alt') || name) :
        raw.startsWith('<!--作者批注 ') ? '批注' : ''
      if (i === active && (item === target || role === 'group' && item === targetParent)) { focus=position; atomic=true }
      const style='tagName' in item ? safeStyle(attr(item,'style')) : ''
      spans.push(nodes.atom.create({raw,kind,label,style},null,inherited))
      position++
    }
    for (const child of node.childNodes) visit(child,[])
    position++
    return nodes.paragraph.create(data,spans)
  })
  const model = passageSchema.node('doc',null,content)
  const result = {before:source.slice(0,start),after:source.slice(end),model,focus,atomic,geometry,rows,active,restricted}
  // Parser repairs (e.g. malformed overlapping tags) can produce overlapping
  // source ranges. Fall back to the single-run editor instead of normalizing.
  return passageSource(model,result).source===source ? result : undefined
}
export type Passage = NonNullable<ReturnType<typeof passageAt>>

// A different file, stylesheet or untouched paragraph may have changed while
// composing. Verify the actual sibling slots, never search by repeated words.
export function rebasePassage(base:string,current:string,next:string,article:Passage,hit:EditorHit,context?:TextContext) {
  if (current===next) return next
  const {before,after,rows}=article
  const overwritten=textDestinations(current,context)
  if (current===base) return overwritten(before.length,current.length-after.length) ? undefined : next
  if (!next.startsWith(before) || !next.endsWith(after)) return
  const path=hit.path.slice(), selected=rows[article.active]
  while (path.length && path.at(-1)?.name!==selected.name) path.pop()
  path.pop()
  function spans(source:string) {
    const parent=locate(parseHtmlSourceDocument(source),path)
    if (!parent) return
    const items=elements(parent), nodes=rows.map(row=>items[row.index])
    if (nodes.some((item,i)=>!item?.sourceCodeLocation || item.tagName!==rows[i].name || attr(item,'id')!==rows[i].id)) return
    return {count:items.length,ranges:nodes.map(item=>{
      const {startOffset:from,endOffset:to}=item.sourceCodeLocation!
      return {from,to,raw:source.slice(from,to)}
    })}
  }
  const a=spans(current), b=spans(base)
  if (!a || !b || a.count!==b.count) return
  const active=a.ranges,original=b.ranges
  const from=active[0].from,to=active.at(-1)!.to
  if (overwritten(from,to)) return
  if (current.slice(from,to)===base.slice(before.length,base.length-after.length))
    return current.slice(0,from)+next.slice(before.length,next.length-after.length)+current.slice(to)
  const changed=spans(next)?.ranges
  if (!changed || changed.at(-1)!.to!==next.length-after.length) return
  for (let i=original.length-1;i>=0;i--) {
    if (original[i].raw===changed[i].raw) continue
    if (active[i].raw!==original[i].raw && active[i].raw!==changed[i].raw) return
    current=current.slice(0,active[i].from)+changed[i].raw+current.slice(active[i].to)
  }
  return current
}

function rawIndex(raw:string,offset:number) {
  let i = 0
  while (i < raw.length && offset > 0) {
    const entity = raw[i]==='&' && /^&(?:#[xX]?[0-9a-fA-F]+|\w+);/.exec(raw.slice(i))?.[0]
    if (entity) { offset-=decodeHtmlEntities(entity).length; i+=entity.length }
    else { offset--; i+=raw.startsWith('\r\n',i) ? 2 : 1 }
  }
  return i
}

export function passageSource(doc:PMNode, edges:{before:string;after:string}) {
  let source = edges.before
  const paragraphs:{from:number;to:number;start:number;end:number}[]=[]
  const pieces:{pos:number;end:number;from:number;to:number;raw?:string}[]=[]
  function marker(mark:Mark, open:boolean) {
    if (mark.type===marks.source) return open ? mark.attrs.open : mark.attrs.close
    if (mark.type!==marks.format) return ''
    return open ? '<span style="'+escapeHtmlAttribute(declarations(inlineCss(mark.attrs.style)),'"')+'">' : '</span>'
  }
  doc.forEach((node,pos,index) => {
    const {gap,open,close} = node.attrs
    if (index || gap.trim()) source += gap
    const from = source.length
    source+=open
    const start = pos+1, end = start+node.content.size
    if (!node.childCount) pieces.push({pos:start,end,from:source.length,to:source.length})
    let active:readonly Mark[]=[]
    function update(next:readonly Mark[]) {
      let same=0
      while (same<active.length && same<next.length && active[same].eq(next[same])) same++
      for (let i=active.length-1;i>=same;i--) source+=marker(active[i],false)
      for (let i=same;i<next.length;i++) source+=marker(next[i],true)
      active=next
    }
    node.forEach((child,offset) => {
      update(child.marks)
      const original = marks.original.isInSet(child.marks)
      const raw = child.isText ? (original && original.attrs.value === child.text ? original.attrs.raw : escapeHtmlText(child.text!)) : child.attrs.raw
      const at=source.length
      source+=raw
      pieces.push({pos:start+offset,end:start+offset+child.nodeSize,from:at,to:source.length,raw:child.isText ? raw : undefined})
    })
    update([])
    source+=close
    paragraphs.push({from,to:source.length,start,end})
  })
  const offset = (pm:number, right:boolean) => {
    const item = pieces.find(p => p.pos<=pm && (pm<p.end || !right && pm===p.end)) ?? pieces.findLast(p => p.end<=pm)
    if (!item) return edges.before.length
    if (pm>=item.end) return item.to
    return item.from+(item.raw ? rawIndex(item.raw,pm-item.pos) : 0)
  }
  return {source:source+edges.after,paragraphs,offset}
}

export function passageRange(state:EditorState, article:Passage) {
  const {from,to,empty,$from,$to} = state.selection
  const data = passageSource(state.doc,article)
  const first = data.paragraphs[Math.min($from.index(0),data.paragraphs.length-1)]
  const last = data.paragraphs[Math.min($to.index(0),data.paragraphs.length-1)]
  const start = data.offset(from,true)
  return {...data,from:start,to:empty ? start : data.offset(to,false),first,last}
}
export function passageSelection(doc:PMNode, from:number, to=from) {
  return TextSelection.between(doc.resolve(Math.max(0,Math.min(doc.content.size,from))),
    doc.resolve(Math.max(0,Math.min(doc.content.size,to))))
}
