/** Shared, read-only discovery semantics. The generator supplies every entry
 * and resource from product Owners; neither consumers nor queries add tools. */
export interface CourseAgentCapabilityVariant {
  operation?: string
  mode?: string
  scopes: string[]
  target?: string
  carriers?: string[]
}

export interface CourseAgentCapabilityEntry {
  id: string
  kind: 'tool' | 'recipe' | 'component' | 'protocol' | 'skill' | 'reference'
  catalog?: 'core' | 'extension' | 'service'
  label: string
  path: string
  scopes: string[]
  carriers: string[]
  summary: string
  keywords?: string
  dependencies?: string[]
  available?: boolean
  variants?: CourseAgentCapabilityVariant[]
}

export interface CourseAgentCapabilityData {
  version: 1
  semanticVersion: string
  entries: CourseAgentCapabilityEntry[]
  files: Record<string, string>
}

/** On disk, resources already exist as readable files. Do not embed another
 * escaped copy (including bundled JS) in one oversized search record. */
export function courseAgentCapabilityDiskIndex(data: CourseAgentCapabilityData): string {
  return JSON.stringify({ version: data.version, semanticVersion: data.semanticVersion,
    entries: data.entries, resourcePaths: Object.keys(data.files).sort() }, null, 2) + '\n'
}

export const capabilitySurfaces = ['page', 'canvas', 'source'] as const
export const capabilityOwners = ['project', 'page', 'block'] as const
export const capabilityCarriers = ['glx-v2', 'workspace', 'office', 'html', 'markdown'] as const

// Older query clients can keep their scope arguments. These are search aliases only.
const surfaceAliases: Record<string, string> = { slide: 'page', spatial: 'canvas', flow: 'source', program: 'source' }
const ownerAliases: Record<string, string> = { global: 'project', surface: 'page', instance: 'block' }

export interface CourseAgentCapabilityQuery {
  query?: string
  surface?: typeof capabilitySurfaces[number] | 'slide' | 'flow' | 'spatial' | 'program'
  owner?: typeof capabilityOwners[number] | 'global' | 'surface' | 'instance'
  carrier?: typeof capabilityCarriers[number] | 'component'
  kind?: CourseAgentCapabilityEntry['kind']
  task?: 'create' | 'edit' | 'repair' | 'design'
  ids?: string[]
  limit?: number
  semanticVersion?: string
  operation?: string
  mode?: string
  nativeType?: string
  detail?: 'summary' | 'full'
}

export interface CourseAgentCapabilityCardOptions {
  operation?: string
  mode?: string
  nativeType?: string
  surface?: CourseAgentCapabilityQuery['surface']
  owner?: CourseAgentCapabilityQuery['owner']
  carrier?: CourseAgentCapabilityQuery['carrier']
}

const surfaces = [...capabilitySurfaces, ...Object.keys(surfaceAliases)]
const owners = [...capabilityOwners, ...Object.keys(ownerAliases)]
const carriers = [...capabilityCarriers, 'component']
const kinds = ['tool', 'recipe', 'component', 'protocol', 'skill', 'reference']
const tasks = ['create', 'edit', 'repair', 'design']

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('能力数据必须是对象')
  return value as Record<string, any>
}

function validateQuery(data: CourseAgentCapabilityData, input: CourseAgentCapabilityQuery): void {
  if (data.version !== 1 || !data.semanticVersion) throw new Error('不支持的能力发现数据版本')
  if (input.semanticVersion !== undefined && input.semanticVersion !== data.semanticVersion) throw new Error('能力语义版本已改变，请刷新发现入口')
  const keys = ['query', 'surface', 'owner', 'carrier', 'kind', 'task', 'ids', 'limit', 'semanticVersion', 'operation', 'mode', 'nativeType', 'detail']
  if (Object.keys(object(input)).some(key => !keys.includes(key))) throw new Error('未知能力查询字段')
  for (const [key, values] of [['surface', surfaces], ['owner', owners], ['carrier', carriers], ['kind', kinds], ['task', tasks]] as const) {
    if (input[key] !== undefined && !values.includes(input[key]!)) throw new Error(`不支持的能力查询 ${key}: ${input[key]}`)
  }
  if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 2000)) throw new Error('能力查询文字无效')
  for (const key of ['operation', 'mode', 'nativeType'] as const) if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key]!.trim())) throw new Error('能力卡选择无效')
  if (input.detail !== undefined && !['summary', 'full'].includes(input.detail)) throw new Error('未知能力查询 detail')
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)) throw new Error('能力查询数量须在 1 到 100 之间')
  if (input.ids !== undefined && (!Array.isArray(input.ids) || input.ids.length > 100 || input.ids.some(id => typeof id !== 'string' || !data.entries.some(entry => entry.id === id)))) throw new Error('未知能力 ID')
}

