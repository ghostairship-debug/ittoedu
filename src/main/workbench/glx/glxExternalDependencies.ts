import type { ProjectData } from '../../../core/v2/guolingProject'
import { originalDependencies } from '../../../core/v2/glxTransfer'
import { htmlOwner, localReference } from '../../../core/v2/glxDeliveryFiles'
import { pathKey } from '../../../core/v2/projectPaths'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { parseSourceSyntax, type SourceSyntaxNode as Syntax } from '../../../shared/html/modules/sourceSyntax'

const hole = '\0'
const node = (value: unknown): value is Syntax => !!value && typeof value === 'object' && 'type' in value
const property = (value: unknown) => node(value) ? String(value.name ?? value.value ?? '') : ''

function dynamicPath(key: string) {
  const parts = key.split(hole)
  const prefix = parts.shift()!, suffix = parts.pop()!
  const depth = key.split('/').length
  return (path: string) => {
    if (!path.startsWith(prefix) || !path.endsWith(suffix) || path.split('/').length !== depth) return false
    let offset = prefix.length
    for (const part of parts) {
      const at = path.indexOf(part, offset)
      if (at < 0) return false
      offset = at + part.length
    }
    return offset <= path.length - suffix.length
  }
}

// Recognise URL expressions only at resource consumers. A partial expression
// selects matching project members, never a directory on the user's machine.
function scriptResources(text: string, include: (pattern: string, module: boolean) => void) {
  if (!/\b(?:src|poster|fetch|URL|Audio|Worker|Request|import|open|setAttribute|require)\b/.test(text)) return
  const tree = parseSourceSyntax(text)
  if (!tree) return
  const declarations = new Map<string, Syntax | undefined>()
  const sinks: [Syntax, boolean][] = []
  const request = (value: unknown, module = false) => { if (node(value)) sinks.push([value, module]) }
  function visit(item: Syntax) {
    if (item.type === 'VariableDeclarator' && node(item.id) && item.id.type === 'Identifier') {
      const key = property(item.id)
      declarations.set(key, declarations.has(key) || !node(item.init) ? undefined : item.init)
    } else if (item.type === 'ImportExpression') request(item.source, true)
    else if (item.type === 'AssignmentExpression' && node(item.left) && item.left.type === 'MemberExpression'
      && ['src', 'poster'].includes(property(item.left.property))) request(item.right)
    else if (item.type === 'JSXAttribute' && ['src', 'poster'].includes(property(item.name)) && node(item.value))
      request(item.value.expression ?? item.value)
    else if ((item.type === 'CallExpression' || item.type === 'NewExpression') && node(item.callee)) {
      const [first, second] = item.arguments as Syntax[]
      const name = property(item.callee.property ?? item.callee)
      if (['fetch', 'Audio', 'Worker', 'Request'].includes(name)) request(first)
      if (name === 'URL' || name === 'require') request(first, name === 'require' || !!second && text.slice(second.start, second.end) === 'import.meta.url')
      if ((name === 'open' && /^(GET|HEAD)$/i.test(property(first))) ||
        (name === 'setAttribute' && ['src', 'poster'].includes(property(first)))) request(second)
    }
    for (const value of Object.values(item)) {
      if (node(value)) visit(value)
      else if (Array.isArray(value)) for (const child of value) if (node(child)) visit(child)
    }
  }
  visit(tree)
  const resolving = new Set<Syntax>()
  function pattern(value: unknown): string {
    if (!node(value) || resolving.has(value)) return hole
    if (value.type === 'Literal') return typeof value.value === 'string' || typeof value.value === 'number' ? String(value.value) : hole
    if (value.type === 'Identifier') {
      resolving.add(value)
      const result = pattern(declarations.get(property(value)))
      resolving.delete(value)
      return result
    }
    if (value.type === 'BinaryExpression' && value.operator === '+') return pattern(value.left) + pattern(value.right)
    if (value.type === 'TemplateLiteral') {
      const expressions = value.expressions as Syntax[]
      return (value.quasis as { value: { cooked: string } }[]).map(({ value }, i) =>
        (i ? pattern(expressions[i - 1]) : '') + value.cooked).join('')
    }
    if (value.type === 'CallExpression' && node(value.callee) && property(value.callee.property) === 'concat')
      return pattern(value.callee.object) + (value.arguments as Syntax[]).map(pattern).join('')
    return hole
  }
  for (const [value, module] of sinks) {
    if (value.type === 'ConditionalExpression') {
      include(pattern(value.consequent), module)
      include(pattern(value.alternate), module)
    } else include(pattern(value), module)
  }
}

export function checkoutDependencies(project: ProjectData, entry: string, extra: string[] = []) {
  const all = [...Object.keys(project.files), ...project.manifest.media ?? []]
  const paths = new Map(all.map(path => [pathKey(path), path]))
  for (const file of extra) if (paths.get(pathKey(file)) !== file) throw new Error('所选版本不含补充文件 ' + file)
  const needed = originalDependencies(project, new Set([entry, ...extra])).files
  const add = (path: string) => {
    if (!needed.has(path)) for (const name of originalDependencies(project, new Set([path])).files) needed.add(name)
  }
  const inspected = new Set<string>()
  function inspect(module: string, page: string, source: string) {
    scriptResources(source, (pattern, relativeToModule) => {
      if (!pattern || pattern === hole) return
      const path = localReference(relativeToModule ? module : page, pattern)
      if (!path) return
      const key = pathKey(path)
      if (!key.includes(hole)) {
        const hit = paths.get(key)
        if (hit) add(hit)
        return
      }
      // Do not turn an unknown request into exporting an entire directory.
      if (!/\.[\w-]+$/.test(key) || inspected.has(key)) return
      inspected.add(key)
      const match = dynamicPath(key)
      for (const [candidate, name] of paths) if (match(candidate)) add(name)
    })
  }
  let owner = entry
  for (const path of needed) {
    const source = project.files[path]
    if (typeof source !== 'string') continue
    if (/\.[cm]?[jt]sx?$/i.test(path)) inspect(path, owner, source)
    if (!/\.html?$/i.test(path)) continue
    const { tokens } = scanHtmlSource(source)
    const page = htmlOwner(path, tokens)
    if (path === entry) owner = page
    for (const [i, token] of tokens.entries()) {
      const next = tokens[i + 1]
      if (token.kind === 'start-tag' && token.name === 'script' && next?.kind === 'raw-text')
        inspect(page, page, source.slice(next.span.start, next.span.end))
    }
  }
  return needed
}
