import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { elementAt, type EditorHit } from './glxSourceEditing'
import { requestInlineBox, requestInlineHit, type InlinePlacement } from './glxInlineTarget'

export type InlineMember = { placement: InlinePlacement; hit: EditorHit }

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
  const tree = inspectHtmlSource(p.source)
  return distinctMembers(result.hits.flatMap(({ hit, x, y }) =>
    hit.liveBox?.movable || elementAt(tree, hit.box, hit.imageIndex) ? [{ placement: { ...p, x, y, candidate: hit.candidate }, hit }] : []))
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
