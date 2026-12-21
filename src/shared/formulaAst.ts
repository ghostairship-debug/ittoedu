import { z } from 'zod'

export type FormulaAstNode =
  | FormulaRow
  | FormulaToken
  | FormulaOperator
  | FormulaFraction
  | FormulaRoot
  | FormulaScript
  | FormulaFenced

export interface FormulaRow {
  type: 'row'
  children: FormulaAstNode[]
}

export interface FormulaToken {
  type: 'token'
  value: string
}

export interface FormulaOperator {
  type: 'operator'
  value: string
}

export interface FormulaFraction {
  type: 'fraction'
  numerator: FormulaAstNode
  denominator: FormulaAstNode
}

export interface FormulaRoot {
  type: 'root'
  radicand: FormulaAstNode
  index?: FormulaAstNode
}

export interface FormulaScript {
  type: 'script'
  base: FormulaAstNode
  superscript?: FormulaAstNode
  subscript?: FormulaAstNode
}

export interface FormulaFenced {
  type: 'fenced'
  open: string
  close: string
  body: FormulaAstNode
}

const formulaAstNodeSchema: z.ZodType<FormulaAstNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('row'),
      children: z.array(formulaAstNodeSchema).min(1).max(128),
    }).strict(),
    z.object({
      type: z.literal('token'),
      value: z.string().min(1).max(128),
    }).strict(),
    z.object({
      type: z.literal('operator'),
      value: z.string().min(1).max(16),
    }).strict(),
    z.object({
      type: z.literal('fraction'),
      numerator: formulaAstNodeSchema,
      denominator: formulaAstNodeSchema,
    }).strict(),
    z.object({
      type: z.literal('root'),
      radicand: formulaAstNodeSchema,
      index: formulaAstNodeSchema.optional(),
    }).strict(),
    z.object({
      type: z.literal('script'),
      base: formulaAstNodeSchema,
      superscript: formulaAstNodeSchema.optional(),
      subscript: formulaAstNodeSchema.optional(),
    }).strict(),
    z.object({
      type: z.literal('fenced'),
      open: z.string().min(1).max(4),
      close: z.string().min(1).max(4),
      body: formulaAstNodeSchema,
    }).strict(),
  ]),
) as z.ZodType<FormulaAstNode>

function formulaAstComplexity(root: FormulaAstNode): {
  nodes: number
  depth: number
  emptyScript: boolean
} {
  const pending: Array<{ node: FormulaAstNode; depth: number }> = [{ node: root, depth: 1 }]
  let nodes = 0
  let depth = 0
  let emptyScript = false
  while (pending.length > 0) {
    const current = pending.pop()!
    nodes += 1
    depth = Math.max(depth, current.depth)
    const push = (...children: Array<FormulaAstNode | undefined>): void => {
      children.forEach((child) => {
        if (child) pending.push({ node: child, depth: current.depth + 1 })
      })
    }
    switch (current.node.type) {
      case 'row': push(...current.node.children); break
      case 'fraction': push(current.node.numerator, current.node.denominator); break
      case 'root': push(current.node.radicand, current.node.index); break
      case 'script':
        if (!current.node.superscript && !current.node.subscript) emptyScript = true
        push(current.node.base, current.node.superscript, current.node.subscript)
        break
      case 'fenced': push(current.node.body); break
      case 'token':
      case 'operator':
        break
    }
  }
  return { nodes, depth, emptyScript }
}

export const formulaAstSchema: z.ZodType<FormulaAstNode> = formulaAstNodeSchema
  .superRefine((ast, context) => {
    const complexity = formulaAstComplexity(ast)
    if (complexity.nodes > 512) {
      context.addIssue({
        code: 'custom',
        message: '公式 AST 最多包含 512 个节点',
      })
    }
    if (complexity.depth > 24) {
      context.addIssue({
        code: 'custom',
        message: '公式 AST 递归深度最多为 24 层',
      })
    }
    if (complexity.emptyScript) {
      context.addIssue({
        code: 'custom',
        message: 'script 必须包含 superscript 或 subscript',
      })
    }
  })
