import { normalize } from 'node:path'

/** A transport failure never authorizes an operation. Only a subsequent complete
 * html.create may finish this source, with an exact overlap at the cut. */
export interface HtmlCreationDraft {
  source: string
  overlap: string
  fields: Record<string, unknown>
}

export function finishPageDraft(draft: HtmlCreationDraft, input: unknown) {
  const target = draft.fields.path
  if (typeof target === 'string' && input && typeof input === 'object' && 'path' in input
    && (typeof input.path !== 'string' || normalize(input.path) !== normalize(target)))
    throw new Error('未写入。断流前的网页是 ' + JSON.stringify(target) + '。续写请省略 path 或沿用该路径。')
  if (!input || typeof input !== 'object' || !('content' in input) || typeof input.content !== 'string'
    || !input.content.startsWith(draft.overlap))
    throw new Error('未写入。请从这段原文开始续写 content，原样保留开头：' + JSON.stringify(draft.overlap))
  return { ...input, ...draft.fields, content: draft.source + input.content.slice(draft.overlap.length) }
}

export function interruptedPageDraft(raw: string, prior?: HtmlCreationDraft) {
  // Only decode a top-level content string and fully received fields. Discard
  // a split escape or surrogate, never copy the argument envelope into HTML.
  try {
    let input
    let cutInSource = false
    try { input = JSON.parse(raw) }
    catch {
      const match = /"content"\s*:\s*"(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*/.exec(raw)
      if (!match) return
      const end = match.index + match[0].length
      // Keep completed top-level options after content even when steps were cut.
      const after = /^"((?:\s*,\s*(?:"(?:path|illustration)"\s*:\s*"(?:[^"\\]|\\.)*"|"finish"\s*:\s*(?:true|false)(?=\s*[,}]|\s*$)))*)/.exec(raw.slice(end))
      cutInSource = !after
      input = JSON.parse(raw.slice(0, end) + '"' + (after?.[1] ?? '') + '}')
    }
    const { content, ...fields } = prior ? finishPageDraft(prior, input) : input
    if (typeof content !== 'string') return
    if (typeof fields.finish !== 'boolean') delete fields.finish
    const received = content.replace(/[\uD800-\uDBFF]$/, '')
    const start = prior?.source.length ?? 0
    // Re-author only a short unfinished line in this increment. A long line
    // (e.g. minified HTML) keeps its original cut and exact overlap.
    const line = received.lastIndexOf('\n') + 1
    const unfinishedLine = cutInSource && line < received.length && received.length - line <= 256 && received.slice(start, line).trim()
      ? received.slice(line) : undefined
    const source = unfinishedLine ? received.slice(0, line) : received
    const added = source.slice(start)
    if (!added.trim()) return
    const overlap = Array.from(source.slice(-64)).slice(-32).join('')
    const draft: HtmlCreationDraft = { source, overlap, fields }
    const message = '上次 html.create 断流，未执行。下列数据是已保留的源码' + (prior ? '增量' : '')
      + '和参数。继续用 html.create，content 从 overlap 原文开始，'
      + (unfinishedLine ? '参考 unfinishedLine 重写被截断的整行，' : '')
      + '接着写完余下源码，软件自动合并。保留的参数无需重复。\n'
      + JSON.stringify({ ...fields, content: added, overlap, unfinishedLine })
    return { draft, message }
  } catch { return }
}
