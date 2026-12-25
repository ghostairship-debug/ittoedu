import { posix } from 'node:path'
import { parse } from '@babel/parser'
import type { ArrayExpression, JSXOpeningElement, Node } from '@babel/types'
import { documentRelativePathSchema } from '../../../shared/document/resources'

type Scalar = string | boolean | number
type Prop = { name: string; optional: boolean }

function row(item: ArrayExpression['elements'][number]) {
  if (item?.type !== 'ObjectExpression') return
  const values = new Map<string, Scalar>()
  for (const field of item.properties) {
    if (field.type !== 'ObjectProperty' || field.computed || field.shorthand) return
    const { key, value } = field
    const name = key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : undefined
    if (!name || values.has(name)) return
    if (value.type === 'NumericLiteral') values.set(name, Math.sign(value.value))
    else if (value.type === 'UnaryExpression' && value.operator === '-' && value.argument.type === 'NumericLiteral')
      values.set(name, Math.sign(-value.argument.value))
    else if (value.type === 'StringLiteral' || value.type === 'BooleanLiteral') values.set(name, value.value)
    else return
  }
  return values
}

// Only shorten exported literal data in the model's copy. Keep the original rows
// at both ends and the first occurrence of each sign, boolean or small category.
function sample(source: string, list: ArrayExpression) {
  if (list.elements.length < 8 || list.end! - list.start! < 1600) return
  const rows = list.elements.map(row)
  const first = rows[0]
  if (!first?.size || rows.some(r => !r || r.size !== first.size)) return
  const chosen = new Set([0, rows.length - 1])
  for (const [key, example] of first) {
    const groups = new Map<Scalar, number>()
    for (const [i, r] of rows.entries()) {
      const value = r!.get(key)
      if (value === undefined || typeof value !== typeof example) return
      if (groups.size <= 4 && !groups.has(value)) groups.set(value, i)
    }
    if (groups.size <= 4) for (const i of groups.values()) chosen.add(i)
  }
  if (chosen.size > 6) return
  const lines = [...chosen].sort((a, b) => a - b).map(i => {
    const item = list.elements[i]!
    return source.slice(item.start!, item.end!)
  })
  const text = '[/* 共 ' + rows.length + ' 条，以下是抽样，不能据此统计。运行时传入全量。 */\n' + lines.join(',\n') + '\n]'
  if (text.length < list.end! - list.start!) return text
}

function findUses(node: Node, names: ReadonlyMap<string, string>, uses: JSXOpeningElement[]) {
  if (node.type === 'JSXOpeningElement' && node.name.type === 'JSXIdentifier' && names.has(node.name.name)) uses.push(node)
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const n of child) if (n?.type) findUses(n, names, uses)
    } else if (child?.type) findUses(child, names, uses)
  }
}

const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx']

/** Resolve a single prospective JSX component using only the selected files.
 * The caller still checks the workspace and creates exclusively under its grant. */
export function componentSource(files: ReadonlyMap<string, string>) {
  const paths = new Set([...files.keys()].map(path => path.toLowerCase()))
  const types: Prop[][] = []
  const context: string[] = []
  let output: string | undefined
  const sites: Set<string>[] = []
  let sampled = false
  for (const [file, source] of files) {
    if (!documentRelativePathSchema.safeParse(file).success) return
    if (file.endsWith('.css')) { context.push(file + '\n' + source); continue }
    if (!/\.[jt]sx?$/.test(file)) return
    let program
    try {
      program = parse(source, { sourceType: 'module', attachComment: false,
        plugins: file.endsWith('x') ? ['typescript', 'jsx'] : ['typescript'] }).program
    } catch { return }
    const candidates = new Map<string, string>()
    let body = '', offset = 0
    for (const stmt of program.body) {
      if (stmt.type === 'ImportDeclaration' && stmt.importKind !== 'type') {
        const path = stmt.source.value
        if (!/^\.{1,2}\//.test(path)) continue
        const base = posix.join(posix.dirname(file), path)
        if (!documentRelativePathSchema.safeParse(base).success) return
        if (extensions.some(ext => paths.has(base.toLowerCase() + ext))) continue
        if (posix.extname(base) && !base.endsWith('.tsx')) continue
        for (const spec of stmt.specifiers) {
          if (spec.type === 'ImportNamespaceSpecifier' || spec.type === 'ImportSpecifier' && spec.importKind === 'type') continue
          if (/^[a-z]/.test(spec.local.name)) continue // JSX treats lowercase tags as intrinsic.
          candidates.set(spec.local.name, base.endsWith('.tsx') ? base : base + '.tsx')
        }
      }
      if (stmt.type !== 'ExportNamedDeclaration') continue
      const decl = stmt.declaration
      const members = decl?.type === 'TSInterfaceDeclaration' && !decl.extends?.length ? decl.body.body
        : decl?.type === 'TSTypeAliasDeclaration' && decl.typeAnnotation.type === 'TSTypeLiteral' ? decl.typeAnnotation.members : []
      const props = members.flatMap(m => (m.type === 'TSPropertySignature' || m.type === 'TSMethodSignature')
        && !m.computed && m.key.type === 'Identifier' ? [{ name: m.key.name, optional: !!m.optional }] : [])
      if (props.length && props.length === members.length) types.push(props)
      if (!file.endsWith('.ts') || decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue
      for (const { init } of decl.declarations) {
        if (init?.type !== 'ArrayExpression') continue
        const text = sample(source, init)
        if (!text) continue
        body += source.slice(offset, init.start!) + text
        offset = init.end!
        sampled = true
      }
    }
    context.push(file + '\n' + body + source.slice(offset))
    if (!candidates.size) continue
    const uses: JSXOpeningElement[] = []
    findUses(program, candidates, uses)
    for (const use of uses) {
      if (use.name.type !== 'JSXIdentifier') return
      const module = candidates.get(use.name.name)!
      if (output && output !== module) return
      output = module
      const keys = new Set<string>()
      for (const attr of use.attributes) {
        if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier') return
        if (attr.name.name !== 'key' && attr.name.name !== 'ref') keys.add(attr.name.name)
      }
      if (!keys.size) return
      sites.push(keys)
    }
  }
  if (!output) return
  const matches = types.filter(props => sites.every(keys => props.every(p => p.optional || keys.has(p.name))
    && [...keys].every(k => props.some(p => p.name === k))))
  if (matches.length !== 1) return
  return { output, context: context.join('\n\n'), sampled }
}
