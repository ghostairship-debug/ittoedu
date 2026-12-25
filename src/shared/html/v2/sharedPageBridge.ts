import type { AnyNode } from 'acorn'
import { number, property, string, type Syntax } from '../programRouteSyntax'
import { domPageSetter } from '../domPageCursor'
import { inspectDOMPages } from '../htmlDOMPages'
import { routeSource } from '../programRouteSource'
import { programPageControl, innerPageControls } from '../preview/htmlInnerPages'
import { htmlPanelNavigation, htmlTabNavigation, panelTurns } from './htmlPanelNavigation'
import { revealSlides } from './glxRevealSlides'
import { previewPageRoutes } from './previewPageRoutes'
import { sharedMenuControl } from './sharedMenuControl'
import { instrumentMenuGuards } from './htmlMenuRoutes'

type Kind = 'program' | 'menu' | 'tab' | 'slide' | 'reveal'
type Control = {
  current(): number | undefined
  show(index:number, key?:string): unknown
}
type Plan = ReturnType<typeof previewPageRoutes>

// A guard may live one level above the setter, in the actual forward
// button. Require one direct relative call, optionally after a refusal.
// Keep a guarded form's own answer/score updates on that successful path.
// Never infer a command from a caption or an ID.
function stepButton(ast:Syntax, call:AnyNode) {
  const fn = ast.enclosing(call)
  if (!fn || fn.type !== 'FunctionExpression' && fn.type !== 'ArrowFunctionExpression' || fn.async) return
  if (fn.body !== call) {
    if (fn.body.type !== 'BlockStatement') return
    const statements = fn.body.body
    const step = statements.findIndex(s => s.type === 'ExpressionStatement' && s.expression === call ||
      s.type === 'ReturnStatement' && s.argument === call)
    if (step < 0) return
    if (statements.length > 1) {
      const gate = statements[0]
      if (!step || gate.type !== 'IfStatement' || gate.alternate || call.type !== 'CallExpression') return
      const exit = gate.consequent
      if (exit.type !== 'ReturnStatement' &&
        !(exit.type === 'BlockStatement' && exit.body.at(-1)?.type === 'ReturnStatement')) return
      const setter = ast.ref(call.callee)
      if (!setter || ast.nodes.some(node=>node !== call && node.type === 'CallExpression' &&
        node.start > fn.start && node.end < fn.end && ast.script(node) === ast.script(fn) &&
        ast.ref(node.callee) === setter)) return
    }
  }
  const owner = ast.parent(fn)
  if (owner?.type === 'AssignmentExpression' && owner.operator === '=' && owner.right === fn &&
    owner.left.type === 'MemberExpression' && property(owner.left.property,owner.left.computed) === 'onclick')
    return owner.left.object
  if (owner?.type === 'CallExpression' && owner.arguments[1] === fn && string(owner.arguments[0]) === 'click' &&
    owner.callee.type === 'MemberExpression' && property(owner.callee.property,owner.callee.computed) === 'addEventListener')
    return owner.callee.object
}

// A DOM slideshow can derive the page count from the DOM and clamp its
// cursor. Reuse the same binding analysis that owns structural edits.
function slidePlan(source:string,ast:Syntax,count?:number):Plan|undefined {
  count ??= inspectDOMPages(source,undefined,'slide')?.pages.length
  if (!count) return
  const selectors = new Set<string>()
  for (const node of ast.nodes) {
    if (node.type !== 'CallExpression') continue
    const value = string(node.arguments[0])
    if (value && /^(?:(?:section|article)?\.slide|section|article)$/.test(value)) selectors.add(value)
  }
  for (const selector of selectors) {
    const setter = domPageSetter(ast,count,selector)
    if (!setter) continue
    const {fn,write} = setter
    if (fn.type !== 'FunctionDeclaration' || !fn.id || ast.script(fn).attribute ||
      write.left.type !== 'Identifier') continue
    const name = fn.id.name, position = write.left.name
    const binding = ast.parent(fn)?.type === 'Program' && !ast.script(fn).module ? undefined :
      { name, offset:ast.script(fn).offset+fn.end, cursor:position }
    const program = {name,selector,bound:!!binding,titles:Array.from({length:count},(_,i)=>String(i+1))}
    return { program, binding, position, menu:[],cursor:'undefined' }
  }
}

