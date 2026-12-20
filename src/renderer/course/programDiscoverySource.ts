import { parse as parseJavaScript, type AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { literalDeclaration } from '../../shared/html/programDataContext'

export interface ProgramLiteral { from: number; to: number; value: string }

// Only a synchronous local display program can provide replayable actions. The
// adapter doesn't execute code to find out whether a document is local.
const localMethods = new Set([
  'getElementById', 'querySelector', 'querySelectorAll', 'createElement', 'addEventListener',
  'appendChild', 'append', 'replaceChildren', 'remove', 'scrollIntoView',
  'split', 'padStart', 'setAttribute',
  'toggle', 'contains', 'add', 'clear', 'has', 'forEach', 'push', 'pop', 'slice', 'join', 'map', 'filter',
])
const localWrites = new Set(['onclick', 'innerHTML', 'innerText', 'textContent', 'className', 'disabled', 'hidden', 'transform'])
const activeMarkup = /<(?:script|iframe|object|embed|link|base|meta|form|audio|video|img|source)\b|\son[a-z]+\s*=|\b(?:url|@import)\s*\(/i

function localDisplayScript(code: string, offset: number, literals: ProgramLiteral[], data: Set<string>) {
  const visit = (node: AnyNode, names: Set<string>): boolean => {
    switch (node.type) {
      case 'Program':
      case 'BlockStatement':
        names = new Set(names)
        for (const item of node.body) {
          if (item.type === 'FunctionDeclaration' && item.id) names.add(item.id.name)
          if (item.type === 'VariableDeclaration') for (const { id } of item.declarations) {
            for (const name of id.type === 'ArrayPattern' ? id.elements : [id]) {
              if (name?.type !== 'Identifier') return false
              names.add(name.name)
            }
          }
        }
        break
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (node.generator || node.async) return false
        names = new Set(names)
        for (const param of node.params) {
          if (param.type !== 'Identifier') return false
          names.add(param.name)
        }
        return visit(node.body, names)
      case 'Property':
        return !node.computed && node.kind === 'init' && visit(node.value, names)
      case 'Identifier':
        return names.has(node.name)
      case 'MemberExpression':
        if (node.object.type === 'Identifier' && node.object.name === 'window')
          return !node.computed && node.property.type === 'Identifier' && data.has(node.property.name)
        if (node.computed) return visit(node.object, names) && visit(node.property, names)
        return node.property.type === 'Identifier'
          && !/^(?:constructor|prototype|__proto__|defaultView|location|cookie|ownerDocument|contentWindow|contentDocument)$/.test(node.property.name)
          && visit(node.object, names)
      case 'CallExpression': {
        const { callee, arguments: args } = node
        if (callee.type === 'MemberExpression') {
          if (callee.computed || callee.property.type !== 'Identifier') return false
          const method = callee.property.name
          if (callee.object.type === 'Identifier' && (callee.object.name === 'Array' && method === 'from'
            || callee.object.name === 'Math' && ['min', 'max', 'floor', 'ceil', 'round'].includes(method)))
            return args.every(arg => visit(arg, names))
          if (!localMethods.has(method)) return false
          const first = args[0]?.type === 'Literal' ? args[0].value : undefined
          if (method === 'setAttribute' && !['aria-pressed', 'aria-selected', 'aria-controls'].includes(String(first))) return false
          if (callee.property.name === 'addEventListener' && first !== 'click') return false
          if (callee.property.name === 'createElement' && (typeof first !== 'string' || !/^(?:button|div|span|small|strong|em|b|i|time|p|h[1-6]|br|li|ul)$/i.test(first))) return false
        } else if (!['Identifier', 'ArrowFunctionExpression', 'FunctionExpression'].includes(callee.type)) return false
        break
      }
      case 'NewExpression':
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'Set') return false
        break
      case 'AssignmentExpression': {
        const { left, right } = node
        if (left.type === 'MemberExpression' && !left.computed && left.property.type === 'Identifier') {
          // An earlier inline script can supply a data object. Do not grant
          // access to window itself, browser APIs or unrelated globals.
          if (left.object.type === 'Identifier' && left.object.name === 'window') {
            if (node.operator !== '=' || left.property.name in globalThis || data.has(left.property.name)
              || right.type !== 'ObjectExpression' && right.type !== 'ArrayExpression'
              || !literalDeclaration(right) || !visit(right, new Set())) return false
            data.add(left.property.name)
            return true
          }
          if (left.property.name === 'type') return node.operator === '=' && right.type === 'Literal'
            && right.value === 'button' && visit(left.object, names)
        }
        if (node.left.type !== 'Identifier' && !(node.left.type === 'MemberExpression' && !node.left.computed &&
          node.left.property.type === 'Identifier' && localWrites.has(node.left.property.name))) return false
        break
      }
      case 'Literal':
        if (typeof node.value === 'string') {
          if (activeMarkup.test(node.value)) return false
          if (node.value.trim() && !/[<>]/.test(node.value))
            literals.push({ from: offset + node.start, to: offset + node.end, value: node.value })
        }
        return true
      case 'TemplateElement':
        return !activeMarkup.test(node.value.cooked ?? node.value.raw)
      case 'VariableDeclaration': case 'VariableDeclarator': case 'IfStatement': case 'ExpressionStatement':
      case 'ReturnStatement': case 'EmptyStatement': case 'BinaryExpression': case 'LogicalExpression':
      case 'ConditionalExpression': case 'ObjectExpression': case 'ArrayPattern': case 'ArrayExpression': case 'SpreadElement':
      case 'SequenceExpression': case 'TemplateLiteral': break
      case 'UnaryExpression': if (node.operator === 'delete') return false; break
      default: return false
    }
    return Object.values(node).every(child => Array.isArray(child)
      ? child.every(value => !value || visit(value, names))
      : !child || typeof child !== 'object' || visit(child, names))
  }
  return visit(parseJavaScript(code, { ecmaVersion: 'latest' }), new Set(['document', 'Set', 'String', 'Number', 'Boolean', 'undefined']))
}

export function programDiscoverySource(html: string) {
  if (!/<script\b/i.test(html) || !/<button\b|createElement\b/i.test(html)) return
  const literals: ProgramLiteral[] = [], data = new Set<string>()
  let start: number | undefined
  const imageSources: { startOffset: number; endOffset: number }[] = []
  const staticText = new Set<string>()
  const local = (node: DefaultTreeAdapterTypes.Node): boolean => {
    if (node.nodeName === '#text' && 'value' in node) staticText.add(node.value)
    if ('tagName' in node) {
      const { tagName, attrs, sourceCodeLocation: location } = node
      if (['iframe', 'object', 'embed', 'link', 'base', 'form', 'audio', 'video', 'frame', 'portal'].includes(tagName)
        || attrs.some(({ name }) => /^on|^http-equiv$|^autofocus$/i.test(name))) return false
      if (tagName === 'script') {
        if (!location?.startTag || !location.endTag || attrs.some(a => a.name !== 'type'
          || !/^(?:(?:text|application)\/javascript)?$/i.test(a.value))) return false
        const offset = location.startTag.endOffset
        start ??= offset
        return localDisplayScript(html.slice(offset, location.endTag.startOffset), offset, literals, data)
      }
      if (tagName === 'img') for (const name of ['src', 'srcset']) {
        const range = location?.attrs?.[name]
        if (range) imageSources.push(range)
      }
    }
    return !('childNodes' in node) || node.childNodes.every(local)
  }
  if (!local(parse(html, { sourceCodeLocationInfo: true })) || start === undefined) return
  // The probe needs neither project media nor network access. Preserve offsets
  // and child indices. Keep static reset copy intact during literal tracing.
  let preview = html
  for (const { startOffset, endOffset } of imageSources)
    preview = preview.slice(0, startOffset) + ' '.repeat(endOffset - startOffset) + preview.slice(endOffset)
  return { start, preview, literals: literals.filter(l => !staticText.has(l.value)) }
}
