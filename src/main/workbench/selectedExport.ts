import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { htmlBaseHref, readHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { documentFileStamp } from './documentJournal'
import { publishNewFile } from './publishNewFile'

export function canonicalExportPath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

// HTML trims ASCII whitespace. Other spaces, e.g. U+3000, are part of the filename.
const trimHtmlSpace = (value: string) => value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')

function refreshTarget(content: string) {
  const delay = /^\d+(?:\.\d*)?[\t\n\f\r ]*[;,]/.exec(content)
  if (!delay) return ''
  const address = trimHtmlSpace(content.slice(delay[0].length)).replace(/^url[\t\n\f\r ]*=[\t\n\f\r ]*/i, '')
  return address.replace(/^(['"])(.*)\1$/s, '$2')
}

/** Navigation (including download links) stays in the page. It is not a request
 * to load or embed the linked files, but they must survive a re-export. */
export function htmlNavigationPaths(entry: string, html: string, files: ReadonlyMap<string, Uint8Array>) {
  const paths = new Set<string>()
  const root = pathToFileURL(entry)
  function resolve(reference: string, base: URL) {
    // Root-relative links in a local site use the entry directory.
    return base.protocol === 'file:' && /^\/(?!\/)/.test(reference)
      ? new URL('.' + reference, root) : new URL(reference, base)
  }
  function collect(source: string, page: URL) {
    // A bare href in srcdoc inherits the enclosing base just like href="".
    const { tokens } = scanHtmlSource(source)
    let base = page
    // Links can be activated from templates, but a base inside a template
    // cannot change the address of links in the surrounding document.
    if (tokens.some(tag => tag.name === 'base')) {
      const href = htmlBaseHref(readHtmlSourceDocument(source))
      if (href !== undefined) {
        try { base = resolve(trimHtmlSpace(href), page) } catch { /* use the document URL */ }
      }
    }
    for (const tag of tokens) {
      if (tag.name === 'iframe') {
        const child = tag.attributes?.find(attr => attr.name === 'srcdoc')?.decodedValue
        if (child) collect(child, base)
      }
      let attribute: string
      if (tag.name === 'a' || tag.name === 'area') attribute = 'href'
      else if (tag.name === 'meta' && tag.attributes?.find(attr => attr.name === 'http-equiv')?.decodedValue?.toLowerCase() === 'refresh')
        attribute = 'content'
      else if (tag.name === 'form') attribute = 'action'
      else if (tag.name === 'button' || tag.name === 'input') {
        const type = tag.attributes?.find(attr => attr.name === 'type')?.decodedValue?.toLowerCase()
        // Buttons submit by default. Only submit and image inputs do.
        if (tag.name === 'button' && (type === 'reset' || type === 'button')) continue
        if (tag.name === 'input' && type !== 'submit' && type !== 'image') continue
        attribute = 'formaction'
      } else continue
      const link = tag.attributes?.find(attr => attr.name === attribute)
        ?? (attribute === 'href' ? tag.attributes?.find(attr => attr.name === 'xlink:href') : undefined)
      if (!link) continue
      const value = trimHtmlSpace(link.decodedValue ?? '')
      const reference = attribute === 'content' ? refreshTarget(value) : value
      // Even an empty href resolves against <base>. Empty form actions
      // submit to the document itself, independently of the base.
      if (!reference && attribute !== 'href') continue
      try {
        const url = resolve(reference, base)
        if (url.protocol === 'file:' && !url.host) paths.add(fileURLToPath(url))
      } catch { /* Keep invalid links as authored. */ }
    }
  }
  collect(html, root)
  for (const [name, bytes] of files) if (/\.html?$/i.test(name))
    collect(decodeHtmlSource(bytes).text, pathToFileURL(path.resolve(path.dirname(entry), name)))
  return [...paths]
}

/** Both exporters resolve the destination directory before checking the captured source paths. */
export async function matchesHtmlSource(target: string, sources: readonly string[], replacing: boolean, navigation?: readonly string[]) {
  // A link may legitimately point to the new file being created.
  if (replacing && navigation?.length) sources = [...sources, ...navigation]
  const key = canonicalExportPath(target)
  if (sources.some(source => canonicalExportPath(source) === key)) return true
  // References retain their URL spelling, including directory junctions.
  // A new file is published without replacement and needs no extra lookups.
  if (!replacing) return false
  for (let i = 0; i < sources.length; i += 32) {
    const paths = await Promise.all(sources.slice(i, i + 32).map(source => fs.realpath(source).catch(() => undefined)))
    if (paths.some(source => source && canonicalExportPath(source) === key)) return true
  }
  return false
}

const exportWrites = new Map<string, Promise<unknown>>()
export function serializeExport<T>(filename: string, work: () => Promise<T>): Promise<T> {
  const key = canonicalExportPath(filename)
  const next = (exportWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(work)
  exportWrites.set(key, next)
  void next.finally(() => { if (exportWrites.get(key) === next) exportWrites.delete(key) }).catch(() => undefined)
  return next
}

async function exportStamp(target: string) {
  try {
    const stat = await fs.lstat(target, { bigint: true })
    return stat.isFile() ? documentFileStamp(stat) : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** The picker can only confirm replacement at the exact path it returned. */
export async function selectedExportStamp(target: string, pickedPath = target) {
  if (pickedPath !== target) return
  const stamp = await exportStamp(target)
  if (stamp === null) throw new Error('导出目标不是普通文件，请另选保存位置。')
  return stamp
}

/** Only serialize the final check and publication, not encoding or staging. */
export function publishSelectedExport(candidate: string, target: string, selected: string | undefined, signal?: AbortSignal) {
  return serializeExport(target, async () => {
    signal?.throwIfAborted()
    if (selected === undefined) return publishNewFile(candidate, target)
    if (await exportStamp(target) !== selected)
      throw Object.assign(new Error('导出期间目标文件发生变化，未覆盖。'), { code: 'EEXIST' })
    signal?.throwIfAborted()
    await fs.rename(candidate, target)
  })
}
