import type { AnyNode, ArrayExpression, Identifier, ObjectExpression } from 'acorn'
import { readHtmlTextOverrides, writeHtmlTextOverrides, type HtmlTextOverride } from './liveEdit'
import { number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'
import type { ProgramRouteEdit } from './programRoutes'
import { collectionTabs } from './htmlCollectionTabs'
import { collectionMenus, type Menu, type MenuOwner } from './htmlCollectionMenus'

type Patch = { start:number; end:number; text:string }
type Entry = { id:string; title:string; copyId:string; deleteIssue?:string; sourceRange:{from:number;to:number} }
export type CollectionPages = {
  kind:'menu'|'tab'
  pages: Entry[]
  start?: number
  orderIssue?: string
  structureIssue?: string
  fixed?: Menu['fixed']
  /** A bare list of buttons requires confirmation from the live tab navigator. */
  requiresMount?: boolean
}
type Row = { node:ObjectExpression; fields:Map<string,AnyNode> }
type Plan = {
  collection: CollectionPages
  scriptOffset: number
  records: Row[]
  identity:string
  label:string
  menu?:Menu
  duplicatePatches?:(id:string,copyId:string)=>Patch[]
  overrides:HtmlTextOverride[]
  root?: Row[]
}

function fields(node:ObjectExpression) {
  const result = new Map<string,AnyNode>()
  for (const field of node.properties) {
    if (field.type !== 'Property' || field.kind !== 'init' || field.method) return
    const key = property(field.key, field.computed)
    if (key == null || result.has(key)) return
    result.set(key,field.value)
  }
  return result
}

// Clone only plain data. A computed initializer might run a second request,
// allocate shared state or register an event when a record is duplicated.
function plain(node:AnyNode):boolean {
  if (node.type === 'ObjectExpression') {
    const values = fields(node)
    return !!values && [...values.values()].every(plain)
  }
  if (node.type === 'ArrayExpression') return node.elements.every(n=>!!n && plain(n))
  return node.type === 'Literal' || number(node) !== undefined || string(node) != null
}

function keyFor(node:AnyNode|undefined) {
  const text = string(node)
  if (text) return text
  const n = number(node)
  if (n !== undefined && Number.isSafeInteger(n)) return String(n)
}

function fresh(value:string, used:Set<string>, suffix:string) {
  const base = value + suffix
  let next = base
  for (let i=2;used.has(next);i++) next = base + i
  return next
}

function labelMatches(visible:string, title:string, ordinal:number) {
  const normalize = (s:string)=>s.replace(/\s+/g,'')
  const text = normalize(visible)
  if (text === normalize(title)) return true
  const match = text.match(/^(\d+)[.、:：·-]?/)
  return !!match && Number(match[1]) === ordinal && text.slice(match[0].length) === normalize(title)
}

function identify(ast:Syntax, binding:Identifier, array:ArrayExpression, records:Row[], overrides:HtmlTextOverride[], parent?:MenuOwner): Plan | undefined {
  const tabs = parent ? undefined : collectionTabs(ast,binding)
  const menu = !tabs ? collectionMenus(ast,binding,records.map(r=>r.fields),parent) : undefined
  const view = tabs ?? menu
  if (!view) return
  const {identity,label} = view
  const used = new Set<string>()
  for (const {fields} of records) {
    const key = keyFor(fields.get(identity))
    if (!key || used.has(key) || !string(fields.get(label))?.trim()) return
    used.add(key)
  }
  const numeric = number(records[0].fields.get(identity)) !== undefined
  if (records.some(r => (number(r.fields.get(identity)) !== undefined) !== numeric)) return
  const next = numeric ? Math.max(...[...used].map(Number)) + 1 : 0
  if (!Number.isSafeInteger(next)) return
  const order = menu?.order ?? records.map((_,i)=>i)
  const scriptOffset = ast.script(array).offset
  const pages = order.map(index=>{
    const record = records[index]
    const id = keyFor(record.fields.get(identity))!
    let title = string(record.fields.get(label))!
    const override = overrides.find(row=>!row.detached && row.before === title &&
      menu?.owns(row.selector,id,row.guard && 'view' in row.guard ? row.guard.view.selector : undefined))
    if (override) title = override.after
    const deleteIssue = order.length === 1 ? '请保留至少一页。' : view.deleteIssue(id)
    const sourceRange = {from:scriptOffset+record.node.start,to:scriptOffset+record.node.end}
    return {id, title, copyId:numeric ? String(next) : fresh(id,used,'-copy'), deleteIssue, sourceRange}
  })
  return {
    records,menu,scriptOffset,identity,label,overrides,
    duplicatePatches:tabs?.duplicatePatches,
    collection:{kind:menu ? 'menu' : 'tab',pages,structureIssue:tabs?.structureIssue,fixed:menu?.fixed,
      requiresMount:tabs && !tabs.navigation},
  }
}

function rowsOf(array:ArrayExpression) {
  const records:Row[] = []
  for (const item of array.elements) {
    if (item?.type !== 'ObjectExpression') return
    const row = fields(item)
    if (!row || ![...row.values()].some(n=>string(n)?.trim())) return
    records.push({node:item,fields:row})
  }
  if (records.length && plain(array)) return records
}

function analyze(source:string, ast = syntax(scripts(source).inputs)) {
  const plans:Plan[] = []
  const overrides = readHtmlTextOverrides(source)
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || node.init?.type !== 'ArrayExpression' ||
        !node.init.elements.length || ast.script(node).attribute) continue
    const records = rowsOf(node.init)
    if (!records) continue
    const plan = identify(ast,node.id,node.init,records,overrides)
    if (plan) plans.push(plan)
  }
  return {plans,ast}
}