// The author still executes the complete action, including all its guards.
// Tag a verified relative argument only. Absolute links to an adjacent page
// must continue to address their own destinations in a mixed presentation.
function instrument(source:string, ast:Syntax, routes:Plan) {
  const { binding, position, program } = routes
  const write = routeSource(source,ast)
  if (binding) {
    const { offset, name, cursor } = binding
    const text = ';globalThis[Symbol.for("guoling.glx.innerPage")]=['+name+',()=>'+cursor+'];'
    write.patches.push({start:offset,end:offset,text})
  }
  function unit(node:AnyNode):boolean {
    return node.type === 'ConditionalExpression' ? unit(node.consequent) && unit(node.alternate)
      : Math.abs(number(node) ?? 0) === 1
  }
  function mark(arg: AnyNode) {
    if (arg.type === 'ConditionalExpression') {
      mark(arg.consequent)
      mark(arg.alternate)
    } else if (arg.type === 'BinaryExpression' && (arg.operator === '+' || arg.operator === '-') &&
      ast.source(arg.left) === position && unit(arg.right)) {
      write.replace(arg, 'globalThis[Symbol.for("guoling.pages")].step('+ast.source(arg)+')')
      const unitStep = number(arg.right)
      if (unitStep) return unitStep * (arg.operator === '+' ? 1 : -1)
    }
  }
  if (program && position) for (const node of ast.nodes) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' ||
      node.callee.name !== program.name || node.arguments.length !== 1 ||
      ast.bindingAt(node,'globalThis') || ast.bindingAt(node,'Symbol')) continue
    const id = ast.bindingAt(node,program.name), fn = id && ast.parent(id)
    if (fn?.type !== 'FunctionDeclaration' || !fn.id ||
      (binding ? ast.script(fn).offset + fn.end !== binding.offset : ast.parent(fn)?.type !== 'Program')) continue
    const direction = mark(node.arguments[0])
    const button = direction && stepButton(ast,node)
    if (button && button.type !== 'Super') {
      write.replace(button,'globalThis[Symbol.for("guoling.pages")].button(('+ast.source(button)+'),'+direction+')')
    }
  }
  return write.apply() ?? source
}

