import { changesMetaUrl, isMetaUrl } from './moduleMetadata'
import { parse } from '@babel/parser'

export type SourceSyntaxNode = { type: string; start: number; end: number; [key: string]: unknown }

/** Try TypeScript first so angle-bracket assertions retain their meaning outside TSX. */
export function parseSourceSyntax(source: string): SourceSyntaxNode | undefined {
  for (const jsx of [false, true]) {
    try {
      const { program } = parse(source, {
        sourceType: 'unambiguous', attachComment: false, allowReturnOutsideFunction: true,
        plugins: jsx ? ['estree', 'typescript', 'jsx', 'decorators', 'decoratorAutoAccessors'] : ['estree', 'typescript', 'decorators', 'decoratorAutoAccessors'],
      })
      return program as unknown as SourceSyntaxNode
    } catch { /* The compiler owns source diagnostics. */ }
  }
}

type Scope = { parent?: Scope; functionScope: boolean; bindings: Set<string> }

/** Type-only imports vanish during compilation. A bare import still executes. */
export function typeOnlyModuleReference(node: SourceSyntaxNode) {
  const key = node.type === 'ImportDeclaration' ? 'importKind' : 'exportKind'
  const specifiers = node.specifiers as SourceSyntaxNode[] | undefined
  return node[key] === 'type' || !!specifiers?.length && specifiers.every(item => item[key] === 'type')
}

function syntaxNode(value: unknown): value is SourceSyntaxNode {
  return !!value && typeof value === 'object' && 'type' in value
}

function expression(value: unknown): unknown {
  if (!syntaxNode(value)) return value
  switch (value.type) {
    case 'TSAsExpression':
    case 'TSTypeAssertion':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'TSInstantiationExpression':
    case 'ParenthesizedExpression': return expression(value.expression)
    default: return value
  }
}

function bind(node: unknown, scope: Scope): void {
  if (!syntaxNode(node)) return
  switch (node.type) {
    case 'Identifier': scope.bindings.add(String(node.name)); break
    case 'TSParameterProperty': bind(node.parameter, scope); break
    case 'RestElement': bind(node.argument, scope); break
    case 'AssignmentPattern': bind(node.left, scope); break
    case 'ArrayPattern':
      for (const item of node.elements as unknown[]) bind(item, scope)
      break
    case 'ObjectPattern':
      for (const item of node.properties as SourceSyntaxNode[]) bind(item.type === 'RestElement' ? item.argument : item.value, scope)
  }
}

/** Collect runtime imports. A local binding shadows require anywhere in its scope,
 * including calls before the declaration, so resolve those calls after the walk. */
export function sourceImports(source: string, onCall?: (node: SourceSyntaxNode) => void,
  onModuleAsset?: (literal: SourceSyntaxNode, base: SourceSyntaxNode, worker: boolean) => void,
  onTypeReexport?: (node: SourceSyntaxNode) => void,
  onReference?: (literal: SourceSyntaxNode, dynamicImport?: SourceSyntaxNode) => void): string[] | undefined {
  const root = parseSourceSyntax(source)
  if (!root) return undefined
  const imports: string[] = []
  const calls: { argument: unknown; scope: Scope }[] = []
  const assets: { literal: SourceSyntaxNode; base: SourceSyntaxNode; scope: Scope; worker?: string }[] = []
  let mutable = false
  function reference(node: unknown, dynamicImport?: SourceSyntaxNode) {
    if (syntaxNode(node) && typeof node.value === 'string') {
      imports.push(node.value)
      onReference?.(node, dynamicImport)
    }
  }
  function visit(node: SourceSyntaxNode, parent: Scope, owner?: SourceSyntaxNode) {
    if (node.declare === true) return
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') bind(node.id, parent)
    const isFunction = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)
    const createsScope = isFunction || ['Program', 'BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement',
      'ForOfStatement', 'SwitchStatement', 'StaticBlock', 'ClassExpression', 'TSModuleBlock'].includes(node.type)
    const scope = createsScope ? { parent, functionScope: isFunction || node.type === 'Program', bindings: new Set<string>() } : parent
    if (isFunction) {
      bind(node.id, scope)
      for (const parameter of node.params as unknown[]) bind(parameter, scope)
    }
    if (node.type === 'ClassExpression') bind(node.id, scope)
    if (node.type === 'CatchClause') bind(node.param, scope)
    if (node.type === 'VariableDeclaration') {
      let owner = scope
      if (node.kind === 'var') while (!owner.functionScope && owner.parent) owner = owner.parent
      for (const declaration of node.declarations as SourceSyntaxNode[]) bind(declaration.id, owner)
    }
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type)) {
      if (typeOnlyModuleReference(node)) {
        if (node.type === 'ExportNamedDeclaration' && node.source) onTypeReexport?.(node)
        return
      }
      if (node.type === 'ImportDeclaration') {
        for (const item of node.specifiers as SourceSyntaxNode[]) if (item.importKind !== 'type') bind(item.local, scope)
      }
      reference(node.source)
    }
    if (node.type === 'ImportExpression') reference(node.source, node)
    if (node.type === 'TSImportEqualsDeclaration' && node.importKind !== 'type') {
      bind(node.id, scope)
      if (syntaxNode(node.moduleReference) && node.moduleReference.type === 'TSExternalModuleReference')
        reference(node.moduleReference.expression)
    }
    if (onModuleAsset) {
      mutable ||= changesMetaUrl(node)
      if (node.type === 'NewExpression' && syntaxNode(node.callee) && node.callee.name === 'URL') {
        const [literal, base] = node.arguments as SourceSyntaxNode[]
        if (literal?.type === 'Literal' && typeof literal.value === 'string' && isMetaUrl(base)) {
          const caller = owner?.type === 'NewExpression' && (owner.arguments as unknown[])[0] === node
            && syntaxNode(owner.callee) && owner.callee.type === 'Identifier' && owner.callee.name
          const worker = caller === 'Worker' || caller === 'SharedWorker' ? caller : undefined
          assets.push({ literal, base, scope, worker })
        }
      }
    }
    if (node.type === 'CallExpression') {
      onCall?.(node)
      const callee = expression(node.callee)
      if (syntaxNode(callee) && callee.type === 'Identifier' && callee.name === 'require')
        calls.push({ argument: (node.arguments as unknown[])[0], scope })
    }
    for (const value of Object.values(node)) {
      if (syntaxNode(value)) visit(value, scope, node)
      else if (Array.isArray(value)) for (const child of value) if (syntaxNode(child)) visit(child, scope, node)
    }
  }
  visit(root, { functionScope: true, bindings: new Set() })
  const shadowed = (scope: Scope | undefined, name: string) => {
    while (scope && !scope.bindings.has(name)) scope = scope.parent
    return !!scope
  }
  for (const call of calls) if (!shadowed(call.scope, 'require')) reference(call.argument)
  if (onModuleAsset && !mutable) {
    for (const asset of assets) if (!shadowed(asset.scope, 'URL'))
      onModuleAsset(asset.literal, asset.base, !!asset.worker && !shadowed(asset.scope, asset.worker))
  }
  return imports
}