function matchingVariants(entry: CourseAgentCapabilityEntry, query: CourseAgentCapabilityCardOptions) {
  const legacy = entry.carriers.includes('component')
  const surface = !legacy && query.surface ? surfaceAliases[query.surface] ?? query.surface : query.surface
  const owner = !legacy && query.owner ? ownerAliases[query.owner] ?? query.owner : query.owner
  const carrier = !legacy && query.carrier === 'component' ? 'glx-v2' : query.carrier
  const scopesMatch = (scopes: string[]) => scopes.some(scope => (!surface || scope.startsWith(`${surface}:`)) && (!owner || scope.endsWith(`:${owner}`)))
  return (entry.variants ?? [{ scopes: entry.scopes }]).filter(variant =>
    (!query.operation || variant.operation === undefined || variant.operation === query.operation) && (!query.mode || variant.mode === undefined || variant.mode === query.mode)
    && (!carrier || (variant.carriers ?? entry.carriers).includes(carrier)) && scopesMatch(variant.scopes))
}

export function courseAgentCapabilityCacheKey(data: CourseAgentCapabilityData, query: CourseAgentCapabilityQuery = {}): string {
  validateQuery(data, query)
  return JSON.stringify([data.semanticVersion, Object.fromEntries(Object.entries(query).sort(([a], [b]) => a.localeCompare(b)))])
}

class UnsupportedSelector extends Error {}

export function queryCourseAgentCapabilities(data: CourseAgentCapabilityData, query: CourseAgentCapabilityQuery = {}) {
  validateQuery(data, query)
  const words = (query.query ?? '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const selection = Object.fromEntries(Object.entries({ operation: query.operation, mode: query.mode, nativeType: query.nativeType,
    surface: query.surface, owner: query.owner, carrier: query.carrier }).filter(([, value]) => value !== undefined))
  const matches = data.entries.flatMap(entry => {
    if (query.ids && !query.ids.includes(entry.id)) return []
    if (query.kind && entry.kind !== query.kind) return []
    const variants = matchingVariants(entry, query)
    if (!variants.length) return []
    const text = `${entry.id} ${entry.label} ${entry.summary} ${entry.keywords ?? ''}`.toLocaleLowerCase()
    const score = words.reduce((sum, word) => sum + (text.includes(word) ? 1 : 0), 0)
    if (words.length && score === 0) return []
    if (query.task === 'design' && !['recipe', 'component', 'reference', 'skill'].includes(entry.kind)) return []
    if (query.task === 'create' && entry.kind === 'tool' && /\.configure$|\.source$|\.package$/.test(entry.id)) return []
    if ((query.task === 'edit' || query.task === 'repair') && entry.kind === 'tool' && /\.insert$|\.import$|^recipe\.apply$/.test(entry.id)) return []
    let selected: ReturnType<typeof readCourseAgentCapability> | undefined
    if (query.operation || query.mode || query.nativeType) {
      if (entry.kind !== 'tool') return []
      // Narrow before pagination, including for summaries. A missing file or a broken reference still fails the query.
      try { selected = readCourseAgentCapability(data, entry.id, selection) }
      catch (error) { if (error instanceof UnsupportedSelector) return []; throw error }
    }
    return [{ selected, entry: entry.variants ? { ...entry, scopes: [...new Set(variants.flatMap(variant => variant.scopes))],
      carriers: [...new Set(variants.flatMap(variant => variant.carriers ?? entry.carriers))], variants } : entry, score }]
  }).sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
  return {
    version: 1 as const, semanticVersion: data.semanticVersion,
    cacheKey: courseAgentCapabilityCacheKey(data, query), total: matches.length,
    entries: matches.slice(0, query.limit ?? 30).map(({ entry }) => {
      const { keywords: _keywords, ...summary } = entry
      return structuredClone(summary)
    }),
    ...(query.detail === 'full' ? { cards: matches.slice(0, query.limit ?? 30).map(({ entry, selected }) =>
      selected ?? readCourseAgentCapability(data, entry.id, selection)) } : {}),
  }
}

