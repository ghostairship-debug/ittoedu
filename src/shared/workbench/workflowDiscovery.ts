import { z } from 'zod'
import { resourceContentSha256 } from '../resourceContent'
import type { StudioNode } from './studioPlan'

// A method names the public fields it consumes. A saved board never supplies
// the source, its authorization or its value.
const text = z.string().trim().min(1)
const publicField = text.refine(name => name !== '$ref' && name !== '$artifact',
  '图引用保留键 $ref 和 $artifact 不能作为公开字段名。')
export const materialRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ slot: text, kind: z.literal('fields'), fields: z.array(publicField).min(1), keyColumn: publicField.optional() }),
  z.strictObject({ slot: text, kind: z.literal('image'), preview: z.literal(true).optional() }),
])

export type WorkflowFields = Record<string, string | number | boolean | null>
type Origin = NonNullable<StudioNode['origin']>
type Material = { id: string; sourceVersion: string; authorizationId: string } & (
  | { kind: 'fields'; fields: WorkflowFields }
  | { kind: 'fields'; records: WorkflowFields[]; keyColumn: string; workbook?: string }
  | { kind: 'image'; source: string }
)
/** The host supplies its current authorized snapshots, or undefined for a
 * revoked/missing input. authorizationId is a scope identity, never a grant. */
export type WorkflowMaterialLookup = (origin: Origin, slot: string) => Material | undefined
export type WorkflowMaterialInput = {
  slot: string; id: string; sourceVersion: string; fields?: WorkflowFields; records?: WorkflowFields[]; keyColumn?: string
  /** Host-only. Only the image source is a delegation input. */
  source?: string; workbook?: string; preview?: true
}

export function workflowDigest(value: unknown) {
  return resourceContentSha256(new TextEncoder().encode(JSON.stringify(value)))
}

function contentDigest(material: Material) {
  const ordered = (fields: WorkflowFields) => Object.keys(fields).sort().map(key => [key, fields[key]])
  return workflowDigest(material.kind === 'image' ? ['image', material.source]
    : 'records' in material ? ['records', material.keyColumn, material.records.map(ordered)]
    : ['fields', ordered(material.fields)])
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
      return { slot, id, sourceVersion, source: source.source,
        ...(request.kind === 'image' && request.preview && { preview: true as const }) }
    }
    if (request.kind !== 'fields' || current.kind !== 'fields') throw new Error('素材类型不一致。')
    const project = (row: WorkflowFields, names: string[]) => Object.fromEntries(names.map(name => {
      const field = publicField.parse(name)
      if (/电话|备注|内部|经费|非公开|名单/.test(field)) throw new Error('「' + slot + '」仅可使用公开字段。')
      if (!Object.hasOwn(row, field)) throw new Error('「' + slot + '」缺少已授权字段「' + field + '」。')
      return [field, row[field]]
    }))
    if ('fields' in source) return { slot, id, sourceVersion, fields: project(source.fields, request.fields) }
    const { keyColumn, workbook } = source
    if (request.keyColumn && request.keyColumn !== keyColumn) throw new Error('「' + slot + '」业务键与授权不一致。')
    const names = [...new Set([keyColumn, ...request.fields])]
    const keys = new Set<string>()
    const records = source.records.map(row => {
      const view = project(row, names)
      const key = String(view[keyColumn] ?? '').trim()
      if (!key || keys.has(key)) throw new Error('「' + slot + '」业务键缺失或重复。')
      keys.add(key)
      return view
    })
    if (!records.length) throw new Error('「' + slot + '」没有公开记录。')
    return { slot, id, sourceVersion, keyColumn, records, ...(workbook && { workbook }) }
  })
}
