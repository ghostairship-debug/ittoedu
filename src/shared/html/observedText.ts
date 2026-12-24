import type { AnyNode } from 'acorn'
import { escapeHtmlText } from './htmlSourceEscaping'
import { decodeHtmlEntities } from './htmlSourceScanner'
import { instanceCaption, instanceTextField, instanceTextHosts, instanceTextSetup, literalOwner } from './instanceText'
import { jsonTextSources, observeJsonRecords } from './jsonTextRecords'
import { mappedMarkup, projectedRecords } from './mappedTextRecords'
import { observedShadowTextField } from './observedShadowText'
import type { ObservedText } from './observedTextSchema'
import { authoredTextScripts, textSinkRegions } from './observedTextSources'
import { writeProgramValue } from './programDataRows'
import { isFunction, property, string, syntax } from './programRouteSyntax'
import { observeMutations } from './v2/glxTextWriter'

export { observedTextSchema, type ObservedText } from './observedTextSchema'

const bridge = '__guolingText'
const api = 'globalThis.' + bridge
type SourceField = { key: string; node: AnyNode; value: string }
type Writer = { node: AnyNode; prop: string; keys: Set<string>; literals: Set<number> }
type Change = { start: number; end: number; code: string }
const encode = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

// The same traversal is used when the preview is built and on the current
// draft at commit. Only script ordinals travel through the frame. Static
// analysis identifies possible fields; the live receiver selects one.
function plan(html: string) {
  if (!/textContent|innerText|innerHTML/.test(html) || html.includes(api)) return
  const ast = syntax(authoredTextScripts(html).filter(s => !s.attribute))
  const start = (n: AnyNode) => ast.script(n).offset + n.start
  const end = (n: AnyNode) => ast.script(n).offset + n.end
  const generated = textSinkRegions(html)
  const nodes = generated.length ? ast.nodes.filter(n => !generated.some(r => start(n) >= r.start && end(n) <= r.end)) : ast.nodes
  const source = (n: AnyNode) => '(' + ast.source(n) + ')'
  const writers: Writer[] = [], changes: Change[] = []
  const literals: SourceField[] = []
  const literalIds = new Map<AnyNode, number>()
  const records: { node?: AnyNode; fields: SourceField[]; jsonOffset?: number }[] = [{ fields: literals }]
  const json = jsonTextSources(html, ast)
  const calls = new Map<AnyNode, Map<number, Set<Writer>>>()
  // A function may be copied to a frame or worker without the bridge. Pick
  // the expression before evaluating its receiver or arguments. A fallback
  // on the result would repeat writes returning null or undefined.
  const statements = new Set(nodes.filter(n => n.type === 'ExpressionStatement' &&
    ['Program', 'BlockStatement', 'SwitchCase', 'StaticBlock'].includes(ast.parent(n)?.type ?? ''))
    .map(start))
  const add = (node: AnyNode, code: string) => {
    const from = start(node)
    // A leading parenthesis can otherwise join a semicolon-free statement.
    const prefix = statements.has(from) ? ';' : ''
    const guarded = node.type === 'ObjectExpression' || node.type === 'ArrayExpression'
      ? code : '(' + api + '?' + code + ':' + source(node) + ')'
    changes.push({ start: from, end: end(node), code: prefix + guarded })
  }
  const raw = (node: AnyNode) => api + '.raw(' + source(node) + ')'
  const wrap = (node: AnyNode, prefix: string, suffix: string) => {
    changes.push({ start: start(node), end: start(node), code: (statements.has(start(node)) ? ';' : '') + prefix },
      { start: end(node), end: end(node), code: suffix })
  }

  function value(node: AnyNode, targets: Set<Writer>, allowArgument: boolean, wholeRuns = false): string | undefined {
    const binding = node.type === 'Identifier' && ast.bindingAt(node, node.name)
    const owner = binding && ast.parent(binding)
    const declaration = owner && ast.parent(owner)
    const literal = owner && owner.type === 'VariableDeclarator' && owner.id === binding && owner.init &&
      declaration && declaration.type === 'VariableDeclaration' && declaration.kind === 'const' ? owner.init : node
    const text = string(literal)
    if (text != null) {
      const field = literalIds.get(literal) ?? literals.push({ key: '', node: literal, value: text }) - 1
      literalIds.set(literal, field)
      for (const target of targets) target.literals.add(field)
      const owner = node === literal && literalOwner(ast, node)
      return api + '.literal(' + source(node) + ',' + field + (owner ? ',' + owner.name : '') + ')'
    }
    if (node.type === 'MemberExpression' && !node.optional && node.object.type !== 'Super' &&
        node.property.type !== 'PrivateIdentifier') {
      const key = property(node.property, node.computed)
      if (!key && !node.computed) return
      for (const target of targets) target.keys.add(key ?? '*')
      return api + '.get(' + source(node.object) + ',' + (key ? encode(key) : source(node.property)) + ')'
    }
    if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '??') &&
        node.left.type === 'MemberExpression' && string(node.right) != null) {
      const read = value(node.left, targets, allowArgument)
      if (read) return '((t)=>t.value' + (node.operator === '??' ? '!=null' : '') + '?t:' +
        value(node.right, targets, allowArgument) + ')(' + read + ')'
    }
    if (node.type === 'ConditionalExpression') {
      const yes = value(node.consequent, targets, allowArgument), no = value(node.alternate, targets, allowArgument)
      if (yes || no) return '(' + source(node.test) + '?' + (yes ?? raw(node.consequent)) + ':' + (no ?? raw(node.alternate)) + ')'
    }
    // A helper such as add(label, detail) can create many same-looking
    // buttons. Record the actual invocation, not a search for its arguments.
    if (allowArgument && node.type === 'Identifier') {
      const fn = owner
      if (!binding || binding.type !== 'Identifier' || !fn || !isFunction(fn) || fn.async || fn.generator ||
          fn !== ast.enclosing(node) || !fn.params.includes(binding) ||
          fn.params.some(p => p.type !== 'Identifier' && !(json && p.type === 'AssignmentPattern' && p.left.type === 'Identifier'))) return
      const holder = ast.parent(fn), decl = holder && ast.parent(holder)
      const id = fn.type === 'FunctionDeclaration' ? fn.id : json && holder?.type === 'VariableDeclarator' &&
        holder.init === fn && decl?.type === 'VariableDeclaration' && decl.kind === 'const' ? holder.id : undefined
      if (id?.type !== 'Identifier' || ast.bindingAt(node, id.name) !== id) return
      const index = fn.params.indexOf(binding)
      if (nodes.some(n => {
        if (n.type !== 'Identifier' || n === binding || n.start < fn.start || n.end > fn.end || ast.script(n) !== ast.script(fn)) return false
        // In a non-strict function arguments[i] can reassign a parameter.
        if (n.name === 'arguments') return true
        if (n.name !== binding.name || ast.bindingAt(n, n.name) !== binding) return false
        const parent = ast.parent(n)
        if (parent?.type === 'AssignmentExpression' || parent?.type === 'AssignmentPattern' ||
            parent?.type === 'ForOfStatement' || parent?.type === 'ForInStatement') return parent.left === n
        return parent?.type === 'UpdateExpression' || parent?.type === 'ArrayPattern' || parent?.type === 'RestElement' ||
          parent?.type === 'Property' && ast.parent(parent)?.type === 'ObjectPattern'
      })) return
      const params = calls.get(id) ?? new Map<number, Set<Writer>>()
      params.set(index, new Set([...(params.get(index) ?? []), ...targets]))
      calls.set(id, params)
      return api + '.argument(' + id.name + ',' + index + ',' + source(node) + ')'
    }
    // Preserve the actual JS + operation. Only complete text-node segments
    // of string concatenations can become independently editable.
    if (json && node.type === 'BinaryExpression' && node.operator === '+' && [...targets].every(t => t.prop !== 'innerHTML')) {
      // A decoration can appear or disappear on redraw. Only a field that
      // actually supplied the entire displayed string can be written back.
      const read = (part: AnyNode) => part.type === 'MemberExpression' && value(part, targets, allowArgument)
      const left = read(node.left), right = read(node.right)
      if (left || right) return api + '.add(' + (left || raw(node.left)) + ',' + (right || raw(node.right)) + ',true)'
    }
    if (node.type === 'BinaryExpression' && node.operator === '+' && [...targets].every(t => t.prop === 'innerHTML')) {
      const left = value(node.left, targets, allowArgument), right = value(node.right, targets, allowArgument)
      if (left || right) return api + '.add(' + (left ?? raw(node.left)) + ',' + (right ?? raw(node.right)) + ')'
    }
    if (node.type === 'TemplateLiteral' && [...targets].every(t => t.prop === 'innerHTML')) {
      const parts: string[] = []
      for (const [i, q] of node.quasis.entries()) {
        if (q.value.cooked == null) return
        parts.push(api + '.raw(' + encode(q.value.cooked) + ')')
        if (node.expressions[i]) {
          // Attribute expressions in repeated markup can read arbitrary
          // dictionary keys. Do not register every unrelated literal for them.
          const next = node.quasis[i + 1]?.value.cooked
          const standalone = (!q.value.cooked || q.value.cooked.endsWith('>')) && (!next || next.startsWith('<'))
          const t = (!wholeRuns || standalone) && value(node.expressions[i], targets, allowArgument) || raw(node.expressions[i])
          parts.push(api + '.asString(' + t + ')')
        }
      }
      return api + '.join([' + parts.join(',') + '])'
    }
  }
  for (const node of nodes) {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression' ||
        node.left.object.type === 'Super' || ast.bindingAt(node, 'globalThis') !== undefined) continue
    const prop = property(node.left.property, node.left.computed)
    if (!prop || !['textContent', 'innerText', 'innerHTML'].includes(prop)) continue
    const writer: Writer = { node, prop, keys: new Set(), literals: new Set() }
    const targets = new Set([writer])
    const result = value(node.right, targets, true) ?? (prop === 'innerHTML' &&
      mappedMarkup(ast, node.right, api, template => value(template, targets, false, true), add))
    if (!result) continue
    const hosts = node.right.type === 'MemberExpression' ? instanceTextHosts(ast, node) : []
    const id = writers.push(writer) - 1
    add(node, api + '.write(' + source(node.left.object) + ',' + encode(prop) + ',' + id + ',' + result +
      (hosts.length ? ',[' + hosts.join(',') + ']' : '') + ')')
  }
  if (!writers.length) return
  if (calls.size) for (const node of nodes) {
    if (node.type !== 'CallExpression' || node.optional || node.callee.type !== 'Identifier' ||
        ast.bindingAt(node, 'globalThis') !== undefined || node.arguments.some(n => n.type === 'SpreadElement')) continue
    const binding = ast.bindingAt(node, node.callee.name)
    const params = binding && calls.get(binding)
    if (!params) continue
    const args = node.arguments.map((arg, i) => {
      const targets = params.get(i)
      return targets && value(arg, targets, false) || raw(arg)
    })
    add(node, api + '.call(' + node.callee.name + ',[' + args.join(',') + '])')
  }
  const keys = new Set(writers.flatMap(w => [...w.keys]))
  const tracked = new Set<string>()
  const register = (row: (typeof records)[number]) => {
    for (const f of row.fields) tracked.add(f.key)
    return records.push(row) - 1
  }
  if (keys.size) for (const node of nodes) {
    if (node.type !== 'ObjectExpression' && node.type !== 'ArrayExpression') continue
    const owner = ast.parent(node)
    if (owner?.type !== 'VariableDeclarator' && owner?.type !== 'ArrayExpression' && owner?.type !== 'Property' &&
        owner?.type !== 'ReturnStatement' && !(owner?.type === 'ArrowFunctionExpression' && owner.body === node) &&
        !(owner?.type === 'AssignmentExpression' && owner.operator === '=' && owner.right === node)) continue
    if (ast.bindingAt(node, 'globalThis') !== undefined) continue
    const fields: SourceField[] = []
    const names = new Set<string>()
    const items = node.type === 'ObjectExpression' ? node.properties : node.elements
    for (const [i, part] of items.entries()) {
      if (!part || part.type === 'SpreadElement') { fields.length = 0; break }
      const key = part.type === 'Property' ? property(part.key, part.computed) : String(i)
      if (!key || names.has(key)) { fields.length = 0; break }
      names.add(key)
      const item = part.type === 'Property' ? part.value : part
      const text = string(item)
      if (text != null && (keys.has(key) || keys.has('*'))) fields.push({ key, node: item, value: text })
    }
    if (!fields.length) continue
    const index = register({ node, fields })
    // Keep inner record registrations when a configuration object has both
    // its own labels and a list of independently editable children.
    wrap(node, '(' + api + '?.record??(o=>o))((', '),' + index + ',' + encode(fields.map(f => f.key)) + ')')
  }
  if (json) observeJsonRecords(json, ast, keys, api, register, add)
  if (keys.size) projectedRecords(ast, keys, api, register, wrap)
  // Pass the exact result through once. Restrict this to the unshadowed
  // native one-argument operation, without a transfer list or custom codec.
  if (tracked.size && html.includes('structuredClone')) for (const call of nodes) {
    if (call.type !== 'CallExpression' || call.optional || call.callee.type !== 'Identifier' ||
        call.callee.name !== 'structuredClone' || call.arguments.length !== 1 || call.arguments[0].type === 'SpreadElement' ||
        ast.bindingAt(call, 'structuredClone') !== undefined || ast.bindingAt(call, 'globalThis') !== undefined) continue
    add(call.callee, '((clone)=>input=>' + api + '.copy(input,clone(input)))(structuredClone)')
  }
  return { ast, writers, changes, records, tracked, start, end }
}

