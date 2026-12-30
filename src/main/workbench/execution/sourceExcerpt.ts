import { parse } from '@babel/parser'
import type { ArrayExpression } from '@babel/types'

type Scalar = string | boolean | number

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

/** Project selected source into the prompt only. A parse failure never hides the original. */
export function sourceExcerpt(file: string, source: string) {
  if (!/\.[cm]?[jt]s$/i.test(file) || source.length < 1600 || !/\bexport\b/.test(source)) return source
  let program
  try {
    program = parse(source, { sourceType: 'module', attachComment: false, plugins: ['typescript'] }).program
  } catch { return source }
  let body = '', offset = 0
  for (const stmt of program.body) {
    if (stmt.type !== 'ExportNamedDeclaration') continue
    const decl = stmt.declaration
    if (decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue
    for (const { init } of decl.declarations) {
      if (init?.type !== 'ArrayExpression') continue
      const text = sample(source, init)
      if (!text) continue
      body += source.slice(offset, init.start!) + text
      offset = init.end!
    }
  }
  return body + source.slice(offset)
}
