import type { AnyNode, Identifier, ObjectExpression, TemplateLiteral } from 'acorn'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'
import { htmlMenuRoutes } from './v2/htmlMenuRoutes'

type Patch = {start:number;end:number;text:string}
export interface Menu {
  identity:string
  label:string
  order:number[]
  fixed:{key:string;label:string;target:string;start:number;end:number}[]
  project(order:number[]):Patch[]
  scope?:Patch
  copyConditions(from:string,to:string):Patch[]
  deleteIssue(id:string):string|undefined
  owns(selector:string,id:string,view?:string):boolean
  rekey(selector:string,id:string,copy:string):string
}

function member(node:AnyNode) {
  return node.type === 'MemberExpression' ? property(node.property,node.computed) : undefined
}

function returned(node:AnyNode) {
  if (!isFunction(node)) return
  if (node.body.type !== 'BlockStatement') return node.body
  const [statement] = node.body.body
  if (node.body.body.length === 1 && statement.type === 'ReturnStatement') return statement.argument
}

// Follow an immutable list through record projections and a destructured
// render argument. A same-named array in an unrelated lexical scope cannot
// supply the rows for an interactive menu.
function mappedLists(ast:Syntax,binding:Identifier) {
  const rows = new Set<AnyNode>([binding])
  const props = new Set<string>()
  const matches = (node:AnyNode)=>node.type==='Identifier' && rows.has(ast.bindingAt(node,node.name)!)
  for (const n of ast.nodes) {
    if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || n.init?.type !== 'CallExpression') continue
    const {callee,arguments:[fn]} = n.init
    if (callee.type!=='MemberExpression' || member(callee)!=='map' || !matches(callee.object) || !isFunction(fn)) continue
    const result = returned(fn)
    if (!result) continue
    const item = fn.params[0]
    if (item?.type !== 'Identifier') continue
    const same = (e:AnyNode)=>e.type==='Identifier' && ast.bindingAt(e,e.name)===item
    if (same(result) || result.type==='ObjectExpression' && result.properties.some(p=>p.type==='SpreadElement' && same(p.argument)) ||
        result.type==='CallExpression' && member(result.callee)==='assign' && result.arguments.some(same))
      rows.add(n.id)
  }
  for (const n of ast.nodes) {
    if (n.type!=='Property' || ast.parent(n)?.type!=='ObjectExpression' || !matches(n.value)) continue
    const key=property(n.key,n.computed)
    if (key) props.add(key)
  }
  for (const n of ast.nodes) {
    if (n.type!=='ObjectPattern' || !isFunction(ast.parent(n))) continue
    for (const p of n.properties)
      if (p.type==='Property' && p.value.type==='Identifier' && props.has(property(p.key,p.computed)??'')) rows.add(p.value)
  }
  return matches
}

function receiver(node:AnyNode,matches:(n:AnyNode)=>boolean,size:number) {
  if (node.type==='Identifier' && matches(node)) return {name:node.name,order:Array.from({length:size},(_,i)=>i)}
  if (node.type!=='ArrayExpression') return
  // The editor emits ordinary JavaScript reads from the original records.
  // Resolve them again from source, including after a hand edit or reopen.
  const order:number[] = []
  let name:string|undefined
  for (const entry of node.elements) {
    if (entry?.type!=='MemberExpression' || !entry.computed || entry.object.type!=='Identifier' ||
        !matches(entry.object) || name && entry.object.name!==name) return
    const n = number(entry.property)
    if (n===undefined || !Number.isSafeInteger(n) || n<0 || n>=size || order.includes(n)) return
    name = entry.object.name
    order.push(n)
  }
  if (name) return {name,order}
}

