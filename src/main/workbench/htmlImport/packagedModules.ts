import { parse } from 'acorn'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { readHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'
import { dataModule } from '../../../shared/html/csvDataModule'
import { encodeTable } from '../../../shared/html/csvCellSource'

// Only parser-active scripts in this document count. Templates and embedded
// documents have their own lifecycles; their markup cannot opt in this page.
function scripts(html: string) {
  const maps: DefaultTreeAdapterTypes.Element[] = [], modules: DefaultTreeAdapterTypes.Element[] = []
  const ids = new Set<string>()
  let headEnd: number | undefined, base = false
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node) {
      const attr = (key: string) => node.attrs.find(item => item.name === key)?.value
      const id = attr('id')
      if (id) ids.add(id)
      if (node.namespaceURI === 'http://www.w3.org/1999/xhtml' && node.sourceCodeLocation) {
        if (node.tagName === 'base' && attr('href') !== undefined) base = true
        if (node.tagName === 'head') headEnd = node.sourceCodeLocation.endTag?.startOffset
        if (node.tagName === 'script') {
          const type = attr('type')?.trim().toLowerCase()
          if (type === 'importmap') maps.push(node)
          if (type === 'module' && attr('src') === undefined) modules.push(node)
        }
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(readHtmlSourceDocument(html))
  return { maps, modules, ids, headEnd, base }
}

// Vite's ?raw import is a snapshot of the requested working copy.
// Store the text in a non-executable data block. Don't introduce a DOM
// template: authors frequently use the first template to render each row.
function rawFile(specifier: string) {
  if (!/^\.\/[^?#\\]+\.(?:csv|txt)\?raw$/i.test(specifier)) return
  let file: string
  try { file = decodeURIComponent(specifier.slice(2, -4)) } catch { return }
  if (!/[\\:\x00]/.test(file) && file.split('/').every(part => part && part !== '.' && part !== '..')) return file
}

function scriptText(node: DefaultTreeAdapterTypes.Element) {
  return node.childNodes.map(child => 'value' in child ? child.value : '').join('')
}

// Keep aliases owned by the original page, including URL-equivalent keys
// and directory prefixes. Unrelated declarations need no rewriting.
function mappedByPage(maps: DefaultTreeAdapterTypes.Element[], key: string) {
  const base = 'https://local.invalid/'
  const path = new URL(key, base).pathname + '?raw'
  for (const node of maps) {
    try {
      const map = JSON.parse(scriptText(node))
      for (const entries of [map.imports ?? {}, ...Object.values(map.scopes ?? {})])
        for (const alias of Object.keys(entries)) {
          if (!/^(?:\.{1,2}\/|\/)/.test(alias)) continue
          const { pathname, search, hash } = new URL(alias, base)
          const match = pathname + search + hash
          if (path === match || match.endsWith('/') && path.startsWith(match)) return true
        }
    } catch { return true }
  }
  return false
}

function mapping(imports: Record<string, string>) {
  return '<script type="importmap">' + JSON.stringify({ imports }).replaceAll('<', '\\u003c') + '</script>'
}

export type RawTextReader = (filename: string) => Promise<string>

export async function packageHtmlModules(html: string, readText?: RawTextReader): Promise<string> {
  if (!readText || !html.includes('import') || (!html.includes('?raw') && !html.includes('\\'))) return html
  const { maps, modules, ids, headEnd, base } = scripts(html)
  if (base) return html
  const imports: Record<string, string> = {}
  let at = html.length, snapshots = '', index = 0
  for (const node of modules) {
    const code = scriptText(node)
    if (!code.includes('import')) continue
    let program
    try {
      program = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
    } catch { continue } // Leave malformed source available for normal diagnosis and repair.
    for (const item of program.body) {
      if (item.type !== 'ImportDeclaration' || item.attributes.length || typeof item.source.value !== 'string') continue
      const key = item.source.value
      const file = rawFile(key)
      if (!file || imports[key] || mappedByPage(maps, key)) continue
      const source = await readText(file)
      const plain = /\.txt$/i.test(file)
      const crlf = source.includes('\r\n') && !source.replaceAll('\r\n', '').includes('\n')
      const value = crlf ? source.replaceAll('\r\n', '\n') : source
      let id
      do { id = (plain ? 'txt-data-' : 'csv-data-') + index++ } while (ids.has(id))
      imports[key] = dataModule(id, crlf)
      snapshots += '<script type="text/' + (plain ? 'plain' : 'csv') + '" id="' + id + '">' + encodeTable(value) + '</script>'
      at = Math.min(at, node.sourceCodeLocation!.startOffset)
    }
  }
  if (at === html.length) return html
  if (headEnd !== undefined) at = Math.min(at, headEnd)
  const block = mapping(imports) + snapshots
  return html.slice(0, at) + block + html.slice(at)
}
