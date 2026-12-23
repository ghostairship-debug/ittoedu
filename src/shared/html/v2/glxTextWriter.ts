import type { AnyNode } from 'acorn'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { referencedSources } from '../pageSources'
import { textRecordDeclarations } from '../programDataRows'
import { property, scripts, string, syntax } from '../programRouteSyntax'
import { documentWrites, inlineTextWrites, textReplacement } from './documentWrites'

type Files = ProjectData['files']

function linkedScripts(path: string, html: string, files: Files) {
  if (!/<script\b/i.test(html)) return []
  const linked = referencedSources(html, path, name => typeof files[name] === 'string' ? files[name] : undefined)
  return linked.files.filter(file => file.script && /\.[cm]?js$/i.test(file.path))
}

// Observe the actual receiver, including a destructuring destination or a
// dynamic key. Keep the assignment itself and its evaluation order intact.
// A write to another object (or a branch never taken) cannot veto this row.
export function observeMutations(source: string, kind: 'html' | 'module', keys: Set<string>, bridge = '__glxTextWriter') {
  const ast = syntax(scripts(source, kind).inputs)
  const boundaries = new Set(ast.nodes.filter(n => n.type === 'ExpressionStatement' &&
    ['Program', 'BlockStatement', 'SwitchCase', 'StaticBlock'].includes(ast.parent(n)?.type ?? ''))
    .map(n => ast.script(n).offset + n.start))
  const insertions: { at: number; text: string }[] = []
  const trackArrays = bridge === '__guolingText' && [...keys].some(key => /^\d+$/.test(key))
  function observe(object: AnyNode | undefined, key?: string | null) {
    if (!object || object.type === 'Super' || object.type === 'SpreadElement' || object.type === 'ObjectExpression' ||
        (key && !keys.has(key)) || ast.script(object).attribute || ast.bindingAt(object, 'globalThis') !== undefined) return
    // Wrapping a prefix of a?.items.push(...) would terminate the chain
    // before .push. An explicit ChainExpression already ends that chain.
    for (let n: AnyNode = object; n.type === 'MemberExpression' || n.type === 'CallExpression';
      n = n.type === 'MemberExpression' ? n.object : n.callee) if (n.optional) return
    const offset = ast.script(object).offset
    // A nested non-editor reader may load the same script without the bridge.
    const prefix = boundaries.has(offset + object.start) ? ';' : ''
    insertions.push({ at: offset + object.start, text: prefix + '(globalThis.' + bridge + '?.touch??(o=>o))((' },
      { at: offset + object.end, text: '),' + JSON.stringify(key ?? null) + ')' })
  }
  function target(node: AnyNode | null) {
    if (!node) return
    if (node.type === 'MemberExpression') observe(node.object, property(node.property, node.computed))
    if (node.type === 'AssignmentPattern') target(node.left)
    if (node.type === 'RestElement') target(node.argument)
    if (node.type === 'ArrayPattern') node.elements.forEach(target)
    if (node.type === 'ObjectPattern') node.properties.forEach(prop => target(prop.type === 'Property' ? prop.value : prop))
  }
  for (const node of ast.nodes) {
    if (node.type === 'AssignmentExpression' || node.type === 'ForOfStatement' || node.type === 'ForInStatement')
      target(node.left)
    if (node.type === 'UpdateExpression' || (node.type === 'UnaryExpression' && node.operator === 'delete'))
      target(node.argument)
    if (trackArrays && node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
        ['sort', 'reverse', 'shift', 'unshift', 'splice', 'copyWithin', 'fill', 'pop', 'push']
          .includes(property(node.callee.property, node.callee.computed) ?? '')) observe(node.callee.object)
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' ||
        node.callee.object.type !== 'Identifier' || !['Object', 'Reflect'].includes(node.callee.object.name)) continue
    const method = property(node.callee.property, node.callee.computed)
    if (method === 'assign' || method === 'defineProperties') observe(node.arguments[0])
    if (method === 'defineProperty' || method === 'deleteProperty' || method === 'set')
      observe((method === 'set' && node.arguments[3]) || node.arguments[0], string(node.arguments[1]))
  }
  for (const { at, text } of insertions.sort((a,b) => b.at - a.at)) source = source.slice(0, at) + text + source.slice(at)
  return source
}

