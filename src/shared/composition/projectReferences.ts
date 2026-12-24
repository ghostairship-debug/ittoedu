/**
 * Project-relative references written in course HTML/CSS, as laid out in the
 * project files (`slides/`, `components/`, `assets/`, `theme.css`). They are kept
 * verbatim in the stored content; these helpers only read them.
 */

/** `../assets/x.svg`, `./assets/x.svg` and `assets/x.svg` all name `assets/x.svg`. */
export function projectReferencePath(value: string): string | null {
  let raw = value.trim()
  if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null
  raw = (raw.split('#', 1)[0] ?? '').split('?', 1)[0] ?? ''
  try { raw = decodeURI(raw) } catch { /* keep the written text */ }
  raw = raw.replace(/\\/g, '/')
  if (raw.startsWith('/')) return null
  const parts: string[] = []
  // Pages sit one directory below the project root; `..` never leaves the project.
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.length ? parts.join('/') : null
}

/** An asset slot (`assets/...`) that a managed asset may fill later. */
export function assetReferencePath(value: string): string | null {
  const path = projectReferencePath(value)
  return path?.startsWith('assets/') && path.length > 'assets/'.length ? path : null
}

/** `../components/公转模拟.html` -> `公转模拟`. */
export function componentReferenceName(value: string): string | null {
  const path = projectReferencePath(value)
  const match = path ? /^components\/([^/]+)\.html?$/i.exec(path) : null
  return match ? match[1]! : null
}

/** File-name rules shared by component names, so `components/<name>.html` is always a valid file. */
export function courseComponentNameIssue(name: string): string | null {
  if (name.length === 0 || name.length > 80) return '组件名称须为 1–80 个字符'
  if (name !== name.trim() || name.endsWith('.') || name.startsWith('.')) return '组件名称首尾不能是空格或点'
  // eslint-disable-next-line no-control-regex
  if (/[\\\/:*?"<>|#%\u0000-\u001f\u007f]/.test(name)) return '组件名称不能含 \\ / : * ? " < > | # % 或控制字符'
  return null
}

/** Names compare as file names do on Windows. */
export function courseComponentNameKey(name: string): string {
  return name.normalize('NFC').toLowerCase()
}

type CssReference = { start: number; end: number; reference: string }

/** Only direct strings in image-set() denote images. A nested type("...") is metadata. */
export function imageSetStringStarts(css: string): Set<number> {
  const starts = new Set<number>()
  scanCssImages(css, undefined, start => starts.add(start))
  return starts
}

/** A complete url() or (on request) quoted image-set candidate can be replaced by url(...). */
export function cssUrlReferences(css: string, includeImageSetStrings = false): CssReference[] {
  const result: CssReference[] = []
  const add = (start: number, end: number, valueStart: number, valueEnd: number) => {
    result.push({ start, end, reference: decodeCssReference(css.slice(valueStart, valueEnd).trim()) })
  }
  scanCssImages(css, add, includeImageSetStrings ? add : undefined)
  return result
}

type CssConsumer = (start: number, end: number, valueStart: number, valueEnd: number) => void

function scanCssImages(css: string, url?: CssConsumer, imageSet?: CssConsumer) {
  const identifier = /(?:[\w\u0080-\uffff-]|\\(?:[\da-fA-F]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\r\n\f]))+/y
  function skipSpaceAndComments(at: number) {
    while (at < css.length) {
      while (/[\t\n\f\r ]/.test(css[at] ?? '')) at++
      if (!css.startsWith('/*', at)) break
      const end = css.indexOf('*/', at + 2)
      if (end < 0) return css.length
      at = end + 2
    }
    return at
  }
  const imageSets: number[] = []
  let depth = 0
  for (let at = 0; at < css.length;) {
    if (css.startsWith('/*', at)) { at = skipSpaceAndComments(at); continue }
    const start = at
    if (css[at] === '"' || css[at] === "'") {
      const quote = css[at++]!
      while (at < css.length && css[at] !== quote) at += css[at] === '\\' ? 2 : 1
      if (at < css.length && imageSets.at(-1) === depth) imageSet?.(start, at + 1, start + 1, at)
      at++
      continue
    }
    if (css[at] === ')') {
      if (imageSets.at(-1) === depth) imageSets.pop()
      depth = Math.max(0, depth - 1)
      at++
      continue
    }
    identifier.lastIndex = at
    const name = identifier.exec(css)?.[0]
    if (name) {
      at = identifier.lastIndex
      while (/\s/.test(css[at] ?? '')) at++
      if (css[at] !== '(') continue
    } else if (css[at] !== '(') { at++; continue }
    at++
    const fn = decodeCssReference(name ?? '').toLowerCase()
    if (fn !== 'url') {
      depth++
      if (imageSet && (fn === 'image-set' || fn === '-webkit-image-set')) imageSets.push(depth)
      continue
    }
    at = skipSpaceAndComments(at)
    const quote = css[at] === '"' || css[at] === "'" ? css[at++]! : undefined
    const valueStart = at
    while (at < css.length && (quote ? css[at] !== quote : css[at] !== ')')) at += css[at] === '\\' ? 2 : 1
    const valueEnd = at
    if (quote) at = skipSpaceAndComments(at + 1)
    if (css[at] === ')') { at++; url?.(start, at, valueStart, valueEnd) }
  }
}

export function decodeCssReference(value: string): string {
  return value.replace(/\\([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|\\([^\r\n\f])/gi,
    (_, hex: string | undefined, character: string) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : character)
}

export function cssImportReferences(css: string): { start: number; end: number; reference: string; conditions: string }[] {
  const urls = cssUrlReferences(css), result: { start: number; end: number; reference: string; conditions: string }[] = []
  for (let at = 0; at < css.length;) {
    if (css.startsWith('/*', at)) { const end = css.indexOf('*/', at + 2); at = end < 0 ? css.length : end + 2; continue }
    if (css[at] === '"' || css[at] === "'") { const quote = css[at++]!; while (at < css.length && css[at] !== quote) at += css[at] === '\\' ? 2 : 1; at++; continue }
    const opening = /^@import\s+/i.exec(css.slice(at))
    if (!opening) { at++; continue }
    const start = at; at += opening[0].length
    let reference: string | undefined
    const url = urls.find(url => url.start === at)
    if (url) { reference = url.reference; at = url.end }
    else if (css[at] === '"' || css[at] === "'") {
      const quote = css[at++]!, valueStart = at
      while (at < css.length && css[at] !== quote) at += css[at] === '\\' ? 2 : 1
      reference = decodeCssReference(css.slice(valueStart, at)); at++
    }
    const conditionsStart = at
    while (at < css.length && css[at] !== ';') at++
    if (reference !== undefined) result.push({ start, end: Math.min(css.length, at + 1), reference, conditions: css.slice(conditionsStart, at).trim() })
    at++
  }
  return result
}

/** Rewrites bound asset slots in a style text; unbound references stay as written. */
export function resolveCssAssetReferences(
  css: string,
  assets: Readonly<Record<string, { assetId: string }>> | undefined,
  resolveAsset: (assetId: string) => string | undefined,
): string {
  if (!assets) return css
  let output = ''
  let cursor = 0
  for (const reference of cssUrlReferences(css)) {
    const path = assetReferencePath(reference.reference)
    const assetId = path ? assets[path]?.assetId : undefined
    const url = assetId ? resolveAsset(assetId) : undefined
    if (!url) continue
    output += `${css.slice(cursor, reference.start)}url(${JSON.stringify(url)})`
    cursor = reference.end
  }
  return output + css.slice(cursor)
}
