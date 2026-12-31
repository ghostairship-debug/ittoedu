import { documentSourceReplacement, sequenceSourceEditRanges } from '../../shared/document/sourceMerge'

// A single minified line can contain an entire work or an inline recording.
// Keep just the edited columns in that case, with enough text to locate them.
function changedLines(before: string[], after: string[]) {
  let rows: string[]
  if (before.length === 1 && after.length === 1 && Math.max(before[0].length, after[0].length) > 512) {
    const edit = documentSourceReplacement(before[0], after[0])!
    const start = Math.max(0, edit.from - 48)
    rows = ['列 ' + (start + 1), '-' + before[0].slice(start, edit.to + 48),
      '+' + after[0].slice(start, edit.from + edit.text.length + 48)]
  } else rows = [...before.map(line => '-' + line), ...after.map(line => '+' + line)]
  return rows.map(row => row.length > 1024 ? row.slice(0, 512) + '…省略，按需 read…' + row.slice(-256) : row).join('\n')
}

export function computeMinimalHumanDiff(previousText: string, currentText: string): string {
  const before = previousText.split(/\r?\n/), after = currentText.split(/\r?\n/)
  const hunks = sequenceSourceEditRanges(before, after).map(({ from, to, nextFrom, nextTo }) => {
    const header = '@@ -' + (from + 1) + ',' + (to - from) + ' +' + (nextFrom + 1) + ',' + (nextTo - nextFrom) + ' @@'
    return header + '\n' + changedLines(before.slice(from, to), after.slice(nextFrom, nextTo))
  })
  const diff = hunks.join('\n')
  return diff.length > 8192 ? diff.slice(0, 8000) + '\n…其余变更请按需 read 当前稿' : diff
}