function resolveLocalSchema(root: Record<string, any>, value: unknown): Record<string, any> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  let current = value as Record<string, any>
  const seen = new Set<string>()
  while (typeof current.$ref === 'string' && current.$ref.startsWith('#/')) {
    const reference = current.$ref
    if (seen.has(reference)) throw new Error('能力 Schema 判别器包含循环引用')
    seen.add(reference)
    const resolved = reference.slice(2).split('/').reduce((node: any, key: string) => node?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], root)
    if (!resolved || typeof resolved !== 'object') throw new Error(`能力 Schema 缺少依赖 ${reference}`)
    const { $ref: _reference, ...siblings } = current
    current = { ...resolved, ...siblings }
  }
  return current
}
function discriminator(root: Record<string, any>, branch: unknown, field: string): string[] | undefined {
  const value = resolveLocalSchema(root, resolveLocalSchema(root, branch)?.properties?.[field])
  if (typeof value?.const === 'string') return [value.const]
  return Array.isArray(value?.enum) && value.enum.every((item: unknown) => typeof item === 'string') ? value.enum : undefined
}
function schemaSelection(value: unknown, selectors: Record<string, string>, root: Record<string, any>): unknown {
  if (Array.isArray(value)) return value.map(child => schemaSelection(child, selectors, root))
  if (!value || typeof value !== 'object') return value
  const result = structuredClone(value) as Record<string, any>
  for (const union of ['anyOf', 'oneOf']) {
    if (!Array.isArray(result[union])) continue
    for (const [field, wanted] of Object.entries(selectors)) {
      if (!result[union].some((branch: any) => discriminator(root, branch, field) !== undefined)) continue
      const branches = result[union].filter((branch: any) => discriminator(root, branch, field)?.includes(wanted))
      if (branches.length === 0) throw new UnsupportedSelector(`当前能力不支持 ${field}=${wanted}`)
      result[union] = branches
    }
  }
  for (const [field, wanted] of Object.entries(selectors)) {
    const values = discriminator(root, result, field)
    if (values && !values.includes(wanted)) throw new UnsupportedSelector(`当前能力不支持 ${field}=${wanted}`)
    if (values) result.properties[field] = { ...resolveLocalSchema(root, result.properties[field]), const: wanted }
    if (values) delete result.properties[field].enum
  }
  for (const [key, nested] of Object.entries(result)) {
    if (key !== '$defs' && key !== 'definitions') result[key] = schemaSelection(nested, selectors, root)
  }
  return result
}

/** Keep the complete transitive local $ref closure after selecting a branch. */
function pruneDefinitions(schema: Record<string, any>): Record<string, any> {
  for (const definitionsKey of ['$defs', 'definitions']) {
    const definitions = schema[definitionsKey]
    if (!definitions || typeof definitions !== 'object') continue
    const required = new Set<string>()
    const collect = (value: unknown): void => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) { value.forEach(collect); return }
      const node = value as Record<string, any>
      if (typeof node.$ref === 'string' && node.$ref.startsWith(`#/${definitionsKey}/`)) {
        const name = node.$ref.slice(definitionsKey.length + 3).split('/')[0]!.replaceAll('~1', '/').replaceAll('~0', '~')
        if (!Object.hasOwn(definitions, name)) throw new Error(`能力 Schema 缺少依赖 ${node.$ref}`)
        if (!required.has(name)) { required.add(name); collect(definitions[name]) }
      }
      Object.entries(node).forEach(([key, child]) => { if (key !== '$defs' && key !== 'definitions') collect(child) })
    }
    collect(schema)
    schema[definitionsKey] = Object.fromEntries([...required].sort().map(key => [key, definitions[key]]))
    if (required.size === 0) delete schema[definitionsKey]
  }
  return schema
}