export function observeInlineText(html: string) {
  const info = plan(html)
  if (!info) return html
  // A nested edit must not reorder evaluation or drop the inner operation.
  let before = html.length
  const parts: string[] = []
  for (const { start, end, code } of info.changes.sort((a,b) => b.start - a.start)) {
    if (end > before) continue
    parts.push(html.slice(end, before), code)
    before = start
  }
  parts.push(html.slice(0, before))
  html = parts.reverse().join('')
  return info.tracked.size ? observeMutations(html, 'html', info.tracked, bridge) : html
}

export type ObservedLocation = {
  from: number; to: number; writerFrom: number; writerTo: number; key: string; recordFrom: number; recordTo: number
}

export function observedTextLocation(html: string, hit: ObservedText, text: string) {
  return hit.invalid ? undefined : readLocation(plan(html), hit, text)
}

function readLocation(info: ReturnType<typeof plan>, hit: ObservedText, text: string) {
  const writer = info?.writers[hit.writer], record = info?.records[hit.record], field = record?.fields[hit.field]
  if (!info || !writer || !record || !field) return
  if (hit.record ? !writer.keys.has(field.key) && !writer.keys.has('*') : !writer.literals.has(hit.field)) return
  const markup = writer.prop === 'innerHTML'
  if ((markup ? decodeHtmlEntities(field.value) : field.value) !== text) return
  const start = (node: AnyNode) => record.jsonOffset === undefined ? info.start(node) : record.jsonOffset + node.start
  const end = (node: AnyNode) => record.jsonOffset === undefined ? info.end(node) : record.jsonOffset + node.end
  return { from: start(field.node), to: end(field.node), key: field.key, markup,
    writerFrom: info.start(writer.node), writerTo: info.end(writer.node),
    recordFrom: start(record.node ?? field.node), recordTo: end(record.node ?? field.node) }
}

