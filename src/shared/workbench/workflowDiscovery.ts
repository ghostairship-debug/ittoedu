import { z } from 'zod'
import { resourceContentSha256 } from '../resourceContent'
import type { StudioNode } from './studioPlan'

// A method names the public fields it consumes. A saved board never supplies
// the source, its authorization or its value.
const text = z.string().trim().min(1)
const publicField = text.refine(name => name !== '$ref' && name !== '$artifact',
  '图引用保留键 $ref 和 $artifact 不能作为公开字段名。')
export const materialRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ slot: text, kind: z.literal('fields'), fields: z.array(publicField).min(1) }),
  z.strictObject({ slot: text, kind: z.literal('image') }),
])

type Fields = Record<string, string | number | boolean | null>
type Origin = NonNullable<StudioNode['origin']>
type Material = { id: string; sourceVersion: string; authorizationId: string } & (
  | { kind: 'fields'; fields: Fields }
  | { kind: 'image'; source: string }
)
/** The host supplies its current authorized snapshots, or undefined for a
 * revoked/missing input. authorizationId is a scope identity, never a grant. */
export type WorkflowMaterialLookup = (origin: Origin, slot: string) => Material | undefined
export type WorkflowMaterialInput = {
  slot: string; id: string; sourceVersion: string; fields?: Fields; source?: string
}

export function workflowDigest(value: unknown) {
  return resourceContentSha256(new TextEncoder().encode(JSON.stringify(value)))
}

function contentDigest(material: Material) {
  return workflowDigest(material.kind === 'image' ? ['image', material.source]
    : ['fields', Object.keys(material.fields).sort().map(key => [key, material.fields[key]])])
}

/** A shared slot has one frozen source. The compiler receives only each
 * consumer's projection, never the underlying workbook or the grant. */
export function bindWorkflowMaterials(node: StudioNode, lookup: WorkflowMaterialLookup | undefined,
  shared: Map<string, Material>, contents: Map<string, string>, pins: string[]): WorkflowMaterialInput[] {
  if (!node.origin || node.kind !== 'html') throw new Error('已有素材仅用于有明确来源的 HTML 方法。')
  const origin = node.origin
  return node.materials!.map(request => {
    const { slot } = request
    const current = lookup?.(origin, slot)
    if (!current?.id || !current.sourceVersion || !current.authorizationId || current.kind !== request.kind)
      throw new Error('缺少「' + slot + '」的当前素材或授权。')
    const source = shared.get(slot) ?? current
    if (source.id !== current.id || source.kind !== current.kind)
      throw new Error('同名素材「' + slot + '」来源冲突。')
    if (source.sourceVersion !== current.sourceVersion) throw new Error('素材「' + slot + '」版本冲突。')
    if (source.authorizationId !== current.authorizationId) throw new Error('素材「' + slot + '」授权冲突。')
    const { id, sourceVersion, authorizationId } = source
    // Identity holds across independent goals too, even when slots are not shared.
    const key = JSON.stringify([id, sourceVersion]), digest = contentDigest(current)
    if (contents.has(key) && contents.get(key) !== digest)
      throw new Error('素材「' + slot + '」同一版本内容冲突。')
    contents.set(key, digest)
    shared.set(slot, source)
    pins.push(JSON.stringify([slot, id, sourceVersion, authorizationId, digest]))
    if (source.kind === 'image') {
      if (!source.source) throw new Error('缺少「' + slot + '」的图片引用。')
      return { slot, id, sourceVersion, source: source.source }
    }
    if (request.kind !== 'fields' || current.kind !== 'fields') throw new Error('素材类型不一致。')
    const fields = Object.fromEntries(request.fields.map(name => {
      const field = publicField.parse(name)
      if (!Object.hasOwn(current.fields, field) || !Object.hasOwn(source.fields, field))
        throw new Error('「' + slot + '」缺少已授权字段「' + field + '」。')
      return [field, source.fields[field]]
    }))
    return { slot, id, sourceVersion, fields }
  })
}
