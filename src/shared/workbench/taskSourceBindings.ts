import { moduleImportReferences } from '../runtime/moduleImportReferences'

/** Host-only source interpretation. Neither form grants access to a source. */
export type PreparedTaskModuleBindings = Readonly<Record<string, { source: string; version: string }>>
export type SealedTaskModuleBindings = Readonly<Record<string, { name: string; digest: string }>>
export interface FrozenTaskSourceBindings {
  name: string
  digest: string
  moduleBindings: SealedTaskModuleBindings
}

export class TaskSourceBindingError extends Error {
  readonly code = 'invalid-source-binding'
  constructor(message: string) { super(message); this.name = 'TaskSourceBindingError' }
}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeName = (name: string) => !!name && !/[\\\0:]/.test(name) && name.split('/').every(part => !!part && part !== '.' && part !== '..')
const extension = (name: string) => {
  const leaf = name.split('/').at(-1) ?? '', index = leaf.lastIndexOf('.')
  return index < 0 ? '' : leaf.slice(index).toLowerCase()
}
function bindingReferences(value: unknown): Array<readonly [string, { source: string; version: string }]> {
  if (value === undefined) return []
  if (!object(value)) throw new TaskSourceBindingError('冻结源码的模块绑定格式无效')
  return Object.entries(value).map(([specifier, reference]) => {
    if (!specifier || specifier.includes('\0') || !object(reference) || typeof reference.source !== 'string' || !reference.source
      || typeof reference.version !== 'string' || !reference.version)
      throw new TaskSourceBindingError('冻结源码的模块绑定缺少确定来源与版本')
    return [specifier, { source: reference.source, version: reference.version }] as const
  }).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
}

/** Resolve only exact identities in this authorized capture, before any copy exists. */
export function resolveTaskSourceBindings(sources: readonly {
  source: string; version?: string; name: string; bytes: Uint8Array; mimeType?: string; moduleBindings?: PreparedTaskModuleBindings
}[], digest: (bytes: Uint8Array) => string): FrozenTaskSourceBindings[] {
  type Source = typeof sources[number]
  const key = (source: { source: string; version?: string }) => JSON.stringify([source.source, source.version])
  const pool = new Map<string, Source[]>(), canonical = new Map<string, { name: string; digest: string }>()
  for (const source of sources) {
    const identity = key(source), group = pool.get(identity)
    if (group) group.push(source); else pool.set(identity, [source])
  }
  const references = new Map<Source, ReturnType<typeof bindingReferences>>()
  const refs = (source: Source) => {
    let value = references.get(source)
    if (!value) { value = bindingReferences(source.moduleBindings); references.set(source, value) }
    return value
  }
  const hashes = new Map<Uint8Array, string>()
  const hash = (bytes: Uint8Array) => { let value = hashes.get(bytes); if (!value) { value = digest(bytes); hashes.set(bytes, value) } return value }
  return sources.flatMap(source => {
    if (source.moduleBindings === undefined) return []
    if (!safeName(source.name)) throw new TaskSourceBindingError('模块绑定的冻结文件名称无效')
    const bindings = refs(source).map(([specifier, reference]) => {
      const identity = key(reference), accepted = canonical.get(identity)
      if (accepted) return [specifier, accepted] as const
      const targets = pool.get(identity) ?? []
      if (!targets.length) throw new TaskSourceBindingError('模块绑定 ' + specifier + ' 没有唯一且同版本的已授权冻结来源')
      if (targets.some(target => !safeName(target.name))) throw new TaskSourceBindingError('模块绑定的冻结文件名称无效')
      const first = targets[0]!
      if (targets.length > 1) {
        // Grouped pages keep their full relative directories. Repeated capture
        // of one logical source is equivalent only with the same original
        // bytes and interpretation; a copied prefix grants no new authority.
        const interpretation = JSON.stringify(refs(first))
        if (typeof first.mimeType !== 'string' || !first.mimeType || new Set(targets.map(target => target.name)).size !== targets.length
          || targets.some(target => target.mimeType !== first.mimeType || extension(target.name) !== extension(first.name)
            || target.bytes.byteLength !== first.bytes.byteLength || target.bytes.some((byte, index) => byte !== first.bytes[index])
            || JSON.stringify(refs(target)) !== interpretation))
          throw new TaskSourceBindingError('模块绑定 ' + specifier + ' 的同源同版本副本存在字节、解释或入口冲突')
        // Equal source bytes alone cannot prove that ./dep resolves equally in
        // two physical directories. Only a syntax-proven explicit module graph
        // is eligible; unknown/dynamic/base-sensitive interpretation stays out.
        try {
          if (!['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'].includes(extension(first.name))) throw new Error('重复模块类型尚无等价解释证明')
          const imports = moduleImportReferences(new TextDecoder('utf-8', { fatal: true }).decode(first.bytes),
            { commonJs: true, rejectLocationDependent: true })
          const bound = new Set(refs(first).map(([name]) => name))
          if (imports.some(value => value.reference === undefined || !bound.has(value.reference)))
            throw new Error('重复模块含动态或未显式绑定的导入')
        } catch (error) {
          throw new TaskSourceBindingError('模块绑定 ' + specifier + ' 的目录解释未证明等价：' + (error instanceof Error ? error.message : String(error)))
        }
      }
      // Choose deterministically inside the already-authorized pool; do not
      // infer a dependency from physical proximity or change any copied file.
      const target = targets.reduce((selected, value) => value.name < selected.name ? value : selected)
      const resolved = { name: target.name, digest: hash(target.bytes) }
      // This cache lives only during this synchronous immutable capture. Failed
      // proofs are never cached and nothing crosses jobs, runs or permissions.
      canonical.set(identity, resolved)
      return [specifier, resolved] as const
    })
    return bindings.length ? [{ name: source.name, digest: hash(source.bytes), moduleBindings: Object.fromEntries(bindings) }] : []
  })
}

/** A sealed binding may address only an exact member of its original manifest. */
export function validateSealedTaskModuleBindings(value: unknown, files: readonly { name: string; digest: string }[]): SealedTaskModuleBindings | undefined {
  if (value === undefined) return undefined
  if (!object(value) || !Object.keys(value).length) throw new TaskSourceBindingError('封存模块绑定格式无效')
  return Object.fromEntries(Object.entries(value).map(([specifier, raw]) => {
    if (!specifier || specifier.includes('\0') || !object(raw) || typeof raw.name !== 'string' || !safeName(raw.name)
      || typeof raw.digest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.digest)
      || files.filter(file => file.name === raw.name && file.digest === raw.digest).length !== 1)
      throw new TaskSourceBindingError(`封存模块绑定 ${specifier} 不属于原文件组的确定名称与摘要`)
    return [specifier, { name: raw.name, digest: raw.digest }]
  }))
}