export function observedTextField(html: string, hit: ObservedText, text: string) {
  if (hit.invalid) return
  const info = plan(html)
  if (!info) return
  if (hit.shadow) {
    const writer = info.writers[hit.writer], field = info.records[0]?.fields[hit.field]
    if (hit.record || !writer?.literals.has(hit.field) || !field) return
    return observedShadowTextField(html, info.ast, writer.node, field.node, hit.shadow, text)
  }
  const at = readLocation(info, hit, text)
  if (!at) return
  if (!hit.record && hit.instance) {
    const literal = info.records[0].fields[hit.field].node
    const owner = literalOwner(info.ast, literal)
    const write = owner && instanceCaption(html, info.ast, literal, at, owner, hit.instance)
    if (!write) return
    return { from: at.from, to: at.to, key: at.key, value: text, replace(value: string) {
      return value === text ? html : write(at.markup ? escapeHtmlText(value) : value)
    } }
  }
  if (hit.shared) {
    const local = instanceTextField(html, hit, text, at)
    return local && { ...local, key: at.key }
  }
  const { from, to, markup } = at
  return { from, to, key: at.key, value: text, replace(value: string) {
    return writeProgramValue(html, { start: from, end: to }, markup ? escapeHtmlText(value) : value)
  } }
}

// Retain a running preview only when the entire draft delta is the one
// original property literal and a single writer reads it directly. Normal
// edits, undo and redo use the same check without relying on a selection.
export function observedTextPatch(before: string, after: string) {
  if (before === after || !before.includes('textContent')) return
  const prev = plan(before)
  if (!prev?.tracked.size) return
  const next = plan(after)
  if (!next) return
  for (const [record, row] of prev.records.entries()) {
    if (row.jsonOffset !== undefined || next.records[record]?.jsonOffset !== undefined || row.node?.type !== 'ObjectExpression') continue
    for (const [field, a] of row.fields.entries()) {
      const b = next.records[record]?.fields[field]
      if (!b || a.key !== b.key || a.value === b.value) continue
      if (before.slice(0, prev.start(a.node)) !== after.slice(0, next.start(b.node)) ||
          before.slice(prev.end(a.node)) !== after.slice(next.end(b.node))) return
      const writer = prev.writers.findIndex(w => w.keys.has(a.key))
      const direct = prev.writers[writer]
      if (direct?.prop !== 'textContent' || direct.node.type !== 'AssignmentExpression') return
      const read = direct.node.right, { ast } = prev
      if (read.type !== 'MemberExpression' || property(read.property, read.computed) !== a.key) return
      // Another consumer can produce a derived value without being an
      // editable writer, e.g. a summary assembled by concatenation.
      if (ast.nodes.some(n => {
        if (n.type === 'Property' && ast.parent(n)?.type === 'ObjectPattern')
          return (property(n.key, n.computed) ?? a.key) === a.key
        if (n.type !== 'MemberExpression' || n === read) return false
        const name = property(n.property, n.computed)
        return name === a.key || name == null && ast.source(n.object) === ast.source(read.object)
      })) return
      return { writer, record, field, before: a.value, after: b.value }
    }
  }
}