// Serialized into a frame. This is the same endpoint for live editing,
// presentation and standalone delivery. It owns no copy of the page list.
function connect(kind: Kind, mount:(changed:()=>void)=>Control) {
  let control: Control | undefined, last: number | undefined, busy = false
  let pending: {target:number; relative:number} | undefined, scheduled = false
  const buttons = new Map<number,Set<HTMLButtonElement>>()
  function button(node:unknown, direction:number) {
    if (node instanceof HTMLButtonElement && (!node.form || node.type === 'button')) {
      const list = buttons.get(direction) ?? new Set<HTMLButtonElement>()
      for (const prev of list) if (!prev.isConnected) list.delete(prev)
      list.add(node)
      buttons.set(direction,list)
    }
    return node
  }
  function current() {
    try { return control?.current() } catch { return undefined }
  }
  function sync() {
    scheduled = false
    if (!control || busy) return
    const index = current(), request = pending
    pending = undefined
    if (index === last || index === undefined && kind !== 'menu') return
    last = index
    const relative = request && index === request.target ? request.relative : undefined
    parent.postMessage({type:'glx.view.changed',index,relative},'*')
  }
  function changed() {
    if (!busy && !scheduled) {
      scheduled = true
      queueMicrotask(sync)
    }
  }
  function step(target:number) {
    const before = current()
    if (!busy && before !== undefined && Math.abs(target-before) === 1) {
      pending = {target,relative:target-before}
      changed()
    }
    return target
  }
  async function show(index:number,key?:string,relative?:1|-1) {
    if (busy || !control || !Number.isSafeInteger(index) || index < 0) return false
    busy = true
    pending = undefined
    try {
      if (relative) {
        const before = current()
        if (index === before) return true
        const list = buttons.get(relative)
        if (list && before !== undefined && index-before === relative) {
          const controls = [...list].filter(node=>node.isConnected && node.checkVisibility?.() !== false)
          if (controls.length !== 1 || controls[0].matches(':disabled,[aria-disabled=true]')) return false
          controls[0].click()
          return current() === index
        }
      }
      return !!(await control.show(index,key)) && current() === index
    } catch { return false }
    finally { last = current(); busy = false }
  }
  Reflect.set(globalThis, Symbol.for('guoling.pages'), {current,show,step,button})
  addEventListener('message', event => {
    if (event.source !== parent) return
    const port = event.ports[0]
    if (!port) return
    const message = event.data
    if (message?.type === 'glx.view.current') port.postMessage(current())
    if (message?.type === 'glx.view.show') void show(message.index,message.key,message.relative).then(ok => port.postMessage(ok))
  })
  function start() {
    control = mount(changed)
    last = current()
    if (kind === 'menu') return
    // Observe mounted state, including script-driven changes. Never poll an
    // idle page or run a control to discover what it does.
    const observer = new MutationObserver(changed)
    observer.observe(document,{subtree:true,childList:true,
      attributeFilter:['class','hidden','aria-hidden','aria-selected','aria-current']})
    for (const name of ['click','keydown','change']) addEventListener(name,changed)
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded',start,{once:true})
  else start()
}

function panelControl(kind:Kind, panels: Pick<ReturnType<typeof htmlPanelNavigation>,'read'|'locate'>) {
  const read = () => panels.read().filter(item=>item.kind===kind)
  function current() {
    const i = read().findIndex(row=>row.active)
    if (i>=0) return i
  }
  async function show(index:number) {
    // Frameworks can mount their tablist after the frame's load event.
    // Wait for the control, never retry an actual click or a refused turn.
    for (const delay of [0,16,32,64,128,256,256,256,256]) {
      if (delay) await new Promise<void>(resolve=>setTimeout(resolve,delay))
      const item = read()[index]
      if (item) return panels.locate(index,item)
    }
    return false
  }
  return {current,show}
}

function deckControl(pages:ReturnType<typeof innerPageControls>) {
  function current() {
    const i = pages.read().findIndex(row=>row.active)
    if (i>=0) return i
  }
  function show(index:number) {
    const item = pages.read()[index]
    return item && pages.locate({index,item})
  }
  return {current,show}
}

export function sharedPageBridge(source:string,kind:Kind,keys?:readonly (string|undefined)[]|Record<number,string>) {
  let ast:Syntax|undefined
  // A known tab collection or Reveal deck uses the mounted DOM exclusively.
  // Do not parse a second copy of a bundled application to find a setter.
  const preview:Plan = kind === 'tab' || kind === 'reveal'
    ? {program:undefined,menu:[],cursor:'undefined',position:undefined,binding:undefined}
    : previewPageRoutes(source,undefined,value=>{ast=value})
  const routes = kind === 'slide' && ast && !preview.program
    ? slidePlan(source,ast,Array.isArray(keys) ? keys.length : undefined) ?? preview : preview
  const { program, menu, cursor } = routes
  const json = (data:unknown)=>JSON.stringify(data).replaceAll('<','\\u003c')
  let mount:string
  if (program && (kind === 'program' || kind === 'slide')) {
    const data = json({...program,titles:{length:program.titles.length}})
    const turns = program.selector ? '('+panelTurns.toString()+')(document)' : '{}'
    mount = '()=>{const p=('+programPageControl.toString()+')('+data+','+turns+',readCursor);return {current:p.current,show:p.navigate}}'
    if (ast) source = instrument(source,ast,routes)
  } else if (kind === 'menu') {
    if (ast) source = instrumentMenuGuards(source,ast,menu)
    const ids = keys && Object.values(keys).some(Boolean) ? ','+json(keys) : ''
    mount = 'changed=>('+sharedMenuControl.toString()+')('+json(menu)+',changed'+ids+')'
  } else if (kind === 'reveal') {
    mount = '()=>('+deckControl.toString()+')(('+innerPageControls.toString()+')(null,{read:()=>[]},null,('+revealSlides.toString()+')))'
  } else {
    const panels = kind === 'tab' ? 'tabs' : '('+htmlPanelNavigation.toString()+')(document,turns,[],undefined,tabs)'
    const navigation = kind === 'tab' && inspectDOMPages(source,undefined,'tab')?.navigation
    mount = '()=>{const turns=('+panelTurns.toString()+')(document),tabs=('+htmlTabNavigation.toString()+
      ')(document,turns'+(navigation ? ','+json(navigation) : '')+');return ('+panelControl.toString()+')('+json(kind)+','+panels+')}'
  }
  const script = (';((readCursor)=>{const __name=fn=>fn;('+connect.toString()+')('+json(kind)+','+mount+');})('+cursor+');')
    .replace(/<\/script/gi,'<\\/script')
  return {source,script,routes}
}