// A matching title alone must not turn an unrelated data array into pages.
// Require a real navigation binding and, when mounted, the whole live group.
let last: WeakRef<{source:string; plans:Plan[];ast:Syntax}> | undefined
function findPlan(source:string,labels?:readonly string[],owner?:string,syntaxTree?:Syntax) {
  let cached = last?.deref()
  if (cached?.source !== source) {
    cached = {source,...analyze(source,syntaxTree)}
    last = new WeakRef(cached)
  }
  const found = cached.plans.filter(({collection:{pages}})=>!labels ||
    labels.length === pages.length && pages.every((p,i)=>labelMatches(labels[i],p.title,i+1)))
  if (!labels && found.length > 1) {
    const navigable = found.filter(plan => !plan.collection.requiresMount)
    if (navigable.length === 1) return navigable[0]
  }
  if (found.length || !owner || !labels) return found.length === 1 ? found[0] : undefined
  // A child menu can include a home action and one or more companion
  // actions per child. Only the contiguous primary entries own the records.
  const {ast} = cached
  for (const plan of cached.plans) {
    if (!plan.menu) continue
    const variable = ast.parent(ast.parent(plan.records[0].node)!)
    if (variable?.type!=='VariableDeclarator' || variable.id.type!=='Identifier') continue
    for (const i of plan.menu.order) {
      const parent = plan.records[i]
      if (string(parent.fields.get(plan.label))!==owner) continue
      for (const [key,array] of parent.fields) {
        if (array.type!=='ArrayExpression') continue
        const records = rowsOf(array)
        if (!records) continue
        const child = identify(ast,variable.id,array,records,plan.overrides,{...parent,key,id:keyFor(parent.fields.get(plan.identity))!,
          siblings:plan.records.map(r=>r.fields)})
        if (!child) continue
        const {pages} = child.collection
        for (let start=0;start<=labels.length-pages.length;start++) {
          if (!pages.every((p,n)=>labelMatches(labels[start+n],p.title,n+1))) continue
          found.push({...child,root:plan.records,collection:{...child.collection,start}})
        }
      }
    }
  }
  return found.length===1 ? found[0] : undefined
}

export function inspectCollectionPages(source:string,labels?:readonly string[],owner?:string,syntaxTree?:Syntax):CollectionPages | undefined {
  return findPlan(source,labels,owner,syntaxTree)?.collection
}

function literal(text:string) {
  return JSON.stringify(text).replace(/</g,'\\u003c')
}

function replace(source:string,patches:Patch[]) {
  let cursor = source.length
  for (const {start,end,text} of patches.sort((a,b)=>b.start-a.start)) {
    if (end > cursor || start < 0 || end < start) return
    source = source.slice(0,start) + text + source.slice(end)
    cursor = start
  }
  return source
}

