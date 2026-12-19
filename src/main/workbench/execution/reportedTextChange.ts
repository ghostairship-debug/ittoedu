/** Read a quoted result of a completed edit in the assistant's answer.
 * The caller owns the one submitted text field, its value and the grant.
 * No request text, file name, guessed destination or prose-only suggestion
 * can supply any of these. An explicit before/after must match the selection. */
export function reportedTextChange(answer: string, before: string) {
  const text = answer.trim()
  const values: string[] = []
  const sentence = text.replace(/(?:“([^”\n]+)”|「([^」\n]+)」|『([^』\n]+)』|‘([^’\n]+)’|"([^"\n]+)"|`([^`\n]+)`)/gu,
    (_, ...groups) => {
      values.push(groups.slice(0, 6).find(group => typeof group === 'string')!)
      return '\u0000'
    })
  if (!values.length || values.length > 2 || text.includes('\u0000') || values.length === 2 && values[0] !== before) return
  const literal = values.at(-1)!
  if (literal === before || !literal.trim()) return
  // Only parse a complete assertion. Quotes alone, proposals and questions
  // are ordinary conversation. Keep punctuation inside the replacement.
  const claim = sentence.replace(/\*\*(\u0000)\*\*/gu, '$1').replace(/[ \t]*\u0000[ \t]*/gu, '\u0000')
  if (values.length === 2 && /^\u0000(?:→|->|=>)\u0000[。.]?$/u.test(claim)) return literal
  // A second clause can retract the first or offer a different version.
  // Only an explicit statement about the remainder is independent of
  // the selected field. "The original is unchanged" is not such a claim.
  const declaration = claim.replace(/[。！.!]$/u, '').replace(
    /[，。,] *(?:其余|其他|其它|剩余|剩下|别的)[\p{L}\p{N} _-]*(?:未(?:改动?|更改|修改|变化)|不变|保持原样)$/u, '')
  const result = /^(?:我)?已(?:经)?(?:(?:将|把)(?:[\p{L}\p{N} _-]+|\u0000))?(?:改|换|修改|更改|替换|更新|调整|重命名)(?:为|成|成了)[：:]?\u0000$/u
  const english = /^(?:I(?:'ve| have)? )?(?:changed|updated|renamed|replaced) [\p{L}\p{N} _-]+ (?:to|with)\u0000$/iu
  if (result.test(declaration) || english.test(declaration)) return literal
}
