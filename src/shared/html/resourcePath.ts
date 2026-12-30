/** Resolve local site paths only. Callers own file access and confinement. */
export function resolveRelative(baseDir: string, reference: string): string | null {
  let raw = reference.trim()
  if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null
  raw = (raw.split('#', 1)[0] ?? '').split('?', 1)[0] ?? ''
  if (!raw) return null
  // The query and fragment have already been removed. Decode the remaining
  // filename exactly once, including escaped +, & and #, as the reader does.
  try { raw = decodeURIComponent(raw) } catch { /* 保留无法解码的路径文本 */ }
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(raw)) return null
  const parts = (baseDir ? baseDir.split('/') : []).concat(raw.replace(/\\/g, '/').split('/'))
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') { if (out.length && out.at(-1) !== '..') out.pop(); else out.push('..'); continue }
    out.push(part)
  }
  return out.join('/')
}

export function resolveSitePath(base: string, reference: string): string | null {
  if (reference.startsWith('//') || reference.includes('\\')) return null
  const key = reference.startsWith('/') ? resolveRelative('', reference.slice(1)) : resolveRelative(base, reference)
  return key && key !== '..' && !key.startsWith('../') ? key : null
}

export function resolveResourcePath(baseDir: string, reference: string): string | null {
  return reference.startsWith('/') && !/^https?:\/\//i.test(baseDir)
    ? resolveSitePath('', reference)
    : resolveRelative(baseDir, reference)
}
