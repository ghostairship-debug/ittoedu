import { parse as parseScript, tokenizer } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { HtmlModuleDocument, ModuleCompilationInput, ModuleCompilationResult } from './contracts'
import { childModuleDocumentPath } from './modulePath'
import { webModuleCompilationInput, webModuleGraphForDocument, type WebModuleGraph } from './moduleGraph'

export type CompileWebProgram = (input: ModuleCompilationInput) => Promise<ModuleCompilationResult>
type Edit = { start: number; end: number; value: string }

const quote = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

const classicMarkers = ['data-cw-defer', 'data-cw-async', 'data-guoling-classic-source', 'data-guoling-classic-url', 'data-guoling-classic-src']

export function classicScriptUrl(source: string, path: string, attribute = path) {
  // Keep the executable data URL in the markup for reopening. Only this
  // script element reports the original URL, even through a saved alias.
  let first
  try {
    first = parseScript(source, { ecmaVersion: 'latest', allowHashBang: true }).body
      .find(statement => statement.type !== 'ExpressionStatement' || statement.directive === undefined)
  } catch { return source } // Leave syntax supported only by the delivery compiler intact.
  if (!first) return source
  const url = JSON.stringify(new URL(path, 'https://guoling.local/').href)
  // Insert after directives without wrapping top-level declarations.
  // Read through the native attribute again if the author replaces it later.
  const restore = `;((script)=>{
    const read=script.getAttribute, packed=read.call(script,"src");
    this.Object.defineProperties(script,{
      src:{configurable:true,
        get(){if(read.call(this,"src")===packed)return ${url};delete this.src;return this.src},
        set(value){delete this.src;this.src=value}},
      getAttribute:{configurable:true,writable:true,value(name){
        const value=read.call(this,name);
        return this===script&&value===packed&&typeof name==="string"&&name.toLowerCase()==="src" ? ${JSON.stringify(attribute)} : value;
      }}
    });
  })(this.document.currentScript);\n`
  return source.slice(0, first.start) + restore + source.slice(first.start)
}

/** Import keeps some external scripts inline. Restore the same classic
 * script and parser timing for both Blob playback and editable files. */
export function capturedClassicScript(attrs: Record<string, string>, body: string) {
  if (!classicMarkers.some(key => Object.hasOwn(attrs, key))) return
  const type = (attrs.type ?? (attrs.language ? `text/${attrs.language}` : 'text/javascript')).trim().toLowerCase()
  if (type && !/^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/.test(type)) return
  const source: string = Object.hasOwn(attrs, 'data-guoling-classic-source') ? JSON.parse(attrs['data-guoling-classic-source']) : body
  const retained = Object.entries(attrs).filter(([name]) => name !== 'src' && !classicMarkers.includes(name))
    .map(([name, value]) => ` ${name}="${quote(value)}"`).join('')
  const defer = Object.hasOwn(attrs, 'data-cw-defer') && !Object.hasOwn(attrs, 'defer') ? ' defer' : ''
  const async = Object.hasOwn(attrs, 'data-cw-async') && !Object.hasOwn(attrs, 'async') ? ' async' : ''
  const path = attrs['data-guoling-classic-url']
  return { source: path ? classicScriptUrl(source, path, attrs['data-guoling-classic-src']) : source, opening: `<script${retained}${defer}${async} src="` }
}

function apply(source: string, edits: Edit[]) {
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + value + source.slice(end)
  }
  return source
}