export function readCourseAgentCapability(data: CourseAgentCapabilityData, id: string, options: CourseAgentCapabilityCardOptions = {}) {
  validateQuery(data, {})
  const entry = data.entries.find(value => value.id === id)
  if (!entry) throw new Error(`未知能力 ID: ${id}`)
  if (Object.keys(object(options)).some(key => !['operation', 'mode', 'nativeType', 'surface', 'owner', 'carrier'].includes(key))) throw new Error('未知能力卡字段')
  for (const value of Object.values(options)) if (typeof value !== 'string' || !value.trim()) throw new Error('能力卡选择无效')
  validateQuery(data, options)
  const variants = matchingVariants(entry, options)
  if ((entry.variants || options.surface || options.owner || options.carrier) && !variants.length) throw new Error('当前能力不支持此 operation/mode/Surface/owner/carrier 组合')
  const text = data.files[entry.path]
  if (text === undefined) throw new Error(`能力资源缺失: ${entry.path}`)
  for (const dependency of entry.dependencies ?? []) if (!data.entries.some(value => value.id === dependency)) throw new Error(`能力依赖缺失: ${dependency}`)
  if (!entry.path.endsWith('.json')) return { version: 1 as const, semanticVersion: data.semanticVersion, entry: structuredClone(entry), text }
  const content = JSON.parse(text)
  const selectors = Object.fromEntries(Object.entries(options).filter(([key]) => ['operation', 'mode', 'nativeType'].includes(key)))
  // A scoped query may identify a unique operation/mode without naming it.
  // Its schema must describe the same domain as the matched variant metadata.
  if (Object.keys(options).length) for (const field of ['operation', 'mode'] as const) {
    const value = variants[0]?.[field]
    if (!selectors[field] && value && variants.every(variant => variant[field] === value)) selectors[field] = value
  }
  if (entry.id === 'project.edit' && selectors.operation) {
    // GLX stores the discriminator on each operation, behind a reused schema reference.
    selectors.op = selectors.operation
    delete selectors.operation
    const operations = content.inputSchema.properties.operations
    operations.items = resolveLocalSchema(content.inputSchema, operations.items)
  }
  if (entry.kind === 'tool' && Object.keys(selectors).length) {
    content.inputSchema = pruneDefinitions(object(schemaSelection(content.inputSchema, selectors, content.inputSchema)))
  }
  for (const [field, wanted] of Object.entries(selectors)) {
    const supported = new Set<string>()
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) { value.forEach(visit); return }
      const node = value as Record<string, any>
      const selectedValue = discriminator(content.inputSchema, node, field)
      selectedValue?.forEach(value => supported.add(value))
      Object.values(node).forEach(visit)
    }
    visit(content.inputSchema)
    if (!supported.has(wanted)) throw new UnsupportedSelector(`当前能力不支持 ${field}=${wanted}`)
  }
  if (entry.kind === 'tool' && Object.keys(selectors).length) {
    if (content.references) {
      content.references = options.operation && options.operation !== 'content' ? undefined
        : options.nativeType && Object.hasOwn(content.references, options.nativeType) ? { [options.nativeType]: content.references[options.nativeType] } : content.references
    }
  }
  if (content.conditions && options.operation) content.conditions = content.conditions.filter((condition: { operations?: string[] }) => !condition.operations || condition.operations.includes(options.operation!))
  if (content.variants) content.variants = content.variants.filter((variant: CourseAgentCapabilityVariant) => variants.some(match => match.operation === variant.operation && match.mode === variant.mode))
  if (content.variants) content.supportedScopes = [...new Set(variants.flatMap(variant => variant.scopes))]
  if (content.examples && Object.keys(selectors).length) {
    content.examples = content.examples.filter((example: any) => Object.entries(selectors).every(([field, wanted]) => example[field] === undefined || example[field] === wanted))
    if (options.nativeType && content.examples.some((example: any) => example.nativeType === options.nativeType)) content.examples = content.examples.filter((example: any) => example.nativeType === options.nativeType)
  }
  return { version: 1 as const, semanticVersion: data.semanticVersion, entry: structuredClone(entry.variants ? { ...entry, scopes: content.supportedScopes,
    carriers: [...new Set(variants.flatMap(variant => variant.carriers ?? entry.carriers))], variants } : entry), content }
}

export const courseAgentCapabilityQueryHelp = '保持原生工作目录，运行 node "<query.mjs绝对路径>" [--help] [--id <能力ID> | --query <关键词>] [--operation <操作>] [--mode <模式>] [--nativeType <类型>] [--surface <page|canvas|source>] [--owner <project|page|block>] [--carrier <glx-v2|workspace|office|html|markdown>] [--kind <种类>] [--task <create|edit|repair|design>] [--limit <1..100>] [--semanticVersion <当前版本>] [--summary]。可用 --id project.edit --operation page.update 查看单个工程操作。无参数返回发现入口，定向查询默认返回完整卡片，--summary 只返回索引。'

/** The generated CLI and app share parsing-independent query semantics. */
export function runCourseAgentCapabilityQuery(data: CourseAgentCapabilityData, args: readonly string[]) {
  if (!args.length) return JSON.parse(data.files['discovery.json']!)
  if (args.length === 1 && ['--help', '-h'].includes(args[0]!)) return courseAgentCapabilityQueryHelp
  const query: CourseAgentCapabilityQuery = { detail: 'full' }
  let id: string | undefined
  for (let index = 0; index < args.length; index++) {
    const key = args[index]!
    if (key === '--summary') { query.detail = 'summary'; continue }
    if (!['--id', '--query', '--operation', '--mode', '--nativeType', '--surface', '--owner', '--carrier', '--kind', '--task', '--limit', '--semanticVersion'].includes(key)) throw new Error(`未知查询参数 ${key}；使用 --help 查看帮助`)
    const value = args[++index]
    if (!value || value.startsWith('--')) throw new Error(`缺少查询参数值 ${key}`)
    if (key === '--id') id = value
    else Object.assign(query, { [key.slice(2)]: key === '--limit' ? Number(value) : value })
  }
  if (id) query.ids = [id]
  const result = queryCourseAgentCapabilities(data, query)
  if (id && result.total === 0) throw new Error('当前能力不支持此 operation/mode/Surface/owner 组合')
  return id && query.detail === 'full' ? result.cards![0] : result
}
