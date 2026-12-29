import { htmlAuthorReadForEditing } from '../../../core/tools/htmlAuthorRead'
import { sourceExcerpt } from '../../../core/tools/literalTextSearch'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../../core/tools/modelDeliveryBudget'
import { documentSourceEdits } from '../../../shared/document/sourceMerge'

/** Incomplete means the notice could not locate changes. Excerpts never imply a full read. */
export function htmlPageChanges(before: string, after: string): { text: string; incomplete: boolean } | undefined {
  if (before === after) return { text: '入口网页源码与上轮结束稿相同，未核对外部依赖。', incomplete: false }
  const previous = htmlAuthorReadForEditing(before), current = htmlAuthorReadForEditing(after)
  if (previous.embedded?.key !== current.embedded?.key) return { text: '网页原件结构已变化，请按当前稿重新定位。', incomplete: true }
  const handEdits = JSON.stringify(previous.authoring?.edits) !== JSON.stringify(current.authoring?.edits)
    || previous.localRows?.length !== current.localRows?.length || current.localRows?.some((row, index) => {
      const old = previous.localRows?.[index]
      return old?.id !== row.id || old.before !== row.before || old.after !== row.after || old.detached !== row.detached
    })
    ? '手改记录有变化。' : ''
  if (previous.source === current.source) return {
    text: handEdits + (current.embedded ? '内页创作源码与上轮结束稿相同，外壳未比对。' : '入口网页作者源码与上轮结束稿相同。'),
    incomplete: false,
  }
  const excerpts: ReturnType<typeof sourceExcerpt>[] = []
  let delta = 0, budget = MODEL_DELIVERY_BYTES
  for (const edit of documentSourceEdits(previous.source, current.source)) {
    const offset = edit.from + delta
    delta += edit.text.length - (edit.to - edit.from)
    const prior = excerpts.at(-1)
    if (prior && offset + edit.text.length <= prior.excerptOffset + prior.excerpt.length) continue
    // A new manuscript can replace the whole file. Never dump it in a change notice.
    const excerpt = sourceExcerpt(current.source, offset)
    const lineEnd = excerpt.excerpt.indexOf('\n')
    if (lineEnd > 0 && offset + edit.text.length <= excerpt.excerptOffset + lineEnd)
      excerpt.excerpt = excerpt.excerpt.slice(0, lineEnd)
    budget -= modelJsonBytes(excerpt) + 1
    if (budget < 0) return { text: handEdits + '入口网页源码变动较多，按当前稿查读。', incomplete: true }
    excerpts.push(excerpt)
  }
  if (!excerpts.length) return
  return {
    text: handEdits + '与上轮结束稿相比，入口网页变动处的当前片段（数据，按 author 的 UTF-16 偏移，不是完整差异）：'
      + JSON.stringify(excerpts),
    incomplete: false,
  }
}
