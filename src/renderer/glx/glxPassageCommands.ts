import { Fragment, Slice, type Mark, type Node as PMNode } from 'prosemirror-model'
import { EditorState, NodeSelection, type Transaction } from 'prosemirror-state'
import { baseKeymap } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import type { EditorView } from 'prosemirror-view'
import type { TextRunStyle } from '../../shared/contracts/native-v1/types'
import { passageSchema, passageSelection, splitPassage, type Passage } from './glxPassageSource'

const {marks,nodes}=passageSchema
function readFormat(annotations:readonly Mark[], node:PMNode):TextRunStyle {
  const style = document.createElement('span').style
  style.cssText = node.attrs.format || ''
  const value:TextRunStyle={}
  for (const mark of annotations) {
    if (mark.type!==marks.source) continue
    if (['strong','b'].includes(mark.attrs.tag)) style.fontWeight = 'bold'
    if (['i','em'].includes(mark.attrs.tag)) style.fontStyle = 'italic'
    if (mark.attrs.tag==='u') style.textDecorationLine='underline'
    style.cssText += ';'+mark.attrs.style
  }
  value.bold = style.fontWeight==='bold' || Number(style.fontWeight)>=600
  value.italic = style.fontStyle==='italic'
  value.underline = style.textDecorationLine.includes('underline')
  value.fontFamily = style.fontFamily.split(',')[0]?.trim().replace(/^['"]|['"]$/g,'') || undefined
  value.fontSize = parseFloat(style.fontSize) || undefined
  value.color = style.color
  return {...value, ...marks.format.isInSet(annotations)?.attrs.style}
}
export function passageFormat(state:EditorState) {
  const {$from}=state.selection
  return readFormat(state.storedMarks ?? $from.nodeAfter?.marks ?? $from.marks(),$from.parent)
}
export function stylePassage(state:EditorState, patch:TextRunStyle) {
  const {from,to,empty,$from}=state.selection
  const mark = (existing:readonly Mark[]) => marks.format.create({
    style:{ ...marks.format.isInSet(existing)?.attrs.style, ...patch },
  })
  const tr = state.tr
  if (empty) return tr.addStoredMark(mark(state.storedMarks ?? $from.marks()))
  state.doc.nodesBetween(from,to,(node,pos) => {
    if (node.isText) tr.addMark(Math.max(pos,from),Math.min(pos+node.nodeSize,to),mark(node.marks))
  })
  return tr
}
export const togglePassage = (s:EditorState, key:'bold'|'italic'|'underline') =>
  stylePassage(s,{[key]:!passageFormat(s)[key]})

export function moveParagraph(state:EditorState, index:number, destination:number) {
  if (index<0 || index>=state.doc.childCount || destination<0 || destination>state.doc.childCount ||
      destination===index || destination===index+1) return
  const {doc,tr}=state
  const boundary = (count:number) => doc.content.content.slice(0,count).reduce((n,child)=>n+child.nodeSize,0)
  const start = boundary(index), size=doc.child(index).nodeSize
  const at = boundary(destination) - (destination>index ? size : 0)
  tr.delete(start,start+size).insert(at,doc.child(index))
  return tr.setSelection(passageSelection(tr.doc,at+1,at+size-1))
}

const historyLimit=80
export type PassageSession = {
  article:Passage; state:EditorState; undo:EditorState[]; redo:EditorState[]; source:string; noteSource:string
  noteHistory:WeakMap<EditorState,string>
  composing:boolean; scrollTop?:number; lastTyped?:number; pendingSource?:string; reveal?:number; selectObject?:boolean
}
export function history(session:PassageSession, action:'undo'|'redo') {
  const state=session[action].pop()
  if (!state) return
  session.noteHistory.set(session.state,session.noteSource)
  session.noteSource=session.noteHistory.get(state) ?? session.noteSource
  session[action==='undo'?'redo':'undo'].push(session.state)
  session.lastTyped=undefined
  return state
}
export function record(session:PassageSession, tr:Transaction) {
  if (!tr.docChanged) return
  // Group real typing and IME updates, never batch a paragraph move or format change into typing.
  const typing = !!tr.getMeta('composition') || tr.steps.length===1 && tr.steps[0].toJSON().stepType==='replace' &&
    tr.doc.childCount===session.state.doc.childCount && !tr.getMeta('paste') && !tr.getMeta('paragraph')
  if (!typing || session.lastTyped===undefined || tr.time-session.lastTyped>750) {
    session.undo.push(session.state)
    session.noteHistory.set(session.state,session.noteSource)
    if (session.undo.length>historyLimit) session.undo.shift()
  }
  session.redo=[]
  session.noteSource=tr.getMeta('passageTool') ?? session.noteSource
  session.lastTyped = typing ? tr.time : undefined
}

export function startPassage(article:Passage, source:string, command:(action:'undo'|'redo'|'finish'|'cancel')=>void) {
  function format(key:'bold'|'italic'|'underline') {
    return (state:EditorState,dispatch?: (tr:Transaction)=>void) => { dispatch?.(togglePassage(state,key)); return true }
  }
  const invoke = (action:Parameters<typeof command>[0]) => () => { command(action); return true }
  const state = EditorState.create({doc:article.model,selection:article.atomic ?
      NodeSelection.create(article.model,article.focus) : passageSelection(article.model,article.focus),
    plugins:[keymap({ 'Mod-b':format('bold'),'Mod-i':format('italic'),'Mod-u':format('underline'),
      Enter:splitPassage,'Shift-Enter':(state,dispatch) => {
        dispatch?.(state.tr.replaceSelectionWith(nodes.break.create()).scrollIntoView()); return true
      },'Mod-z':invoke('undo'),'Mod-y':invoke('redo'),'Shift-Mod-z':invoke('redo'),
      'Mod-Enter':invoke('finish'), Escape:invoke('finish') }),keymap(baseKeymap)]})
  return {article,state,undo:[],redo:[],source,noteSource:source,noteHistory:new WeakMap(),composing:false} as PassageSession
}

type Clip = {text:string;paragraph:PMNode;cut:boolean}
export function passageClipboard() {
  let clip:Clip|undefined
  const write = (view:EditorView,event:ClipboardEvent,cut:boolean) => {
    const {state}=view, {$from,$to}=state.selection
    if (!event.clipboardData || $from.depth!==1 || $from.parent!==$to.parent || $from.parentOffset || $to.parentOffset!==$from.parent.content.size) return false
    const paragraph=$from.parent
    clip={text:paragraph.textContent,paragraph,cut}
    event.clipboardData.setData('text/plain',clip.text)
    event.preventDefault()
    if (cut) view.dispatch(state.tr.delete($from.before(),$from.after()).setMeta('paragraph',true))
    return true
  }
  return {
    copy:(view:EditorView,event:ClipboardEvent) => write(view,event,false),
    cut:(view:EditorView,event:ClipboardEvent) => write(view,event,true),
    paste(view:EditorView,event:ClipboardEvent) {
      if (!event.clipboardData) return false
      const text=event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n')
      if (!text) return false
      const {state}=view, {tr,selection:{$from}}=state
      event.preventDefault()
      if (clip?.text===text && $from.depth===1 && (clip.cut || !/\sid\s*=/.test(clip.paragraph.attrs.open) &&
        !clip.paragraph.content.content.some(n => n.type===nodes.atom || n.marks.some(m => m.type===marks.source && /\sid\s*=/.test(m.attrs.open))))) {
        const at=$from.after()
        tr.insert(at,clip.paragraph)
        tr.setSelection(passageSelection(tr.doc,at+1,at+clip.paragraph.nodeSize-1))
        if (clip.cut) clip=undefined
      } else {
        const rows=text.split('\n').map(line => nodes.paragraph.create(null,line ? passageSchema.text(line) : null))
        tr.replaceSelection(new Slice(Fragment.fromArray(rows),1,1))
      }
      view.dispatch(tr.setMeta('paste',true).scrollIntoView())
      return true
    },
  }
}