function descendants(node:AnyNode, visitor:(key:string,value:AnyNode)=>void) {
  if (node.type === 'ObjectExpression') for (const [key,child] of fields(node)!) {
    visitor(key,child)
    descendants(child,visitor)
  }
  if (node.type === 'ArrayExpression') for (const child of node.elements) if (child) descendants(child,visitor)
}

function clone(source:string,plan:Plan,row:Row,copyId:string,title:string) {
  const {scriptOffset:offset,identity,label,records} = plan
  const own = new Map<string,string>(), count = new Map<string,number>()
  const used = new Set<string>()
  for (const record of plan.root??records) descendants(record.node,(key,value)=>{
    const id = string(value)
    if (!id) return
    used.add(id)
    if (/^(id|uid|uuid)$/i.test(key)) count.set(id,(count.get(id)??0)+1)
  })
  used.add(copyId)
  const original = row.fields.get(identity)!
  const old = keyFor(original)!
  own.set(old,copyId)
  descendants(row.node,(key,value)=>{
    const id = string(value)
    if (value === original || !id || count.get(id) !== 1 || !/^(id|uid|uuid)$/i.test(key)) return
    const next = fresh(id,used,'-copy')
    own.set(id,next)
    used.add(next)
  })
  const edits:Patch[] = []
  const patch = (node:AnyNode,text:string)=>edits.push({start:node.start-row.node.start,end:node.end-row.node.start,text})
  patch(original, number(original) !== undefined ? copyId : literal(copyId))
  const before = string(row.fields.get(label))
  for (const [key,node] of row.fields)
    if (node !== original && (key === label || /^(label|title|name)$/.test(key) && string(node) === before)) patch(node,literal(title))
  descendants(row.node,(key,value)=>{
    const ref = string(value)
    if (value !== original && ref && own.has(ref) && /^(?:uid|uuid|id|.*Id|.*_id|target|parent)$/.test(key))
      patch(value,literal(own.get(ref)!))
  })
  const text = replace(source.slice(offset+row.node.start,offset+row.node.end),edits)
  return {text,own}
}

function reactKeys(value:string):[string,string][] | undefined {
  try {
    const props:unknown = JSON.parse(value)
    if (Array.isArray(props) && props.every(x=>Array.isArray(x) && x.length===2)) return props
  } catch { /* An opaque component key has no known local owner. */ }
}

