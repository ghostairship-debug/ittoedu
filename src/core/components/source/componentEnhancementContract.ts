import { parseSourceSyntax, type SourceSyntaxNode } from '../compilation/liveSourceReferences'
import { componentEnhancementContract } from './componentEnhancement'

type Role = 'function' | 'nullish' | 'other' | 'unknown'
type Node = SourceSyntaxNode
const node = (value: unknown): value is Node => !!value && typeof value === 'object' && 'type' in value
const name = (value: unknown): string | undefined => node(value)
  ? typeof value.name === 'string' ? value.name : typeof value.value === 'string' ? value.value : undefined : undefined

export class ComponentEnhancementContractError extends Error {
  readonly code = 'enhancement-export-role'
  readonly stage = 'contract'
  constructor(readonly file: string, readonly line: number, readonly column: number, readonly lineText: string) {
    super(`${componentEnhancementContract}；完整组件实现请用 intent:"content" 修改主 Source，当前增强未提交，原输入可继续修正。`)
  }
}

/** Reuse the source dependency parser. Infer only fixed export roles; do not
 * execute factories, follow mutable bindings, or reject unknown dynamic exports. */
export function validateComponentEnhancementExport(source: string, file: string): void {
  const tree = parseSourceSyntax(source)
  if (!tree || !Array.isArray(tree.body)) return // Compilation owns syntax errors.
  const constants = new Map<string, Node>(), exports = new Map<string, Node>()
  const declarations = (value: unknown) => {
    if (!node(value)) return
    if (value.type === 'VariableDeclaration' && value.kind === 'const') {
      for (const declaration of value.declarations as Node[]) if (name(declaration.id) && node(declaration.init))
        constants.set(name(declaration.id)!, declaration.init)
    }
    // Function declarations are mutable too; a direct exported function stays
    // unknown here unless selected through its declaration expression below.
  }
  for (const statement of tree.body as Node[]) {
    declarations(statement)
    if (statement.type === 'ExportDefaultDeclaration' && node(statement.declaration)) exports.set('default', statement.declaration)
    if (statement.type !== 'ExportNamedDeclaration' || statement.exportKind === 'type') continue
    declarations(statement.declaration)
    if (node(statement.declaration)) {
      const declaration = statement.declaration
      if (declaration.type === 'VariableDeclaration') for (const item of declaration.declarations as Node[]) {
        const identifier = name(item.id)
        if (identifier) exports.set(identifier, item.id as Node)
      }
      else if (name(declaration.id)) exports.set(name(declaration.id)!, declaration)
    }
    if (!statement.source) for (const specifier of statement.specifiers as Node[]) {
      if (specifier.exportKind === 'type') continue
      const exported = name(specifier.exported)
      if (exported && node(specifier.local)) exports.set(exported, specifier.local)
    }
  }
  const role = (value: Node | undefined, seen = new Set<string>()): Role => {
    if (!value) return 'nullish'
    if (['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression'].includes(value.type))
      return node(value.expression) ? role(value.expression, seen) : 'unknown'
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)) return 'function'
    if (['ObjectExpression', 'ArrayExpression', 'TemplateLiteral'].includes(value.type)) return 'other'
    if (value.type === 'Literal') return value.value === null ? 'nullish' : 'other'
    if (value.type === 'UnaryExpression' && value.operator === 'void') return 'nullish'
    if (value.type === 'Identifier') {
      const identifier = name(value)!
      if (identifier === 'undefined' && !constants.has(identifier)) return 'unknown'
      if (!seen.has(identifier) && constants.has(identifier)) return role(constants.get(identifier), new Set([...seen, identifier]))
    }
    return 'unknown'
  }
  const defaultExport = exports.get('default'), defaultRole = role(defaultExport)
  const selected = defaultRole === 'nullish' ? exports.get('enhance') : defaultExport
  // Absence can be a CJS module or a star re-export. The real module loader owns it.
  if (!selected || role(selected) !== 'other') return
  const before = source.slice(0, selected.start), lines = before.split(/\r?\n/)
  throw new ComponentEnhancementContractError(file, lines.length, lines.at(-1)!.length, source.split(/\r?\n/)[lines.length - 1] ?? '')
}
