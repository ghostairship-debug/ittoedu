import { parse as parseJavaScript, type AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'

export interface ProgramLiteral { from: number; to: number; value: string }

// Only a synchronous local display program can provide replayable actions. The
// adapter doesn't execute code to find out whether a document is local.
const localMethods = new Set([
  'getElementById', 'querySelector', 'querySelectorAll', 'createElement', 'addEventListener',
  'appendChild', 'append', 'replaceChildren', 'remove', 'scrollIntoView',
  'toggle', 'contains', 'add', 'clear', 'has', 'forEach', 'push', 'pop', 'slice', 'join', 'map', 'filter',
])
const localWrites = new Set(['onclick', 'innerHTML', 'innerText', 'textContent', 'className', 'disabled', 'hidden', 'transform'])
const activeMarkup = /<(?:script|iframe|object|embed|link|base|meta|form|audio|video|img|source)\b|\son[a-z]+\s*=|\b(?:url|@import)\s*\(/i

function localDisplayScript(code: string, offset: number, literals: ProgramLiteral[]) {
  const visit = (node: AnyNode, names: Set<string>): boolean => {
    switch (node.type) {
      case 'Program':
      case 'BlockStatement':
        names = new Set(names)
        for (const item of node.body) {
          if (item.type === 'FunctionDeclaration' && item.id) names.add(item.id.name)
          if (item.type === 'VariableDeclaration') for (const { id } of item.declarations) {
            if (id.type !== 'Identifier') return false
            names.add(id.name)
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
        if (node.computed) return visit(node.object, names) && visit(node.property, names)
        return node.property.type === 'Identifier'
          && !/^(?:constructor|prototype|__proto__|defaultView|location|cookie|ownerDocument|contentWindow|contentDocument)$/.test(node.property.name)
          && visit(node.object, names)
      case 'CallExpression': {
        const { callee, arguments: args } = node
        if (callee.type === 'MemberExpression') {
          if (callee.computed || callee.property.type !== 'Identifier' || !localMethods.has(callee.property.name)) return false
          const first = args[0]?.type === 'Literal' ? args[0].value : undefined
          if (callee.property.name === 'addEventListener' && first !== 'click') return false
          if (callee.property.name === 'createElement' && (typeof first !== 'string' || !/^(?:button|div|span|small|strong|em|p|h[1-6]|br|li|ul)$/i.test(first))) return false
        } else if (!['Identifier', 'ArrowFunctionExpression', 'FunctionExpression'].includes(callee.type)) return false
        break
      }
      case 'NewExpression':
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'Set') return false
        break
      case 'AssignmentExpression':
        if (node.left.type !== 'Identifier' && !(node.left.type === 'MemberExpression' && !node.left.computed &&
          node.left.property.type === 'Identifier' && localWrites.has(node.left.property.name))) return false
        break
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
      case 'ConditionalExpression': case 'ObjectExpression': case 'ArrayExpression': case 'SpreadElement':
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
  if (!/<script\b/i.test(html) || !/<button\b/i.test(html)) return
  const literals: ProgramLiteral[] = []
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
        if (start !== undefined || !location?.startTag || !location.endTag || attrs.some(a => a.name !== 'type'
          || !/^(?:(?:text|application)\/javascript)?$/i.test(a.value))) return false
        start = location.startTag.endOffset
        return localDisplayScript(html.slice(start, location.endTag.startOffset), start, literals)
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
