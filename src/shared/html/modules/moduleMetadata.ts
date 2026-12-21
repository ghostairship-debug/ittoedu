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

/** Assigning to import.meta.url gives the author control of relative URL resolution. */
export function changesMetaUrl(node: Node) {
  if (['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(node.type)) return writesMetaUrl(node.left as Node)
  if (node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete')
    return writesMetaUrl(node.argument as Node)
  return false
}
