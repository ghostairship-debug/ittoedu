import { posix } from 'node:path'
import { parseExpression } from '@babel/parser'
import type { CallExpression } from 'acorn'
import type { SourceSyntaxNode } from '../../../core/components/compilation/liveSourceReferences'
import { documentRelativePathSchema } from '../../../shared/document/resources'

export type ProjectMatch = (path: string, directory: boolean) => boolean

// Match the names from the selected revision. A filesystem glob here would
// silently read today's checkout when the author selected a historical one.
function patterns(include: string[], exclude: string[], config?: { allowJs: boolean }): ProjectMatch {
  const selectors = include.map(pattern => {
    const parts = pattern.split('/'), recursive = parts.indexOf('**')
    // In tsconfig an unqualified directory or * selects source files, not
    // every data file in that subtree. Explicit extensions and Vite globs
    // keep their own matching rules (including loader-specific resources).
    const sourcesOnly = config && !/\.[\w-]+$/.test(pattern)
    return (path: string, directory: boolean) => {
      if (!directory) return posix.matchesGlob(path, pattern) && (!sourcesOnly
        || /\.(?:[cm]?ts|tsx)$/i.test(path) || config.allowJs && /\.(?:[cm]?js|jsx)$/i.test(path))
      // Only descend into directories that can still match this pattern.
      const depth = path.split('/').length
      if (recursive < 0 && depth >= parts.length) return false
      const prefix = recursive < 0 ? depth : Math.min(depth, recursive + 1)
      return posix.matchesGlob(path, parts.slice(0, prefix).join('/'))
    }
  })
  return (path, directory) => selectors.some(select => select(path, directory))
    && (directory && !config || !exclude.some(pattern => posix.matchesGlob(path, pattern)))
}

/** The shared JS/TS parser produces ESTree calls, including in inline modules. */
export function viteGlob(node: SourceSyntaxNode, file: string, notices: string[]): ProjectMatch | undefined {
  const { callee, arguments: [first] } = node as unknown as CallExpression
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || callee.property.name !== 'glob'
    || callee.object.type !== 'MetaProperty' || callee.object.meta.name !== 'import' || callee.object.property.name !== 'meta') return
  const include: string[] = [], exclude: string[] = []
  for (const item of first?.type === 'ArrayExpression' ? first.elements : [first]) {
    const value = item?.type === 'Literal' ? item.value
      : item?.type === 'TemplateLiteral' && !item.expressions.length ? item.quasis[0].value.cooked : undefined
    const name = typeof value === 'string' ? value.replace(/^!/, '') : ''
    const pattern = name.startsWith('/') ? posix.normalize(name.slice(1)) : posix.join(posix.dirname(file), name)
    if (!/^(?:\.{1,2})?\//.test(name) || !documentRelativePathSchema.safeParse(pattern).success) {
      notices.push('「' + file + '」的 import.meta.glob 未能在工程内解析' + (name ? '「' + name + '」' : '静态路径') + '。')
      return
    }
    if (value === name) include.push(pattern)
    else exclude.push(pattern)
  }
  return patterns(include, exclude)
}

/** Read only static configuration lists. TS project files allow comments
 * and trailing commas. A missing include is not permission to copy neighbours. */
export function configuredSources(text: string, file: string, notices: string[]) {
  const lists = new Map<string, string[]>()
  let allowJs = file === 'jsconfig.json'
  try {
    const config = parseExpression(text)
    if (config.type !== 'ObjectExpression') throw new Error()
    for (const property of config.properties) {
      if (property.type !== 'ObjectProperty' || property.computed || property.key.type !== 'StringLiteral') continue
      if (property.value.type === 'ArrayExpression') {
        lists.set(property.key.value, property.value.elements.flatMap(item => item?.type === 'StringLiteral' ? [item.value] : []))
      } else if (property.key.value === 'compilerOptions' && property.value.type === 'ObjectExpression') {
        for (const option of property.value.properties) if (option.type === 'ObjectProperty' && option.key.type === 'StringLiteral'
          && option.key.value === 'allowJs' && option.value.type === 'BooleanLiteral') allowJs = option.value.value
      }
    }
  } catch {
    notices.push('未能解析「' + file + '」中的工程文件范围，已保留原配置。')
  }
  const local = (key: string) => (lists.get(key) ?? []).flatMap(name => {
    const pattern = posix.normalize(name.replaceAll('\\', '/')).replace(/\/$/, '')
    if (pattern === '.' || documentRelativePathSchema.safeParse(pattern).success) return [pattern]
    if (key !== 'exclude') notices.push('「' + file + '」中「' + name + '」超出工程范围，未采入。')
    return []
  })
  const files = local('files')
  const include = local('include').map(pattern => /[.*?]/.test(posix.basename(pattern)) && pattern !== '.'
    ? pattern : posix.join(pattern, '**/*'))
  const match = patterns(include, local('exclude'), { allowJs })
  return { files, match }
}