// Preview-only bookkeeping. The page receives the actual JS values, including
// the original receiver, return value and evaluation order. No DOM replay.
export const observedTextSetup = `(() => {
  ${instanceTextSetup}
  const records = new WeakMap(), writes = new WeakMap(), active = [], counts = [];
  const raw = value => ({ value });
  function changed(changes) {
    for (const m of changes) {
      const hit = writes.get(m.target);
      if (hit) hit.invalid = true;
    }
  }
  const observer = new MutationObserver(changed);
  function bind(node, writer, token, hosts) {
    if (!node || node.nodeType !== 3 || token.field === undefined || typeof token.value !== 'string') return;
    writes.set(node, { writer, token, hosts });
    observer.observe(node, { characterData: true });
  }
  function stale(hit) {
    const {record, field} = hit.token;
    return !!hit.invalid || !!record && (record.dirty.has(null) || record.dirty.has(record.keys[field]));
  }
  // Match the ordered text runs and the intervening tag boundaries, not
  // equal text. Unsupported markup keeps its normal render, unannotated.
  function bindMarkup(element, writer, token, hosts) {
    const parts = token.parts || [token];
    const runs = [];
    function visit(parent) {
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) runs.push(child);
        else if (child.nodeType === 8) runs.push('<!' + '--' + child.data + '-->');
        else if (child.nodeType === 1) {
          const name = child.localName.toLowerCase();
          const empty = !child.firstChild && (tags[runs.length]?.endsWith('/>') ||
            /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name));
          runs.push('<' + name + '>');
          if (!empty) { visit(child); runs.push('</' + name + '>'); }
        }
        else runs.push(null);
      }
    }
    if (typeof token.value !== 'string' || !parts.some(p => p.field !== undefined)) return;
    const tags = token.value.match(/\\x3c!--[\\s\\S]*?-->|<\\/?[a-zA-Z][\\w:-]*(?:\\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\\/?>|[^<]+/g) || [];
    if (tags.join('') !== token.value) return;
    visit(element);
    if (tags.length !== runs.length || tags.some((s,i) => {
      if (s.startsWith('<!')) return s !== runs[i];
      if (s.startsWith('<')) return s.replace(/(?:\\s[\\s\\S]*|\\/)>$/, '>').toLowerCase() !== runs[i];
      return runs[i]?.nodeType !== 3;
    })) return;
    let offset = 0;
    const slots = new Map();
    for (const part of parts) {
      if (part.value) slots.set(offset,part);
      offset += part.value.length;
    }
    offset = 0;
    let run = 0;
    tags.forEach((tag,i) => {
      const source = slots.get(offset);
      if (!tag.startsWith('<')) {
        if (element instanceof ShadowRoot && token.field !== undefined && !token.record)
          bind(runs[i],writer,{ ...token, shadow:{root:element, host:element.host.id, run} },hosts);
        else if (source?.value === tag) bind(runs[i],writer,source,hosts);
        run++;
      }
      offset += tag.length;
    });
  }
  globalThis.__guolingText = {
    raw,
    record(object, id, keys) {
      if (!object || typeof object !== 'object') return object;
      counts[id] = (counts[id] || 0) + 1;
      const previous = records.get(object);
      records.set(object, { id, object, keys, previous, dirty:previous?.dirty ?? new Set() });
      return object;
    },
    copy(input, result) {
      const seen = new WeakSet();
      function inherit(record, object, dirty) {
        if (!record) return;
        counts[record.id]++;
        return { ...record, object, dirty, previous:inherit(record.previous,object,dirty) };
      }
      function visit(a,b) {
        if (!b || typeof b !== 'object' || seen.has(b) || !a || typeof a !== 'object') return;
        seen.add(b);
        const record = records.get(a);
        if (record) records.set(b, inherit(record,b,new Set(record.dirty)));
        if (ArrayBuffer.isView(b)) return;
        for (const key of Object.keys(b)) {
          const child = b[key];
          if (child && typeof child === 'object') visit(Object.getOwnPropertyDescriptor(a,key)?.value,child);
        }
      }
      visit(input,result);
      return result;
    },
    touch(object, key) {
      records.get(object)?.dirty.add(key);
      return object;
    },
    literal(value, field, owner) {
      if (typeof owner === 'string') return { value, field, instance:{attribute:'item', value:owner} };
      if (owner instanceof Element && owner.getAttribute === Element.prototype.getAttribute) {
        for (const attribute of ['data-id','data-key','id','aria-label']) {
          const key = owner.getAttribute(attribute);
          if (key) return { value, field, owner, instance:{attribute, value:key} };
        }
      }
      return { value, field };
    },
    get(object, key) {
      const value = object[key];
      if (typeof key === 'string' || typeof key === 'number') {
        for (let record = records.get(object); record; record = record.previous) {
          const field = record.keys.indexOf(String(key));
          if (field >= 0) return { value, record, field };
        }
      }
      return raw(value);
    },
    add(a,b,whole) {
      const value = a.value + b.value;
      if (typeof a.value !== 'string' || typeof b.value !== 'string') {
        // A numeric badge concatenated after a label is not a record.
        // Keep surrounding string tokens without converting an object twice.
        if (whole || typeof value !== 'string') return raw(value);
        if (typeof a.value !== 'string') {
          if (typeof b.value !== 'string') return raw(value);
          a = raw(value.slice(0, value.length - b.value.length));
        } else b = raw(value.slice(a.value.length));
      }
      if (whole) return b.value === '' ? a : a.value === '' ? b : raw(value);
      return { value, parts:[...(a.parts || [a]), ...(b.parts || [b])] };
    },
    asString(t) { return typeof t.value === 'string' ? t : raw(\`\${t.value}\`); },
    join(parts) { return { value:parts.map(p => p.value).join(''), parts }; },
    call(fn,args) {
      active.push({ fn, args });
      try { return fn(...args.map(arg => arg.value)); }
      finally { active.pop(); }
    },
    argument(fn, i, value) {
      const call = active.at(-1);
      const t = call?.fn === fn && call.args[i];
      return t && value === t.value ? t : raw(value);
    },
    write(element, prop, writer, token, hosts) {
      const value = token.value;
      element[prop] = value;
      if (element instanceof Element || element instanceof ShadowRoot) {
        if (prop === 'innerHTML') bindMarkup(element,writer,token,hosts);
        else if (element.childNodes.length === 1 && element.firstChild?.data === value)
          bind(element.firstChild,writer,token,hosts);
      }
      return value;
    },
    patch(writer, id, field, before, after) {
      if (!id || counts[id] !== 1) return;
      changed(observer.takeRecords());
      const walker = document.createTreeWalker(document, 4);
      let node, hit;
      for (let peer = walker.nextNode(); peer; peer = walker.nextNode()) {
        const entry = writes.get(peer);
        if (entry?.token.record?.id !== id || entry.token.field !== field) continue;
        if (node || entry.writer !== writer || stale(entry) || peer.data !== before) return;
        node = peer;
        hit = entry;
      }
      if (!node) return;
      const { object, keys } = hit.token.record, key = keys[field];
      const descriptor = () => Object.getOwnPropertyDescriptor(object, key);
      const current = descriptor();
      if (!current?.writable || current.value !== before) return;
      object[key] = after;
      node.data = after;
      observer.takeRecords();
      return () => {
        changed(observer.takeRecords());
        return node.isConnected && !stale(hit) && node.data === after && descriptor()?.value === after;
      };
    },
    lookup(node, roots) {
      changed(observer.takeRecords());
      const hit = writes.get(node);
      if (!hit) return;
      const { writer, token:{record,field}, hosts } = hit;
      const result = { writer, record: record?.id ?? 0, field, invalid: stale(hit) };
      if (hit.token.shadow) {
        const {root,host,run} = hit.token.shadow;
        const invalid = result.invalid || !host || root !== node.getRootNode() || root.host.id !== host ||
          root.host.getRootNode() !== document ||
          Array.from(document.querySelectorAll('[id]')).some(el => el !== root.host && el.id === host);
        return { ...result, invalid, shadow:{host, run} };
      }
      const {instance,owner} = hit.token;
      if (instance) {
        if (owner && (!owner.contains(node) || owner.getAttribute(instance.attribute) !== instance.value))
          return { ...result, invalid:true };
        result.instance = instance;
      }
      // A tree walker does not traverse host boundaries. The HTML adapter
      // already knows every mounted root, including retained closed roots.
      for (const root of roots?.() ?? [node.getRootNode()]) {
        if (root.ownerDocument && root.ownerDocument !== document) continue;
        const walker = document.createTreeWalker(root, 4);
        for (let peer = walker.nextNode(); peer; peer = walker.nextNode()) {
          if (peer === node) continue;
          const other = writes.get(peer)?.token;
          if (other && other.record?.id === record?.id && other.field === field) {
            if (!instance) return { ...result, shared:true, ...instanceTextScope(node, hosts || [], writes) };
            if (!other.instance || other.instance.attribute !== instance.attribute || other.instance.value === instance.value)
              return { ...result, invalid:true };
            result.shared = true;
          }
        }
      }
      return result;
    }
  };
})();`