function scriptUrl(code: string) {
  return 'data:text/javascript;charset=utf-8,' + code.replace(/[\x00-\x20"'%#?&<>]/g, encodeURIComponent)
}

// Use one native module identity per original URL. The import map preserves
// shared evaluation and cycles, including entries in different script tags.
// Workers have no access to the page's import map, so their imports use URLs.
export function portableModuleMap(graph: WebModuleGraph, aliases?: Map<string, string>, bindings?: Readonly<Record<string, string>>) {
  // A reopened reader can mix its original import map with new local scripts.
  let index = 0
  const names = new Map(Object.keys(graph.modules).map(path => {
    while (bindings && Object.hasOwn(bindings, 'reader-m' + index)) index++
    return [path, 'reader-m' + index++] as const
  }))
  for (const [alias, path] of aliases ?? []) names.set(path, alias)
  const workers = new Map<string, string>()
  const pending = new Set<string>()
  function prepare(path: string, worker = false): string {
    const cached = worker && workers.get(path)
    if (cached) return cached
    const module = graph.modules[path]
    if (!module) throw new Error('缺少离线模块 ' + path)
    if (pending.has(path)) throw new Error('不能内嵌循环引用的工作线程模块 ' + path)
    pending.add(path)
    const edits: Edit[] = module.imports.map(ref => ({
      start: ref.start, end: ref.end, value: JSON.stringify(worker ? prepare(ref.path, true) : names.get(ref.path)!),
    }))
    if (module.moduleUrls?.length) {
      for (const token of tokenizer(module.code, { ecmaVersion: 'latest', sourceType: 'module' })) {
        const value = 'value' in token ? token.value : undefined
        if (token.type.label === 'string' && typeof value === 'string' && value.startsWith('guoling-module-url:')) {
          edits.push({ start: token.start, end: token.end, value: JSON.stringify(prepare(value.slice('guoling-module-url:'.length), true)) })
        }
      }
    }
    pending.delete(path)
    const url = scriptUrl(apply(module.code, edits)) + '#' + names.get(path)
    if (worker) workers.set(path, url)
    return url
  }
  const imports = Object.fromEntries([...names].map(([path, name]) => [name, prepare(path)]))
  return { names, element: '<script type="importmap">' + JSON.stringify({ imports }) + '</script>' }
}

/** Each parser document keeps its original script slots. No runtime loader,
 * document.write, or serialized functions are needed for a local reader. */
export async function portablePrograms(html: string, modules: Record<string, string> | undefined,
  compile: CompileWebProgram, unavailable: (reason: string) => Error = reason => new Error(reason),
  minifyClassic?: (code: string) => Promise<string>, moduleOverrides?: HtmlModuleDocument['moduleOverrides'],
  classicImports?: Record<string, Record<string, string>>) {
  if (!modules && !/data-cw-(?:defer|async)|data-guoling-classic-(?:source|url)/i.test(html)) return html
  let graph: WebModuleGraph | undefined
  const prepared = modules && webModuleCompilationInput({ html, modules, moduleOverrides }, classicImports)
  if (modules) {
    if (!prepared) throw unavailable('未找到本地 ES 模块的执行入口。')
    const result = await compile(prepared.input)
    if (result.status !== 'ready') throw unavailable(result.diagnostics.map(item => item.message).join('；'))
    if (!result.artifact.modules) throw unavailable('缺少本地 ES 模块编译结果。')
    graph = { modules: result.artifact.modules, entries: prepared.entries }
  }

  async function project(source: string, documentPath: string): Promise<string> {
    const local = webModuleGraphForDocument(graph, documentPath)
    const aliases = new Map<string, string>()
    for (const name of Object.keys(classicImports?.[documentPath] ?? {})) {
      const path = local?.entries[documentPath ? documentPath + ':' + name : name]
      if (path) aliases.set(name, path)
    }
    const map = local && Object.keys(local.entries).length
      ? portableModuleMap(local, aliases, prepared?.documentContexts[documentPath]?.bindings) : undefined
    const edits: Edit[] = []
    const pending: Promise<void>[] = []
    let scriptIndex = 0, frameIndex = 0, insertAt: number | undefined
    function visit(node: DefaultTreeAdapterTypes.Node) {
      // An inline event handler can be the document's only import() site.
      if (aliases.size && insertAt === undefined && 'tagName' in node && node.attrs.some(attr => /^on[a-z]+$/i.test(attr.name)))
        insertAt = node.sourceCodeLocation?.startOffset
      if ('tagName' in node && node.tagName === 'iframe') {
        const index = frameIndex++, srcdoc = node.attrs.find(a => a.name === 'srcdoc')
        const span = node.sourceCodeLocation?.attrs?.srcdoc
        if (srcdoc && span) pending.push(project(srcdoc.value, childModuleDocumentPath(documentPath, index)).then(value => {
          edits.push({ start: span.startOffset, end: span.endOffset, value: 'srcdoc="' + quote(value) + '"' })
        }))
      }
      if ('tagName' in node && node.tagName === 'script') {
        const index = scriptIndex++, location = node.sourceCodeLocation
        if (!location?.startTag) return
        const attrs = Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value]))
        const entry = local?.entries[documentPath ? documentPath + ':' + index : String(index)]
        const start = location.startOffset, end = location.endOffset
        if (map && (entry || aliases.size)) insertAt ??= start
        if (entry && map) {
          const rest = node.attrs.filter(a => !['src', 'integrity', 'data-guoling-module-base'].includes(a.name))
            .map(a => ' ' + a.name + '="' + quote(a.value) + '"').join('')
          const load = 'import ' + JSON.stringify(map.names.get(entry)) + ';'
          edits.push({ start, end, value: '<script' + rest + (attrs.src === undefined
            ? '>' + load : ' src="' + scriptUrl(load) + '">') + '</script>' })
        } else {
          const classic = capturedClassicScript(attrs, source.slice(location.startTag.endOffset, location.endTag?.startOffset ?? end))
          if (classic) pending.push(Promise.resolve(minifyClassic ? minifyClassic(classic.source) : classic.source).then(code => {
            edits.push({ start, end, value: classic.opening + scriptUrl(code) + '"></script>' })
          }))
        }
      }
      if ('childNodes' in node) node.childNodes.forEach(visit)
    }
    visit(parse(source, { sourceCodeLocationInfo: true }))
    await Promise.all(pending)
    if (map && insertAt !== undefined) edits.push({ start: insertAt, end: insertAt, value: map.element })
    return apply(source, edits)
  }
  return project(html, '')
}