function fieldsOfButton(ast:Syntax,markup:TemplateLiteral,binding:Identifier) {
  const fields:{attribute?:string;key:string}[] = []
  for (const [i,value] of markup.expressions.entries()) {
    const attr = markup.quasis[i].value.raw.match(/\b(data-[\w-]+)\s*=\s*["']?$/i)
    const raw = value.type==='CallExpression' && value.arguments.length===1 ? value.arguments[0] : value
    if (raw.type!=='MemberExpression' || raw.object.type!=='Identifier' || ast.bindingAt(raw.object,raw.object.name)!==binding) continue
    const key = member(raw)
    if (key && (attr || />\s*$/.test(markup.quasis[i].value.raw))) fields.push({attribute:attr?.[1],key})
  }
  return fields
}

function attributes(input:string, offsets?:Map<string,number>) {
  return new Map(Array.from(input.matchAll(/\s(data-[\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi), m=>{
    const key=m[1].toLowerCase(), value=m[2]??m[3]??m[4]
    offsets?.set(key,offsets.has(key) ? -1 : m.index+m[0].length-value.length-Number(m[4]===undefined))
    return [key,value]
  }))
}

// Locate the selected record in a conditional detail template. Its child
// controls often carry keys local to this record, so a duplicate needs the
// parent identity too. Only the original numeric, non-user-supplied key is
// inserted. No extra nodes, listeners or duplicate program state are needed.
function scopeDetail(ast:Syntax,lists:(node:AnyNode)=>boolean,views:string[],identity:string,label:string):Patch|undefined {
  const records = new Set<AnyNode>(), props = new Set<string>()
  for (const n of ast.nodes) {
    if (n.type==='VariableDeclarator' && n.init?.type==='MemberExpression' && n.init.computed && lists(n.init.object))
      records.add(n.id)
  }
  for (const node of ast.nodes) if (node.type==='Property' && node.value.type==='Identifier' &&
      records.has(ast.bindingAt(node.value,node.value.name)!)) {
    const key = property(node.key,node.computed)
    if (key) props.add(key)
  }
  const results:Patch[] = []
  for (const node of ast.nodes) {
    if (node.type!=='ConditionalExpression' || node.test.type!=='BinaryExpression' || !['===','=='].includes(node.test.operator) ||
        !views.includes(string(node.test.left)??string(node.test.right)??'') || node.consequent.type!=='TemplateLiteral') continue
    const template = node.consequent
    const open = template.quasis[0].value.raw.match(/^\s*<[a-z][\w-]*/i)
    if (!open || template.quasis[0].value.raw.includes('data-page-entry=')) continue
    for (const value of template.expressions) {
      const n = value.type==='CallExpression' && value.arguments.length===1 ? value.arguments[0] : value
      if (n.type!=='MemberExpression' || member(n)!==label || n.object.type!=='Identifier') continue
      const record = ast.bindingAt(n.object,n.object.name)
      const prop = record && ast.parent(record)
      if (!record || !records.has(record) && !(prop?.type==='Property' && ast.parent(prop)?.type==='ObjectPattern' &&
          props.has(property(prop.key,prop.computed)??''))) continue
      const start=ast.script(template).offset+template.start+1+open[0].length
      const key = JSON.stringify(identity).replace(/</g,'\\u003c')
      results.push({start,end:start,text:' data-page-entry="$'+'{'+n.object.name+'['+key+']}"'})
      break
    }
  }
  if (results.length===1) return results[0]
}

// A condition attached to one item is also part of its duplicate. Only
// extend simple comparisons of the key on the selected record or on the
// state object used to index this list. Do not reinterpret arbitrary numbers.
function copyConditions(ast:Syntax,lists:(n:AnyNode)=>boolean,identity:string,from:string,to:string) {
  const roots = new Set<AnyNode>()
  const refs = new Set<string>(), props = new Set<string>(), globals = new Set<string>()
  function remember(expr:AnyNode) {
    if (expr.type === 'Identifier') {
      const id=ast.bindingAt(expr,expr.name)
      if (id) roots.add(id)
      else if (id===undefined) globals.add(expr.name)
    }
  }
  function related(expr:AnyNode) {
    return expr.type==='Identifier' && (roots.has(ast.bindingAt(expr,expr.name)!) ||
        globals.has(expr.name) && ast.bindingAt(expr,expr.name)===undefined) ||
      expr.type==='MemberExpression' && expr.object.type==='ThisExpression' && refs.has(member(expr)??'')
  }
  for (const n of ast.nodes) {
    if (n.type !== 'MemberExpression' || !n.computed || !lists(n.object)) continue
    if (n.property.type==='MemberExpression' && member(n.property)===identity) remember(n.property.object)
    const owner=ast.parent(n)
    if (owner?.type==='VariableDeclarator') remember(owner.id)
  }
  for (const id of roots) {
    const variable = ast.parent(id)
    if (variable?.type==='VariableDeclarator' && variable.init?.type==='MemberExpression' && variable.init.object.type==='ThisExpression') {
      const key = member(variable.init)
      if (key) refs.add(key)
    }
    const params = ast.parent(id)
    if (!isFunction(params) || params.type!=='FunctionDeclaration' || !params.id) continue
    const index = params.params.findIndex(p=>p===id)
    for (const n of ast.nodes)
      if (n.type==='CallExpression' && n.callee.type==='Identifier' && ast.bindingAt(n,n.callee.name)===params.id && n.arguments[index])
        remember(n.arguments[index])
  }
  for (const n of ast.nodes) {
    if (n.type==='VariableDeclarator' && n.init && related(n.init)) remember(n.id)
    if (n.type==='Property' && related(n.value) && ast.parent(n)?.type==='ObjectExpression') {
      const key = property(n.key,n.computed)
      if (key) props.add(key)
    }
  }
  for (const n of ast.nodes)
    if (n.type==='ObjectPattern' && isFunction(ast.parent(n))) for (const p of n.properties)
      if (p.type==='Property' && props.has(property(p.key,p.computed)??'')) remember(p.value)
  const patches:Patch[] = []
  for (const n of ast.nodes) {
    if (n.type!=='BinaryExpression' || !['===','==','!==','!='].includes(n.operator)) continue
    const [expr,candidate] = n.left.type==='MemberExpression' ? [n.left,n.right] : [n.right,n.left]
    if (expr.type!=='MemberExpression' || member(expr)!==identity || !related(expr.object) ||
      String(number(candidate)??string(candidate))!==from) continue
    const op = n.operator.startsWith('!') ? '&&' : '||'
    const next = number(candidate)!==undefined ? to : JSON.stringify(to).replace(/</g,'\\u003c')
    const offset = ast.script(n).offset
    patches.push({start:offset+n.start,end:offset+n.end,text:'('+ast.source(n)+op+ast.source(expr)+n.operator+next+')'})
  }
  return patches
}

export type MenuOwner = { key:string; fields:Map<string,AnyNode>; node:ObjectExpression; id:string; siblings: Map<string,AnyNode>[] }

// Nested menus are normally derived from the selected parent, while other
// actions continue to read its child records by stored index. Keep the order
// local to this parent and project only where the display rows are built.
function childOrder(ast:Syntax,parent:MenuOwner,lists:(node:AnyNode)=>boolean,count:number) {
  const {key,fields,node} = parent
  if (!/^[\w$]+$/.test(key)) return
  const name = key+'Order', saved = fields.get(name)
  if (saved && saved.type!=='ArrayExpression') return
  const order:number[] = []
  if (saved) {
    for (const element of saved.elements) {
      const i = number(element)
      if (i===undefined || !Number.isInteger(i) || i<0 || i>=count || order.includes(i)) return
      order.push(i)
    }
  } else for (let i=0;i<count;i++) order.push(i)
  const sources:AnyNode[] = []
  for (const n of ast.nodes) {
    if (n.type!=='Property' || property(n.key,n.computed)!==key || n.value.type!=='CallExpression' ||
      n.value.callee.type!=='MemberExpression' || member(n.value.callee)!=='map') continue
    const source = n.value.callee.object
    const list = source.type==='ConditionalExpression' ? source.alternate : source
    if (list.type!=='MemberExpression' || member(list)!==key || list.object.type!=='Identifier') continue
    const part = ast.bindingAt(list.object,list.object.name)
    const declaration = part && ast.parent(part)
    if (declaration?.type!=='VariableDeclarator' || declaration.init?.type!=='MemberExpression' ||
        !declaration.init.computed || !lists(declaration.init.object)) continue
    sources.push(source)
  }
  if (sources.length!==1 || !order.length) return
  const source = sources[0]
  const list = source.type==='ConditionalExpression' ? source.alternate : source
  if (list.type!=='MemberExpression' || list.object.type!=='Identifier') return
  const field = list.object.name + '.' + name
  const item = list.object.name==='index' ? 'position' : 'index'
  const projection = field+'?'+field+'.map('+item+'=>'+ast.source(list)+'['+item+']):'+ast.source(list)
  if (source!==list ? ast.source(source)!==projection : parent.siblings.some(f=>f.has(name))) return
  function project(next:number[]) {
    const offset = ast.script(node).offset
    const out:Patch[] = []
    if (source===list) {
      const pos = ast.script(source).offset
      out.push({start:pos+source.start,end:pos+source.end,text:'('+projection+')'})
    }
    const start = offset+(saved?.start??node.start+1)
    out.push({start,end:saved ? offset+saved.end : start,text:saved ? JSON.stringify(next) : JSON.stringify(name)+':'+JSON.stringify(next)+','})
    return out
  }
  return {order,project}
}

export function collectionMenus(ast:Syntax,binding:Identifier,records:Map<string,AnyNode>[],parent?:MenuOwner):Menu|undefined {
  const routes = htmlMenuRoutes(ast).filter(r=>!r.home)
  if (!routes.length) return
  const matches = mappedLists(ast,binding)
  const child = parent && childOrder(ast,parent,matches,records.length)
  if (parent && !child) return
  const mapped = parent ? (node:AnyNode)=>{
    if (node.type!=='Identifier') return false
    const arg = ast.bindingAt(node,node.name)
    const p = arg && ast.parent(arg)
    return !!p && p.type==='Property' && ast.parent(p)?.type==='ObjectPattern' && property(p.key,p.computed)===parent.key
  } : matches
  const displays:{at:AnyNode;name:string;order:number[]}[] = []
  const candidates:{identity:string;label:string;attribute:string;action:string;value:string;order:number[]}[] = []
  const ids = records.map((r,i)=>i)
  for (const n of ast.nodes) {
    if (n.type!=='CallExpression' || n.callee.type!=='MemberExpression' || member(n.callee)!=='map') continue
    const fn = n.arguments[0], body=returned(fn)
    if (!isFunction(fn) || body?.type!=='TemplateLiteral' || fn.params[0]?.type!=='Identifier') continue
    const at = n.callee.object
    const list = receiver(at,mapped,records.length)
    if (!list) continue
    displays.push({at,...list})
    const template = body.quasis.map(q=>q.value.raw).join('{}')
    const button = template.match(/<button\b[^>]*>/i)
    if (!button) continue
    const attrs = attributes(button[0])
    for (const route of routes) {
      const action = 'data-'+route.key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())
      if (attrs.get(action)!==route.value) continue
      const fields = fieldsOfButton(ast,body,fn.params[0])
      const label = fields.find(f=>!f.attribute)?.key
      const target = fields.find(f=>f.attribute && attrs.get(f.attribute)==='{}')
      if (!label || !target?.attribute || target.key===label || !records.every((r,i)=>number(r.get(target.key))===i)) continue
      candidates.push({identity:target.key,attribute:target.attribute,action,value:route.value,label,order:list.order})
    }
  }
  if (candidates.length!==1) return
  const {identity,label,attribute,action,value,order} = candidates[0]
  if (displays.some(d=>d.order.join()!==order.join())) return
  const linked = new Set<string>(), fixed:Menu['fixed']=[]
  for (const n of ast.nodes) {
    if (n.type!=='TemplateElement' && n.type!=='Literal') continue
    const literal = n.type==='Literal'
    const raw = literal ? string(n) : ast.source(n)
    if (!raw || !raw.includes(action)) continue
    for (const match of raw.matchAll(/<button\b[^>]*>/gi)) {
      const offsets=new Map<string,number>()
      const attrs = attributes(match[0],offsets), id = attrs.get(attribute)
      if (attrs.get(action)!==value || !id || !/^\d+$/.test(id)) continue
      // Only retarget a literal numeric destination on this action. A
      // child menu shares its template across parents, so its link cannot
      // be rewritten for one parent. Escaped literals have different spans.
      const local=offsets.get(attribute)!
      if (parent || local<0 || offsets.get(action)===-1 || ast.script(n).attribute ||
          literal && ast.source(n).slice(1,-1)!==raw) { linked.add(id); continue }
      const start=ast.script(n).offset+n.start+Number(literal)+match.index+local
      const caption=raw.slice(match.index+match[0].length).match(/^([^<]{1,60})<\/button\s*>/i)?.[1].trim()
      fixed.push({key:'link-'+start,label:caption||'固定入口 '+(fixed.length+1),target:id,start,end:start+id.length})
    }
  }
  const selectorFor = (id:string)=>'['+attribute+'="'+id+'"]'
  return {
    identity,label,order:child?.order??order,fixed,
    scope:parent ? undefined : scopeDetail(ast,matches,routes.find(r=>r.value===value)!.views,identity,label),
    owns:(selector,id,view)=>selector.includes('['+action+'="'+value+'"]') && selector.includes(selectorFor(id)) &&
      (!parent || (selector.includes('[data-page-entry=') ? selector.includes('[data-page-entry="'+parent.id+'"]') :
        !view || [...parent.fields.values()].some(n=>view.split('.').includes(string(n)??' ')))),
    rekey:(selector,id,copy)=>selector.replace(selectorFor(id),selectorFor(copy)),
    deleteIssue:id=>linked.has(id) ? '原网页还有固定入口指向此页，请先改接入口。' : undefined,
    copyConditions:(from,to)=>parent ? [] : copyConditions(ast,matches,identity,from,to),
    // Leave numeric keys, persisted state and historical lookups alone. Only
    // change the enumeration used to draw the menu and its companion lists.
    project:child?.project??(next=>displays.map(({at,name})=>{
      const offset=ast.script(at).offset
      const natural = next.length>=ids.length && next.every((n,i)=>i===n)
      return {start:offset+at.start,end:offset+at.end,text:natural ? name : '['+next.map(i=>name+'['+i+']').join(',')+']'}
    })),
  }
}
