// A display-only suffix edit must leave the single number and its prefix
// untouched. Equal numbers alone never establish where the reading came from.
export function captionFormat(baseline: string, edited: string) {
  const numeric = /^([^\d]*?)([+-]?\d+(?:\.\d+)?)([^\d]*)$/u
  const match = numeric.exec(baseline)
  if (!match || baseline === edited || String(Number(match[2])) !== match[2]) return
  const head = match[1]!, start = head.length + match[2]!.length
  if (!edited.startsWith(baseline.slice(0, start)) || /\d/u.test(edited.slice(start))) return
  return { value: Number(match[2]), original: (value: number) => head + value + match[3],
    display: (live: string) => {
      const part = numeric.exec(live)
      if (part && part[1] === head && part[3] === match[3]) return head + part[2] + edited.slice(start)
    } }
}
