import { equalComponentValue as equal } from '../componentValue'
import type { WorkspaceCourseDiff } from './workspaceCourseDiff'

export type RecordChange = (object: string, change: string, before: string, after: string) => void
export const compact = (text: string) => text.length <= 112 ? text : text.slice(0, 78) + '…' + text.slice(-28)
export const rowLimit = 200

export function changeList() {
  const result: WorkspaceCourseDiff = { changes: [], total: 0 }
  const record: RecordChange = (object, change, left, right) => {
    if (left === right) return
    result.total++
    if (result.changes.length < rowLimit) result.changes.push({ object: compact(object), change,
      before: compact(left) || '空白', after: compact(right) || '空白' })
  }
  return { result, record }
}

// Inserting or removing a sibling doesn't itself reorder the surviving objects.
export function compareOrder(left: string[], right: string[], names: Map<string, string>, label: string, change: string, record: RecordChange) {
  if (equal(left, right)) return
  const prior = new Set(left), next = new Set(right)
  const old = left.filter(id => next.has(id)), current = right.filter(id => prior.has(id))
  if (equal(old, current)) return
  const describe = (keys: string[]) => keys.map(id => names.get(id)).join('、')
  const [a, b] = excerpt(describe(old), describe(current))
  record(label, change, a, b)
}

// Show the changed passage instead of two identical prefixes in a long text.
export function excerpt(a: string, b: string) {
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  const from = Math.max(0, start - 22)
  return [a, b].map(text => (from ? '…' : '') + compact(text.slice(from)))
}
