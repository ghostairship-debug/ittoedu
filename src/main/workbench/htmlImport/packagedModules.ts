import { moduleImportReferences } from '../../../shared/runtime/moduleImportReferences'
import { resolveHtmlBase, resolveSitePath } from '../../../shared/html/resourcePath'
import { createHash } from 'node:crypto'
import { threeModule } from './threeModule'
import { isBarePackageSpecifier, resolveThirdPartyModule, type ThirdPartyModuleOptions } from './thirdPartyModule'
import { basename, dirname, posix } from 'node:path'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { htmlBaseHref, readHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'
import { dataModule } from '../../../shared/html/csvDataModule'
import { encodeTable } from '../../../shared/html/csvCellSource'
import { filmModule } from './filmModule'
import { voiceModule } from './voiceModule'
import { readViteBuild } from './localViteBuild'
import { readViteDevScript } from '../htmlPreview/localDevelopment'

// Only parser-active scripts in this document count. Templates and embedded
// documents have their own lifecycles; their markup cannot opt in this page.
function scripts(html: string) {
  const maps: DefaultTreeAdapterTypes.Element[] = [], modules: DefaultTreeAdapterTypes.Element[] = []
  const ids = new Set<string>()
  let headEnd: number | undefined
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node) {
      const attr = (key: string) => node.attrs.find(item => item.name === key)?.value
      const id = attr('id')
      if (id) ids.add(id)
      if (node.namespaceURI === 'http://www.w3.org/1999/xhtml' && node.sourceCodeLocation) {
        if (node.tagName === 'head') headEnd = node.sourceCodeLocation.endTag?.startOffset
        if (node.tagName === 'script') {
          const type = attr('type')?.trim().toLowerCase()
          if (type === 'importmap') maps.push(node)
          if (type === 'module') modules.push(node)
        }
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  const document = readHtmlSourceDocument(html)
  visit(document)
  const base = resolveHtmlBase('', htmlBaseHref(document) ?? '')
  return { maps, modules, ids, headEnd, base }
}

// Vite's ?raw import is a snapshot of the requested working copy.
// Store the text in a non-executable data block. Don't introduce a DOM
// template: authors frequently use the first template to render each row.
function rawFile(specifier: string) {
  if (!/^\.\/[^?#\\]+\.(?:csv|txt|svg)\?raw$/i.test(specifier)) return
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
  // Bare names resolve against bare prefixes, independently of URL aliases.
  const normalize = (value: string) => /^(?:\.{1,2}\/|\/)/.test(value) ? new URL(value, 'https://local.invalid/').href : value
  const path = normalize(key)
  for (const node of maps) {
    try {
      const map = JSON.parse(scriptText(node))
      for (const entries of [map.imports ?? {}, ...Object.values(map.scopes ?? {})])
        for (const alias of Object.keys(entries)) {
          const match = normalize(alias)
          if (path === match || match.endsWith('/') && path.startsWith(match)) return true
        }
    } catch { return true }
  }
  return false
}

function mapping(imports: Record<string, string>, runtime = false) {
  return `<script type="importmap"${runtime ? ' data-guoling-runtime="importmap"' : ''}>` + JSON.stringify({ imports }).replaceAll('<', '\\u003c') + '</script>'
}

const RUNTIME_IMPORTMAP_RE = /<script\b[^>]*\bdata-guoling-runtime=(["'])importmap\1[^>]*>[\s\S]*?<\/script>/gi

/** Strip only the reversible host-injected runtime importmap when projecting source to an author. */
export function stripBuiltinRuntime(html: string): string {
  return html.includes('data-guoling-runtime') ? html.replace(RUNTIME_IMPORTMAP_RE, '') : html
}

/** Reversible single-file assembly for built-in guoling/film and guoling/voice imports.
 * Leaves author code, formatting, and custom importmaps completely untouched. */
export function packageBuiltinRuntime(html: string): string {
  if (!/guoling\/(?:film|voice)/i.test(html)) return html
  const clean = stripBuiltinRuntime(html)
  const { maps, modules, headEnd } = scripts(clean)
  const imports: Record<string, string> = Object.create(null)
  let at = clean.length
  for (const node of modules) {
    if (node.attrs.some(attr => attr.name === 'src')) continue
    for (const key of importsIn(scriptText(node))) {
      if (key !== 'guoling/film' && key !== 'guoling/voice') continue
      if (imports[key] || mappedByPage(maps, key)) continue
      const library = Buffer.from(key === 'guoling/voice' ? voiceModule() : filmModule())
      imports[key] = 'data:text/javascript;base64,' + library.toString('base64')
      at = Math.min(at, node.sourceCodeLocation!.startOffset)
    }
  }
  if (at === clean.length) return clean
  if (headEnd !== undefined) at = Math.min(at, headEnd)
  return clean.slice(0, at) + mapping(imports, true) + clean.slice(at)
}

export type RawTextReader = (filename: string) => Promise<string>

type PackageOptions = Omit<ThirdPartyModuleOptions, 'entry'> & {
  readModule?: (path: string) => Promise<string | undefined>
  baseDir?: string
}

function importsIn(code: string) {
  if (!/import|export/.test(code)) return []
  try { return moduleImportReferences(code).flatMap(item => item.reference ?? []) }
  catch { return [] } // The source reader and compiler own syntax diagnostics.
}

export function hasModuleEntry(source: string) {
  return /module/i.test(source) && scripts(source).modules.length > 0
}

export function usesPackage(source: string) {
  return /module/i.test(source) && scripts(source).modules.some(node => importsIn(scriptText(node)).some(key => key === 'three' || isBarePackageSpecifier(key)))
}

// Only the exact previous host bundles may be replaced in a playback copy.
// Locally edited data modules, scopes and mappings belong to the author.
const oldFilmBundles = new Set([
  // d184347a6, before preview clock ownership (desktop and esbuild).
  '99362b895e56f2b09f670a323d4a0287e1e331cebb979c938dccafab4e5bc03d',
  '7b22be303096a8faab2f39c87e130ff6b06db4f6c12d69b5c1a0934ff4c85847',
  'fe17113fb486dcde14adec6b372c603e2aa07a4fa75f1eb0dbc6102d654167bb',
  // Previous tsc and esbuild builds, with and without whitespace minification.
  'b9d036af036b87516ac02bb1a815d0d363c580324f5b698f13f505ef869a0bc3',
  '27e5bd553243ecb24bd4b8076ccd5b85f4e6dcf5e0dc0e16ece182d43037e2fa',
  'ab8596af2e01b47f5dc4a3738427781d3cca6700a5140983da017f021c1d0059',
  // ecdf6b464
  '9f1ff78aba04e039c92f91890b830a5efc7fbcd36f09529356d9e5fa03ad92d2',
  '16e5e7270f3b765a722a7d3571ad9db824874c4e7e25e58b1273c7a7f4fc173b',
])

export async function packageHtmlModules(html: string, readText?: RawTextReader, entry?: string,
  options: PackageOptions = {}): Promise<string> {
  if (!/module|import/i.test(html)) return html
  if (html.includes('data-guoling-runtime')) html = stripBuiltinRuntime(html)
  const { maps, modules, ids, headEnd, base: rawBase } = scripts(html)
  const base = options.baseDir ? resolveHtmlBase(options.baseDir, rawBase ?? '') : rawBase
  if (html.includes('guoling/film')) for (const map of maps) {
    const location = map.sourceCodeLocation
    if (!location?.startTag || !location.endTag) continue
    let mapping
    try { mapping = JSON.parse(scriptText(map)) } catch { continue }
    const url = mapping?.imports?.['guoling/film']
    if (typeof url !== 'string' || !url.startsWith('data:text/javascript;base64,') ||
      !oldFilmBundles.has(createHash('sha256').update(url).digest('hex'))) continue
    const start = location.startTag.endOffset, end = location.endTag.startOffset
    mapping.imports['guoling/film'] = 'data:text/javascript;base64,' + Buffer.from(filmModule()).toString('base64')
    const body = JSON.stringify(mapping).replaceAll('<', '\\u003c')
    return packageHtmlModules(html.slice(0, start) + body + html.slice(end), readText, entry, options)
  }
  const imports: Record<string, string> = Object.create(null)
  const readModule = options.readModule ?? readText
  const visited = new Set<string>()
  let at = html.length, snapshots = '', index = 0, checkedVite = false
  for (const node of modules) {
    const src = node.attrs.find(attr => attr.name === 'src')?.value
    const keys = new Set<string>()
    // Only follow reachable modules. Raw imports in external files keep their
    // own importer and remain the responsibility of the local module graph.
    async function follow(dir: string | null, ref: string) {
      const file = dir !== null && resolveSitePath(dir, ref)
      if (!readModule || !file || visited.has(file) || !/\.[cm]?js$/i.test(file)) return
      visited.add(file)
      const code = await readModule(file)
      if (code === undefined) return
      for (const key of importsIn(code)) {
        if (/^(?:\.{1,2}\/|\/)/.test(key)) await follow(posix.dirname(file), key)
        else keys.add(key)
      }
    }
    if (src !== undefined) await follow(base, src)
    else for (const key of importsIn(scriptText(node))) {
      keys.add(key)
      if (/^(?:\.{1,2}\/|\/)/.test(key)) await follow(base, key)
    }
    // Resolve pinned core packages (e.g. three@0.170.0) before subpaths (three@0.170.0/add.js)
    // so bare `three` inside an addon binds to the exact pinned version instead of host three.
    const orderedKeys = [...keys].sort((a, b) => Number(a.includes('/')) - Number(b.includes('/')))
    for (const key of orderedKeys) {
      const file = readText && base !== null && rawFile(key) && resolveSitePath(base, key)
      const builtin = key === 'three' || key === 'guoling/film' || key === 'guoling/voice'
      const externalPkg = !file && !builtin && isBarePackageSpecifier(key)
      if (!file && !builtin && !externalPkg) continue
      if (imports[key] || mappedByPage(maps, key)) continue
      // A Vite entry owns both library versions and raw imports, even before
      // the dev server starts. Only callers with directory access pass a path.
      if (!checkedVite && entry && basename(entry).toLowerCase() === 'index.html') {
        const root = dirname(entry)
        if (await readViteDevScript(root) || await readViteBuild(root)) return html
        checkedVite = true
      }
      if (externalPkg) {
        const library = await resolveThirdPartyModule(key, { ...options, entry })
        if (!library) continue
        imports[key] = 'data:text/javascript;base64,' + library.toString('base64')
        const threeAddon = /^three(?:@([^/]+))?\//.exec(key)
        if (threeAddon && !imports.three && !mappedByPage(maps, 'three')) {
          const pinned = threeAddon[1]
          if (pinned) {
            const coreKey = 'three@' + pinned
            if (imports[coreKey]) imports.three = imports[coreKey]
            else {
              const core = await resolveThirdPartyModule(coreKey, { ...options, entry })
              if (core) imports.three = 'data:text/javascript;base64,' + core.toString('base64')
            }
          } else {
            imports.three = 'data:text/javascript;base64,' + (await threeModule()).toString('base64')
          }
        }
        at = Math.min(at, node.sourceCodeLocation!.startOffset)
        continue
      }
      if (!readText || !file) {
        const library = key === 'three' ? await threeModule()
          : Buffer.from(key === 'guoling/voice' ? voiceModule() : filmModule())
        imports[key] = 'data:text/javascript;base64,' + library.toString('base64')
        at = Math.min(at, node.sourceCodeLocation!.startOffset)
        continue
      }
      const source = await readText(file)
      const plain = !/\.csv$/i.test(file)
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
