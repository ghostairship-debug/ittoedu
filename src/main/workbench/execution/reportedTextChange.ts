// An ordinary text delta has two sides. Quotation and Markdown wrapping
// affect representation only. Neither identifies a field or grants a write.
function literal(side: string) {
  const pairs: Record<string, string> = { '“': '”', '「': '」', '『': '』', '‘': '’', '"': '"', "'": "'", '`': '`' }
  const value = side.trim()
  const end = pairs[value[0]]
  if (!end) return value
  const close = value.indexOf(end, 1)
  if (close > 0 && close === value.length - 1) return value.slice(1, close)
}

export function pairedTextChange(answer: string, before: string) {
  // A plain substitution is one line. Its right side cannot consume the
  // explanation below it, nor can it silently win over a second change.
  const [line, ...notes] = answer.trim().split(/\r?\n/u)
  if (notes.length && (notes[0].trim() || notes.some(note => /→|->|=>/u.test(note)))) return
  const parts = line.split(/→|->|=>/u)
  if (!before || parts.length !== 2 || literal(parts[0]) !== before) return
  const value = literal(parts[1])
  if (value?.trim() && value !== before) return value
}
