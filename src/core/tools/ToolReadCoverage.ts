export interface SourceSplice { from: number; to: number; inserted: number }
type Range = { from: number; to: number }
/** Exact host-acknowledged edits, never a heuristic diff or a new grant. */
export function mapAcknowledgedRange<T extends Range>(range: T, edits: readonly SourceSplice[], mode: 'selection' | 'literal' = 'selection'): T {
  let next = { ...range }
  for (const edit of edits) {
    const delta = edit.inserted - (edit.to - edit.from)
    // A pending patch must still cover exactly its original literal. A
    // regenerated playback block at either edge stays outside that target.
    if (edit.to <= next.from && (mode === 'literal' || edit.from < next.from)) next = { ...next, from: next.from + delta, to: next.to + delta }
    // A deletion leaves an empty range. Replacing the next character at
    // that position is still after it. Only a point insertion can expand it.
    else if (edit.from >= next.to && (mode === 'literal' || edit.to > next.from)) { /* outside, after */ }
    else if (mode === 'literal') throw new Error('原文范围已改变，整组补丁未提交。')
    else if (next.from <= edit.from && next.to >= edit.to) next = { ...next, to: next.to + delta }
    else throw new Error('旧范围仅被部分覆盖，需重新定位')
  }
  return next
}
