import { parse } from '@babel/parser'

export type SourceSyntaxNode = { type: string; start: number; end: number; [key: string]: unknown }

/** Try TypeScript first so angle-bracket assertions retain their meaning outside TSX. */
export function parseSourceSyntax(source: string): SourceSyntaxNode | undefined {
  for (const jsx of [false, true]) {
    try {
      const { program } = parse(source, {
        sourceType: 'unambiguous', attachComment: false, allowReturnOutsideFunction: true,
        plugins: jsx ? ['estree', 'typescript', 'jsx', 'decorators'] : ['estree', 'typescript', 'decorators'],
      })
      return program as unknown as SourceSyntaxNode
    } catch { /* The compiler owns source diagnostics. */ }
  }
}
