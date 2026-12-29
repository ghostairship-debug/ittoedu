import { syncReadAloud } from './syncReadAloud'

/** Read only the selected host's committed chain. A list component may
 * reuse its host element across records. Ignore the inactive alternate and
 * transient selection state. Do not serialize any other component props. */
export function liveReactRecord(element: Element) {
  const name = Object.keys(element).find(k => k.startsWith('__reactFiber$'))
  if (!name) return
  const path = []
  for (let item = Reflect.get(element, name); item; item = item.return) path.push(item)
  // An unchanged host may share its return chain with both alternates.
  // Follow the committed parent's children at each level, even when the
  // original host still leads to the current root.
  let parent = path.at(-1)?.stateNode?.current
  if (!parent) return
  for (let i=path.length-2;i>=0;i--) {
    const target = path[i]
    let child = parent.child
    if (!child && !target.alternate && target.return===parent) child = target
    while (child && child!==target && child!==target.alternate) child = child.sibling
    if (!child) return
    path[i] = parent = child
  }
  const ids: [string, string][] = []
  for (const item of path) {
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

export const textStart = '<script type="application/json" id="gl-live-text">'
export const hasHtmlTextOverrides = (source: string) => source.includes(textStart)

// One standalone reader for all local text, only in documents using it.
// Never replace children, event handlers or HTML.
// Recycled DOM nodes can change their record key without changing text.
// Observe just the key attributes in use. Ignore unrelated counters even
// when the app replaces their Text nodes on every tick.
export const readerStart = '<script id="gl-live-reader">(()=>{const '
const readerBody = (react: boolean, speech: boolean) =>
  'b=new Set(a.map(r=>r.before)),g=new Set(a.map(r=>r.guard?.text||r.guard?.view?.text).filter(Boolean)),k=new Set(["id"]);for(const r of a){if(r.guard?.view?.selector.includes(".")){k.add("class");k.add("aria-selected");k.add("aria-current")}for(const m of r.selector.matchAll(/\\[(data-[a-z-]+|aria-label)=/g))k.add(m[1])}' +
  (react ? 'const record=' + liveReactRecord.toString() + ';k.add("class");k.add("aria-selected");' : '') +
  'function ok(e,g){if(!g)return true;' + (react ? 'if(g.react)return record(e)===g.react;' : '') +
  'if(g.view){const s=g.view.selector;if(!views.has(s)){const v=document.querySelectorAll(s);views.set(s,v.length===1?v[0].textContent:null)}return views.get(s)===g.view.text}' +
  'for(let i=0;i<g.up;i++)e=e?.parentElement;' +
  'for(const i of g.path)e=e?.children[i];return e?.textContent===g.text}' +
  'const views=new Map;function apply(){views.clear();for(const r of a){const t=r.node;if(t&&(!t.isConnected||!t.parentElement.matches(r.selector)||!ok(t.parentElement,r.guard))){' +
  'if(t.data===r.after)' + (speech ? '{sync(t,r.before);t.data=r.before}' : 't.data=r.before;') + 'r.node=null}}' +
  'for(const r of a){if(r.guard?.view&&!ok(null,r.guard))continue;const e=document.querySelectorAll(r.selector);if(e.length!==1||!ok(e[0],r.guard))continue;' +
  'const t=Array.from(e[0].childNodes).filter(n=>n.nodeType===3)[r.index];if(t&&t.data===r.before){' +
  (speech ? 'sync(t,r.after);' : '') + 't.data=r.after;r.node=t}}}' +
  'if(!a.length)return;apply();const o=new MutationObserver(m=>(d.glRead??(f=>f()))(()=>{if(!d.isConnected)return o.disconnect();' +
  (react ? 'apply()' : 'if(m.some(x=>x.type==="attributes"||b.has(x.target.nodeValue)||g.has(x.target.nodeValue)||g.has(x.oldValue)||' +
    'Array.from(x.removedNodes).some(n=>n.firstChild||g.has(n.nodeValue))||' +
    'Array.from(x.addedNodes).some(n=>n.firstChild||g.has(n.nodeValue)||b.has(n.nodeValue))))apply()') +
  '}));o.observe(document.documentElement,{attributeFilter:[...k],childList:true,characterData:true,characterDataOldValue:!!g.size,subtree:true});' +
  'd.glTake=(s,i,v,g)=>{const n=a.findIndex(r=>r.selector===s&&r.index===i&&r.after===v&&JSON.stringify(g)===JSON.stringify(r.guard));' +
  'if(n<0)return;const r=a.splice(n,1)[0];if(!a.length)o.disconnect();return r.before}})()</script>'

// Keep the old reader recognizable in previously saved documents. Speech
// mirrors share the text reader's original-value and page/record checks.
export const reader = (react: boolean, speech = true) => readerStart +
  (speech ? '__name=f=>f,sync=(' + syncReadAloud.toString() + '),' : '') +
  'd=document.getElementById("gl-live-text"),a=JSON.parse(d.textContent).filter(r=>!r.detached),' +
  readerBody(react, speech)

// Only our exact reader writes text without touching any resource URL.
// A modified script, even with the same id, needs normal dependency analysis.
export function isHtmlTextReader(source: string, start: number, end: number) {
  if (!source.startsWith(readerStart, start)) return false
  const block = source.slice(start, end)
  return block === reader(false) || block === reader(true) || block === reader(false, false) || block === reader(true, false)
}