// The frame reports script, assignment and record ordinals. It cannot supply a path
// or range to write. Rebuild both against the exact current document revision.
export function textWriters(path: string, html: string, files: Files) {
  return linkedScripts(path, html, files).flatMap(({ path, text }) => {
    if (!/textContent|innerText|innerHTML|outerHTML|outerText|replaceChildren|replaceWith/.test(text)) return []
    const ast = syntax(scripts(text, 'module').inputs)
    const assignments = documentWrites(html, ast, true)?.assignments ?? []
    if (!assignments.length) return []
    const writes = assignments.flatMap(({ node, prop, target, possible }) => {
      if (possible || !target.leaf || !['textContent', 'innerText'].includes(prop) ||
        node.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression' ||
        node.right.type !== 'MemberExpression' || node.right.optional ||
        ast.bindingAt(node, 'globalThis') !== undefined || text.includes('__glxTextWriter')) return []
      const key = property(node.right.property, node.right.computed)
      if (!key || node.right.object.type === 'Super') return []
      return [{ node, key, prop, target, element: ast.source(node.left.object), record: ast.source(node.right.object) }]
    })
    const records = writes.length ? textRecordDeclarations(ast, new Set(writes.map(w => w.key)))
      .filter(record => ast.bindingAt(record.node, 'globalThis') === undefined) : []
    return [{ path, text, assignments, writes, records }]
  })
}

export type TextContext = { path: string; files: Files }

/** Compute destinations once per article or search, including writers
 * that can exclude a placeholder but cannot prove a particular record. */
export function textDestinations(html: string, context?: TextContext) {
  const writes = inlineTextWrites(html)
  if (context) for (const script of textWriters(context.path, html, context.files))
    writes.push(...script.assignments)
  const targets = writes.filter(textReplacement).map(write => write.target)
  return (from: number, to: number) => targets.some(target => target.start < to && target.end > from)
}

// Only the editor's in-memory script is annotated. The reader, the original
// and nested readers without an editor bridge execute the unmodified writes.
export function observeTextWriters(entry: string, html: string, files: Files) {
  let adopted: Files | undefined
  const keys = new Set<string>()
  for (const [file, { text, path, writes, records }] of textWriters(entry, html, files).entries()) {
    if (!records.length) continue
    const api = 'globalThis.__glxTextWriter'
    const edits: { node: AnyNode; replacement: string }[] = writes.map(({ node, key, prop, element, record }, index) => ({
      // Keep an identifier at the start. Leading "(" could turn a preceding
      // semicolon-free statement into a call on its return value.
      node, replacement: api + '?' + api + '.write((' + element + '),(' + record + '),' +
        JSON.stringify(key) + ',' + JSON.stringify(prop) + ',' + file + ',' + index + '):(' + text.slice(node.start, node.end) + ')',
    }))
    for (const [row, { node }] of records.entries()) {
      const literal = text.slice(node.start, node.end)
      edits.push({ node, replacement: '((o)=>(' + api + '?.record(o,' + file + ',' + row + '),o))(' + literal + ')' })
    }
    edits.sort((a,b) => b.node.start - a.node.start)
    if (edits.some((edit, i) => i && edit.node.end > edits[i - 1].node.start)) continue
    let source = text
    for (const { node, replacement } of edits)
      source = source.slice(0, node.start) + replacement + source.slice(node.end)
    adopted ??= { ...files }
    adopted[path] = source
    for (const write of writes) keys.add(write.key)
  }
  if (!adopted) return
  for (const file of linkedScripts(entry, html, files))
    adopted[file.path] = observeMutations(adopted[file.path] as string, 'module', keys)
  return { files: adopted, inline: (marked: string) => observeMutations(marked, 'html', keys) }
}

// Preserve the element and record evaluation order and read the property once.
// A re-render creates a new Text node, so stale observations cannot follow it.
export const textWriterSetup = `(() => {
  const records = new WeakMap(), writes = new WeakMap();
  const changed = mutations => {
    for (const {target} of mutations) {
      const write = writes.get(target);
      if (write) write.invalid = true;
    }
  };
  const observer = new MutationObserver(changed);
  globalThis.__glxTextWriter = {
    record(object, file, row) { records.set(object, {file, row, dirty:new Set()}) },
    touch(object, key) {
      records.get(object)?.dirty.add(key);
      return object;
    },
    write(element, object, key, prop, file, writer) {
      const value = object[key];
      element[prop] = value;
      const record = records.get(object);
      if (record && record.file === file && element.firstChild?.nodeType === 3 && !element.firstChild.nextSibling) {
        const node = element.firstChild;
        writes.set(node, { file, writer, key, record });
        observer.observe(node, {characterData:true});
      }
      return value;
    },
    lookup(node) {
      changed(observer.takeRecords());
      const hit = writes.get(node);
      if (!hit) return;
      const { file, writer, record, key } = hit;
      return { file, writer, row:record.row, invalid:!!hit.invalid || record.dirty.has(null) || record.dirty.has(key) };
    }
  };
})();`

