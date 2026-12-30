import type { SourceSyntaxNode as Node } from './sourceSyntax'

export const isMetaUrl = (value: Node | undefined): boolean => {
  if (value?.type !== 'MemberExpression') return false
  const object = value.object as Node | undefined, property = value.property as Node | undefined
  return object?.type === 'MetaProperty' && (object.meta as Node | undefined)?.name === 'import'
    && (object.property as Node | undefined)?.name === 'meta'
    && (value.computed ? property?.type === 'Literal' && property.value === 'url' : property?.type === 'Identifier' && property.name === 'url')
}
const writesMetaUrl = (target: Node | undefined): boolean => {
  if (!target) return false
  if (isMetaUrl(target)) return true
  if (target.type === 'ArrayPattern') return (target.elements as Array<Node | null>).some(value => value && writesMetaUrl(value))
  if (target.type === 'ObjectPattern') return (target.properties as Node[]).some(value => writesMetaUrl((value.type === 'RestElement' ? value.argument : value.value) as Node))
  if (target.type === 'RestElement') return writesMetaUrl(target.argument as Node)
  if (target.type === 'AssignmentPattern') return writesMetaUrl(target.left as Node)
  return false
}

// Match only a single literal attribute. In particular, dynamic import options
// may have getters, spreads or other effects that must still run in the browser.
function soleAttribute(properties: Node[], name: string) {
  const property = properties[0]
  if (properties.length !== 1 || !property || property.computed ||
      (property.type !== 'ImportAttribute' && (property.type !== 'Property' || property.kind !== 'init'))) return
  const key = property.key as Node
  if ((key.type === 'Identifier' ? key.name : key.value) === name) return property.value as Node
}

function jsonAttribute(node: Node) {
  let attributes = node.attributes as Node[] | undefined
  if (node.type === 'ImportExpression') {
    const options = node.options as Node | null
    if (options?.type !== 'ObjectExpression') return false
    const withOptions = soleAttribute(options.properties as Node[], 'with')
    if (withOptions?.type !== 'ObjectExpression') return false
    attributes = withOptions.properties as Node[]
  }
  const type = attributes && soleAttribute(attributes, 'type')
  return type?.type === 'Literal' && type.value === 'json'
}

// Serialized only for local JSON requests whose options run in the browser.
// Read getters inside import() so a thrown getter still rejects its promise.
function localJsonOptions(options: { with?: object }) {
  if (options === null || typeof options !== 'object' && typeof options !== 'function') return options
  return { get with() {
    const attributes = options.with
    if (attributes == null || typeof attributes !== 'object' && typeof attributes !== 'function') return attributes
    const intrinsic = ({}).constructor as ObjectConstructor
    return intrinsic.fromEntries(intrinsic.entries(attributes).filter(([key, value]) => key !== 'type' || value !== 'json'))
  } }
}

/** Both classic import() and module imports consume local JSON as compiled JS. */
export function localJsonImportEdits(node: Node) {
  const options = node.type === 'ImportExpression' ? node.options as Node | null : undefined
  if (jsonAttribute(node)) return options
    ? [{ start: options.start, end: options.end, value: '{}' }]
    : [{ start: (node.source as Node).end, end: node.end, value: ';' }]
  return options ? [
    { start: options.start, end: options.start, value: `(${localJsonOptions.toString()})((` },
    { start: options.end, end: options.end, value: '))' },
  ] : []
}

/** Assigning to import.meta.url gives the author control of relative URL resolution. */
export function changesMetaUrl(node: Node) {
  if (['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(node.type)) return writesMetaUrl(node.left as Node)
  if (node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete')
    return writesMetaUrl(node.argument as Node)
  return false
}
