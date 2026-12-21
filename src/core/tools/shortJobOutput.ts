/** A prefix of program output, with its position in the full owner log. */
export function shortJobOutput(logs: unknown, job: string, after = 0) {
  const value = logs as { entries?: Array<{ cursor: number; message: string; stream: string }> }
  if (!Array.isArray(value?.entries)) throw new Error('作业日志快照不可用')
  const entries: NonNullable<typeof value.entries> = []
  const output = { entries, complete: false, nextAfter: after, ...(after && { setupLogEntries: after }),
    source: { tool: 'file.read', input: { source: 'jobs', job, after } } }
  for (const entry of value.entries.slice(0, 32)) {
    if (!Number.isSafeInteger(entry.cursor) || entry.cursor <= output.nextAfter || typeof entry.message !== 'string')
      throw new Error('作业日志游标无效')
    const next = { ...output, entries: [...entries, entry], nextAfter: entry.cursor,
      source: { tool: 'file.read', input: { source: 'jobs', job, after: entry.cursor } } }
    if (new TextEncoder().encode(JSON.stringify(next)).length > 6144) break
    entries.push(entry); output.nextAfter = entry.cursor; output.source.input.after = entry.cursor
  }
  output.complete = entries.length === value.entries.length
  return output
}