function cloneOverrides(rows:HtmlTextOverride[],plan:Plan,entry:Entry,ids:Map<string,string>) {
  const scope = (id:string)=>':where([data-page-entry="'+id+'"] *)'
  // When we first make the shared detail template addressable, migrate
  // existing edits on its rows as well. Keep unowned edits intact.
  const scoped = plan.menu?.scope ? rows.map(row=>{
    if (row.detached || row.selector.includes('[data-page-entry=') || row.guard && !('view' in row.guard)) return row
    const marker = row.guard?.view.selector.split('.')
    const owners = plan.records.filter(record=>{
      if (marker) return [...record.fields.values()].some(n=>marker.includes(string(n)??' '))
      return [...record.fields.values()].some(n=>string(n)===row.before) && !/\[data-(?:v|key|id)="[^"]+"/.test(row.selector)
    })
    if (owners.length!==1) return row
    const id = keyFor(owners[0].fields.get(plan.identity))!
    return {...row,selector:row.selector+scope(id)}
  }) : rows
  const result = [...scoped]
  for (const row of scoped) {
    if (row.detached) continue
    let {selector,guard} = row
    if (plan.menu && !plan.root && selector.endsWith(scope(entry.id))) {
      selector = selector.replace(scope(entry.id),scope(entry.copyId))
    } else if (plan.menu?.owns(selector,entry.id,guard && 'view' in guard ? guard.view.selector : undefined)) {
      if (row.after === entry.title) continue
      selector = plan.menu.rekey(selector,entry.id,entry.copyId)
    } else {
      selector = selector.replace(/(\[data-(?:id|key|uid|uuid|v)=")([^"]+)("\])/g,
        (all,head,id,tail)=> id !== entry.id && ids.has(id) ? head+ids.get(id)+tail : all)
    }
    if (guard && 'react' in guard) {
      const props = reactKeys(guard.react)
      if (props) guard = {react:JSON.stringify(props.map(([k,v])=>[k,ids.get(v)??v]))}
    }
    if (guard && 'up' in guard) {
      const text = guard.text.replace(/[\p{L}\p{N}_-]+/gu,key=>key===entry.id ? key : ids.get(key)??key)
      if (text!==guard.text) guard = {...guard,text}
    }
    if (selector !== row.selector || JSON.stringify(guard) !== JSON.stringify(row.guard)) result.push({...row,selector,guard})
  }
  return result.length===rows.length && scoped.every((r,i)=>r===rows[i]) ? rows : result
}

export function applyCollectionPageEdit(source:string,edit:ProgramRouteEdit,labels?:readonly string[],owner?:string,
  redirect?:Record<string,string>):string | undefined {
  const plan = findPlan(source,labels,owner)
  if (!plan) return
  const {records,identity,menu,collection:{pages,structureIssue,orderIssue},scriptOffset:offset} = plan
  const ids = pages.map(p=>p.id)
  const entry = 'id' in edit ? pages.find(p=>p.id === edit.id) : undefined
  const patches:Patch[] = []
  let next = ids.slice(), overrides = plan.overrides
  const recordsById = new Map(records.map((row,i)=>[keyFor(row.fields.get(identity))!,i]))
  const slice = (node:AnyNode)=>source.slice(offset+node.start,offset+node.end)
  if (orderIssue) return
  if (edit.kind === 'order') {
    if (edit.ids.length !== ids.length || new Set(edit.ids).size !== ids.length || edit.ids.some(id=>!ids.includes(id))) return
    next = edit.ids
    if (!menu) records.forEach(({node},index)=>{
      patches.push({start:offset+node.start,end:offset+node.end,text:slice(records[recordsById.get(next[index])!].node)})
    })
  } else if (edit.kind === 'duplicate' && entry && !structureIssue) {
    const row = records[recordsById.get(entry.id)!]
    const title = edit.title?.trim() || fresh(entry.title,new Set(pages.map(p=>p.title)),' 副本')
    const {text,own} = clone(source,plan,row,entry.copyId,title)
    if (!text) return
    const at = offset+(menu ? records.at(-1)! : row).node.end
    patches.push({start:at,end:at,text:','+text},...plan.duplicatePatches?.(entry.id,entry.copyId)??[])
    if (menu?.scope) patches.push(menu.scope)
    overrides = cloneOverrides(plan.overrides,plan,entry,own)
    recordsById.set(entry.copyId,records.length)
    next.splice(next.indexOf(entry.id)+1,0,entry.copyId)
    if (menu) patches.push(...menu.copyConditions(entry.id,entry.copyId))
  } else if (edit.kind === 'delete' && entry && !structureIssue && !entry.deleteIssue) {
    const n = ids.indexOf(entry.id)
    next.splice(n,1)
    for (const link of menu?.fixed ?? []) {
      if (link.target!==entry.id) continue
      const text=redirect?.[link.key] ?? edit.redirect
      if (!text || !next.includes(text) || source.slice(link.start,link.end)!==link.target) return
      patches.push({start:link.start,end:link.end,text})
    }
    if (!menu) {
      const start = n ? records[n-1].node.end : records[0].node.start
      const end = n ? records[n].node.end : records[1].node.start
      patches.push({start:offset+start,end:offset+end,text:''})
      // A fresh duplicate may legitimately reuse the removed tab's key.
      // Its predecessor's private captions must not reappear on it.
      const removed = new Set([entry.id])
      records.forEach(({node},i)=>descendants(node,(key,value)=>{
        const id = string(value)
        if (i===n && id && /^(id|uid|uuid)$/i.test(key)) removed.add(id)
      }))
      records.forEach(({node},i)=>descendants(node,(key,value)=>{
        const id = string(value)
        if (i!==n && id && /^(id|uid|uuid)$/i.test(key)) removed.delete(id)
      }))
      const kept = overrides.filter(r=>r.detached || !r.guard || !('react' in r.guard) ||
        !reactKeys(r.guard.react)?.some(([,id])=>removed.has(id)))
      if (kept.length!==overrides.length) overrides=kept
    }
  } else return
  if (menu) patches.push(...menu.project(next.map(id=>recordsById.get(id)!)))
  const result = replace(source,patches)
  return result && overrides !== plan.overrides
    ? writeHtmlTextOverrides(result,overrides) : result
}
