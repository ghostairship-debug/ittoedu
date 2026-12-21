import type { ComponentImplementation } from '../../../shared/contracts/component-platform/project'
import { BUILTIN_SOURCE_ENTRIES } from '../../../components/builtin-source/entries'
import { builtinComponentSourceLoaders } from '../../../shared/generated/componentBuiltinSourceLoaders'
import { componentRuntimeSourceIdentity } from '../../../shared/componentRegistryIdentity'

export type SourceImplementation = Extract<ComponentImplementation, { kind: 'source' }>
const entries: Readonly<Record<string, string>> = BUILTIN_SOURCE_ENTRIES
const sources = new Map<string, SourceImplementation>()
const pending = new Map<string, Promise<SourceImplementation>>()

function sourceEntry(key: string): string | undefined {
  return Object.hasOwn(entries, key) ? entries[key] : undefined
}

/** Source readiness is a small fact; callers need not load code merely to list a builtin. */
export function hasBuiltinComponentSource(key: string): boolean {
  const entry = sourceEntry(key)
  return entry !== undefined && sources.has(entry)
}

/** Prepare only the requested runtime closure. Aliases share the same entry request and cache. */
export async function loadBuiltinComponentSource(key: string): Promise<SourceImplementation | undefined> {
  const entry = sourceEntry(key)
  if (entry === undefined) return undefined
  let request = pending.get(entry)
  if (!request) {
    const load = builtinComponentSourceLoaders[entry]
    if (!load) throw new Error(`默认组件 ${key} 的源码制品缺失，请重新生成开发构建。`)
    request = load().then(source => { sources.set(entry, source); return source }).catch(error => {
      pending.delete(entry)
      throw error
    })
    pending.set(entry, request)
  }
  await request
  return getBuiltinComponentSource(key)
}

export async function prepareBuiltinComponentSources(keys: readonly string[]): Promise<void> {
  await Promise.all([...new Set(keys)].map(loadBuiltinComponentSource))
}

/** Pure planners read a closure only after their existing asynchronous caller prepared it. */
export function getBuiltinComponentSource(key: string): SourceImplementation | undefined {
  const entry = sourceEntry(key)
  if (entry === undefined) return undefined
  const source = sources.get(entry)
  if (!source) throw new Error(`默认组件 ${key} 的完整源码尚未准备，请先等待该源码加载完成。`)
  return { ...source }
}

export const builtinComponentSourceKeys: readonly string[] = Object.freeze(Object.keys(entries))

// These embedded Web modules predate optional authoring schema fields.
// Their handlers are unchanged. Do not extend this to arbitrary user modules.
const previousWebModules = new Set([
  '5b6436cd44ac596d6edf8efcd44a5a366ea368ce69e2440e9b8506f775f35e2d', // last build with the component schemas bundled
  '89c7b750fe060550c622793ae8a215321bafd56b77cf35bb367cf7b1e1a9c832', // before textRevision
  'f962e626b44846d456856736d9fa7e5703baaab975ee3ee89d47d33be1916d13', // before workbookReading
  'f481ea08443e435c7d08d4ea155bf7ee2e3011819257e3163a00aa40ea6cfc89', // e70e24d22, before inline images and row permutations
  'ba10312f650700d6490ae3ddd055ed92694c442392eeb2087751c9e0242b6813', // ec8784941, before jsxLiteral
  'e7b4d7b33c61febaf514d6927a2c769aaa7cddcda1bba3dcc339c7b62d4ae5d3',
  '96042ef0c9a1e6067e05572735be472ea3e307b1c5980bd14a541f17984590af',
])
export async function builtinWebRouteSource(source?: string) {
  if (!source) return false
  return source === (await loadBuiltinComponentSource('guoling.web'))?.source || previousWebModules.has(componentRuntimeSourceIdentity(source))
}
