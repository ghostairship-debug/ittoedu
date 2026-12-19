import type { ComponentAuthorField, ComponentInstance } from '../../shared/contracts/component-platform'
import { webModuleCompilationInput } from '../../components/web/moduleGraph'
import type { WebData } from '../../components/web/data'
import { programTextLookup, replaceProgramText } from '../../shared/html/programTextBindings'
export { replaceProgramText }

/** Only the top-level scripts the player actually starts. Files for another
 * document and unused package members must not compete for a canvas hit. */
export function programScriptEntries(data: WebData) {
  if (!data.modules) return []
  let graph
  try { graph = webModuleCompilationInput(data) } catch { return [] }
  if (!graph) return []
  const paths = new Set(Object.entries(graph.entries).filter(([key]) => !key.includes(':')).map(([, path]) => path))
  return [...paths].flatMap(path => {
    const text = data.modules?.[path]
    return typeof text === 'string' ? [{ path, text }] : []
  })
}

// A hit test, an editability probe and the actual write can share the
// immutable component data. Never carry a record address to a new revision.
const lookups = new WeakMap<object, ReturnType<typeof programTextLookup>>()
export function programTextOrigin(instance: ComponentInstance, field: ComponentAuthorField) {
  const { data } = instance
  const { binding, scope, authorKey } = field
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string'
    || !binding || !authorKey || binding.textSlot || (binding.textIndex ?? 0) !== 0
    || scope?.['document:path'] || scope?.['html:frame'] || instance.authoring?.programLink
    || instance.authoring?.records?.[authorKey]?.overrides.text !== undefined
    || binding.baseline !== field.initialValue) return
  let lookup = lookups.get(data)
  if (!lookup) {
    lookup = programTextLookup(data.html, programScriptEntries(data as WebData))
    lookups.set(data, lookup)
  }
  return lookup(authorTextHit(binding))
}

export function authorTextHit(binding: NonNullable<ComponentAuthorField['binding']>) {
  return { domPath: binding.path.map(({ tag, index }) => ({ name: tag, index })), rawText: binding.baseline }
}

export function programTextChange(instance: ComponentInstance, field: ComponentAuthorField, value: string) {
  const hit = programTextOrigin(instance, field)
  if (!hit) return
  const { file } = hit
  const next = value === field.initialValue ? file.text : replaceProgramText(hit, value)
  if (next === undefined) throw new Error(typeof hit.literal === 'number' ? '这处文字来自程序数字，请输入数字。' : '程序数据已变化，请重新点选要修改的文字。')
  return { path: file.path ? ['modules', file.path] : ['html'], value: next }
}
