import type { EditorHit } from './glxSourceEditing'
import { requestInlineBox, requestInlineHit, type InlinePlacement } from './glxInlineTarget'

type Field = { rect: EditorHit['rect']; text: string }
export type InlineMember = { placement: InlinePlacement; hit: EditorHit; fields?: Field[] }

export function selectedFields(items: InlineMember[]): Field[] {
  return items.flatMap(({ fields, hit }) => fields ?? [{ rect: hit.rect,
    text: hit.text?.trim() || hit.latex || hit.box.at(-1)?.id || hit.box.at(-1)?.name || '对象' }])
}

export function selectionHint(fields: Field[]) {
  const caption = fields.map(({ rect, text }) =>
    `(${Math.round(rect.x)},${Math.round(rect.y)}) ${text.trim().slice(0, 50)}`).join('、')
  return `已选 ${fields.length} 项（网页内坐标） ${caption}`.slice(0, 512)
}

function containsBox(a: EditorHit, b: EditorHit) {
  return a.box.every(({ name, id, index }, i) => {
    const step = b.box[i]
    return step?.name === name && step.index === index && step.id === id
  })
}

export function sameBox(a: EditorHit, b: EditorHit) {
  return a.box.length === b.box.length && containsBox(a, b) && a.list?.key === b.list?.key
}

// A selected parent already moves its descendants, including the artwork
// inside a button. Never apply a second translation to a nested item.
export function distinctMembers(items: InlineMember[]) {
  return items.filter(({ hit }, index) => !items.some(({ hit: other }, i) =>
    (other.box.length < hit.box.length || i < index) && containsBox(other, hit)))
}

export async function enclosedMembers(p: InlinePlacement, rect: EditorHit['rect'], signal: AbortSignal) {
  const result = await requestInlineBox(p, rect, signal)
  if (!result?.hits.length) return []
  // Referencing a visible field doesn't require a writable source position.
  // Geometry commands resolve and check all owners just before the edit.
  const items: InlineMember[] = []
  for (const { hit, x, y, field } of result.hits) {
    const part = field && hit.inline && hit.text ? { rect: hit.inline, text: hit.text } : undefined
    const same = part && items.find(item => item.fields && sameBox(item.hit, hit))
    if (same && part) same.fields!.push(part)
    else items.push({ placement: { ...p, x, y, candidate: hit.candidate }, hit, fields: part ? [part] : undefined })
  }
  return distinctMembers(items)
}

export async function checkMembers(items: InlineMember[], signal: AbortSignal) {
  return Promise.all(items.map(async ({ hit, placement }) => {
    const checked = await requestInlineHit(placement, signal)
    if (!checked || JSON.stringify(checked.box) !== JSON.stringify(hit.box) ||
        checked.liveBox?.selector !== hit.liveBox?.selector || checked.list?.key !== hit.list?.key || checked.translate !== hit.translate)
      throw new Error('画面或原稿已经变化，请重新定位。')
    return checked
  }))
}
