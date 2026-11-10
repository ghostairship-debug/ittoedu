import { parse } from 'acorn'

type AstNode = { type: string; start: number; end: number; [name: string]: unknown }
export interface ModuleImportReference { reference?: string; start: number; end: number }

/** One syntax reader for native HTML modules and formal source-file admission. */
export function moduleImportReferences(code: string, options: { commonJs?: boolean; rejectLocationDependent?: boolean } = {}): ModuleImportReference[] {
  const references: ModuleImportReference[] = []
  const root = parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }) as unknown as AstNode
  const visit = (node: AstNode): void => {
    // Alias equivalence needs a stronger proof than ordinary source capture.
    // The default reader and single-source admission retain their old behavior.
    if (options.rejectLocationDependent && (node.type === 'MetaProperty' && (node.meta as AstNode | undefined)?.name === 'import'
      || node.type === 'Identifier' && (node.name === '__dirname' || node.name === '__filename')))
      throw new Error('模块解释依赖原入口位置，不能合并不同目录副本')
    const requireCall = options.commonJs && node.type === 'CallExpression' && (node.callee as AstNode | undefined)?.type === 'Identifier'
      && (node.callee as AstNode).name === 'require'
    if (['ImportDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) || node.type === 'ExportNamedDeclaration' && node.source || requireCall) {
      const value = (requireCall ? (node.arguments as AstNode[])[0] : node.source) as AstNode | undefined
      const reference = value?.type === 'Literal' && typeof value.value === 'string' ? value.value
        : value?.type === 'TemplateLiteral' && (value.expressions as unknown[]).length === 0
          ? (value.quasis as Array<{ value: { cooked: string } }>)[0]?.value.cooked : undefined
      references.push({ reference, start: value?.start ?? node.start, end: value?.end ?? node.end })
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(value => { if (value && typeof value === 'object' && 'type' in value) visit(value as AstNode) })
      else if (child && typeof child === 'object' && 'type' in child) visit(child as AstNode)
    }
  }
  visit(root)
  return references
}
