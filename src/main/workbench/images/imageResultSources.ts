import { parse, type AnyNode, type CallExpression, type MemberExpression } from 'acorn'
import { javascriptKind, resolveRelative } from '../../../core/htmlImport/extractHtmlResources'
import type { JsNode } from '../../../core/htmlImport/frameworks/react1927'
import { indexJavaScriptReferences } from '../../../core/htmlImport/javascriptClosureProof'
import type { LocatedEdit } from '../../../core/tools/textPatchMatch'
import { cssUrlReferences } from '../../../shared/composition/projectReferences'
import { decodeHtmlEntities, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import { parseGeneratedImageReference } from '../../../shared/workbench/images'

export type ResultImageReader = (resource: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>

export function imageResultReference(value: string) {
  const ref = value.trim()
  if (ref.startsWith('cw-result:')) {
    try { return decodeURIComponent(ref.slice('cw-result:'.length)) }
    catch { return null }
  }
  return ref.startsWith('workspace-image:') || parseGeneratedImageReference(ref) ? ref : null
}

/** Resolve result handles before publishing a standalone page, without creating sibling files. */
export async function inlinePageImages(html: string, read: ResultImageReader, edit?: LocatedEdit, keepMissing = false,
  skipHandles?: ReadonlySet<string>): Promise<string> {
  if (edit && !mayHaveResult(edit.text, 'html')) return edit.text
  const unavailable = (resource: string): never => {
    throw new Error(`无法内嵌图片「${resource}」。请使用已就绪图片回执中的完整 htmlSource。`)
  }
  const rewrite = imageResultRewriter(async resource => {
    // A failed slot may name a readable older image that was never approved as a fallback.
    if (skipHandles?.has(resource)) return undefined
    const image = await read(resource).catch(error => {
      if (error instanceof Error && error.name === 'AbortError') throw error
      return null
    })
    // A partial html.create draft retains its exact slot URL for diagnosis and repair.
    if (!image?.bytes.length) return keepMissing ? undefined : unavailable(resource)
    return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}`
  }, unavailable)
  if (!edit) return rewrite(html, 'html')
  // A patch may supply just the value of src. Parse it in context and return
  // only the replacement, leaving the surrounding authored source untouched.
  const suffix = html.slice(edit.to)
  const result = await rewrite(html.slice(0, edit.from) + edit.text + suffix, 'html',
    { from: edit.from, to: edit.from + edit.text.length })
  return result.slice(edit.from, result.length - suffix.length)
}

const resultMarker = /(?:cw-result:|workspace-image:|@image_)/i
const textProperties = new Set(['textContent', 'innerText', 'nodeValue', 'alt', 'title', 'ariaLabel'])
const imageProperties = new Set(['src', 'poster', 'href', 'backgroundImage', 'srcset'])
const textAttributes = new Set(['aria-label', 'title', 'alt', 'data-note'])
function mayHaveResult(source: string, kind: 'html' | 'css' | 'module') {
  return resultMarker.test(source) || source.includes('\\') || kind === 'html' && /&(?:#|[a-z][a-z0-9]*;)/i.test(source)
}

type ScriptSink = 'text' | 'image' | undefined
type ScriptReferences = ReturnType<typeof indexJavaScriptReferences>

function staticString(node?: AnyNode) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked
}

function memberName(node: MemberExpression) {
  return !node.computed && node.property.type === 'Identifier' ? node.property.name : staticString(node.property) ?? ''
}

export interface MaterialScriptScope {
  shadowed: ReadonlySet<string>
  shared: ReadonlySet<string>
  classicFiles: ReadonlySet<string>
  opaque?: boolean
}

/** Classic scripts share global bindings, even when the declaring script has no result markers. */
export function materialScriptGlobals(html: string, files?: ReadonlyMap<string, Uint8Array>, names: Iterable<string> = []): MaterialScriptScope {
  const shadowed = new Set<string>()
  const classicFiles = new Set<string>()
  const parsed: { classic: boolean; index: ScriptReferences; code: string }[] = []
  let opaque = false
  function collect(source: string, baseDir: string) {
    const { tokens } = scanHtmlSource(source)
    const base = tokens.find(t => t.kind === 'start-tag' && t.name === 'base')?.attributes?.find(a => a.name === 'href')?.decodedValue
    if (base) {
      const key = resolveRelative(baseDir, base.endsWith('/') ? base + 'index.html' : base)
      if (key) baseDir = key.slice(0, key.lastIndexOf('/') + 1)
    }
    for (const [i, tag] of tokens.entries()) {
      if (tag.kind !== 'start-tag' || tag.name !== 'script') continue
      const type = tag.attributes?.find(a => a.name === 'type')?.decodedValue
      const kind = javascriptKind(type ?? null)
      if (kind !== 'script' && kind !== 'module') continue
      const classic = kind === 'script'
      const src = tag.attributes?.find(a => a.name === 'src')?.decodedValue
      const body = tokens[i + 1]
      let code: string
      if (src !== undefined) {
        const key = resolveRelative(baseDir, src)
        const bytes = key && files?.get(key)
        if (!bytes) continue
        if (classic) classicFiles.add(key)
        code = new TextDecoder().decode(bytes)
      } else if (body?.rawKind === 'script') code = source.slice(body.span.start, body.span.end)
      else continue
      let root: AnyNode
      try { root = parse(code, { ecmaVersion: 'latest', sourceType: classic ? 'script' : 'module' }) }
      catch { if (classic) opaque = true; continue } // Unparseable classic script may read any global.
      const index = indexJavaScriptReferences(root as unknown as JsNode)
      parsed.push({ classic, index, code })
      if (classic) {
        // Only these globals can grant a text exemption. Escaped identifiers need parsing too.
        if (/\b(?:alert|console|document)\b|\\u/.test(code)) {
          for (const name of index.program.bindings.keys()) shadowed.add(name)
        }
      }
      const globalNames = new Set(['window', 'self', 'globalThis', 'frames'])
      for (const node of index.allNodes) {
        if (node.type === 'WithStatement') { opaque = true; break }
        if (node.type === 'Identifier' && typeof node.name === 'string' && index.isReference(node)
          && (node.name === 'eval' || node.name === 'Function') && !index.bindingOf(node)) { opaque = true; break }
        if (node.type === 'MemberExpression') {
          const member = node as unknown as MemberExpression
          const prop = memberName(member)
          if ((prop === 'eval' || prop === 'Function') && member.object.type === 'Identifier'
            && globalNames.has(member.object.name)
            && !index.bindingOf(member.object as unknown as JsNode)) { opaque = true; break }
        }
        if (node.type === 'VariableDeclarator' || node.type === 'AssignmentExpression') {
          const target = (node.type === 'VariableDeclarator' ? node.id : node.left) as AnyNode | undefined
          const source = (node.type === 'VariableDeclarator' ? node.init : node.right) as AnyNode | null | undefined
          if (target?.type === 'ObjectPattern' && source?.type === 'Identifier'
            && globalNames.has(source.name) && !index.bindingOf(source as unknown as JsNode)) {
            for (const prop of target.properties) {
              if (prop.type !== 'Property') continue
              const key = prop.key.type === 'Identifier' && !prop.computed ? prop.key.name : staticString(prop.key)
              if (key === 'eval' || key === 'Function') { opaque = true; break }
            }
            if (opaque) break
          }
        }
      }
    }
  }
  if (html) collect(html, '')
  for (const name of names) {
    if (!/\.html?$/i.test(name)) continue
    const bytes = files?.get(name)
    if (bytes) collect(decodeHtmlSource(bytes).text, name.slice(0, name.lastIndexOf('/') + 1))
  }
  const shared = new Set<string>()
  const classicScripts = parsed.filter(item => item.classic)
  if (classicScripts.length > 0 && parsed.length > 1) {
    const unsafeFreeReads = parsed.map(({ index }) => {
      const sinks = scriptSinks(() => index, true, shadowed)
      const ids = new Set<string>()
      for (const node of index.allNodes) {
        if (node.type !== 'Identifier' || typeof node.name !== 'string' || !index.isReference(node)) continue
        // Local bindings do not read a classic script's top-level variable.
        if (index.bindingOf(node)) continue
        if (!sinks.textRead(node)) ids.add(node.name)
      }
      return ids
    })
    for (let i = 0; i < parsed.length; i++) {
      if (!parsed[i].classic) continue
      for (const name of parsed[i].index.program.bindings.keys()) {
        for (let j = 0; j < parsed.length; j++) {
          if (i !== j && unsafeFreeReads[j].has(name)) { shared.add(name); break }
        }
      }
    }
  }
  return { shadowed, shared, classicFiles, ...(opaque ? { opaque: true } : {}) }
}

/** Direct literals and reads of a named string must prove the same receiver. */
function scriptSinks(references: () => ScriptReferences, strict: boolean, shadowedGlobals?: ReadonlySet<string>) {
  function globalName(node: AnyNode, name: string) {
    return node.type === 'Identifier' && node.name === name
      && (!strict || !shadowedGlobals?.has(name) && !references().bindingOf(node as unknown as JsNode))
  }
  function documentCall(node: AnyNode) {
    return node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
      && ['querySelector', 'getElementById', 'createElement'].includes(memberName(node.callee))
      && globalName(node.callee.object, 'document')
  }
  function domReceiver(node: AnyNode) {
    if (!strict) return true
    if (globalName(node, 'document') || documentCall(node)) return true
    if (node.type === 'MemberExpression')
      return ['body', 'head', 'documentElement'].includes(memberName(node)) && globalName(node.object, 'document')
    if (node.type !== 'Identifier') return false
    const { bindingOf, parents, referencesOf } = references()
    const binding = bindingOf(node as unknown as JsNode)
    if (!binding?.initial || binding.duplicate || parents.get(binding.declaration)?.kind !== 'const'
      || (binding.declaration.id as JsNode).type !== 'Identifier' || !documentCall(binding.initial as unknown as AnyNode)) return false
    return !referencesOf(binding).some(ref => {
      const parent = parents.get(ref)
      return parent?.type === 'UpdateExpression' || parent?.left === ref
        && ['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(parent.type)
    })
  }
  function textAssignment(left: MemberExpression) {
    return textProperties.has(memberName(left)) && domReceiver(left.object)
  }
  function argumentSink(node: CallExpression, outer?: ScriptSink): ScriptSink {
    const { callee } = node
    const fallback = strict ? undefined : outer
    if (globalName(callee, 'alert')) return 'text'
    if (callee.type !== 'MemberExpression') return fallback
    const name = memberName(callee)
    if ((!strict || ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'].includes(name)) && globalName(callee.object, 'console')) return 'text'
    if (strict && name === 'createTextNode' && globalName(callee.object, 'document')) return 'text'
    if (name === 'setAttribute') {
      const attr = staticString(node.arguments[0])?.toLowerCase()
      if (attr && textAttributes.has(attr) && domReceiver(callee.object)) return 'text'
      if (attr && imageProperties.has(attr)) return 'image'
    }
    return fallback
  }
  function textRead(ref: JsNode) {
    const { parents } = references()
    let parent = parents.get(ref)
    // A nested assignment also passes its result to the enclosing expression.
    while (parent?.type === 'TemplateLiteral' || parent?.type === 'BinaryExpression' && parent.operator === '+'
      || parent?.type === 'AssignmentExpression' && parent.right === ref) {
      if (parent.type === 'AssignmentExpression') {
        const left = parent.left as AnyNode
        if (left.type !== 'MemberExpression' || !textAssignment(left)) return false
      }
      ref = parent
      parent = parents.get(ref)
    }
    if (parent?.type === 'CallExpression' && parent.callee !== ref)
      return argumentSink(parent as unknown as CallExpression) === 'text'
    return ref.type === 'AssignmentExpression' && parent?.type === 'ExpressionStatement'
  }
  return { argumentSink, textRead }
}

/** A text read cannot vouch for another use of the same binding, or for a shadowed name. */
function textInitializers({ program, allNodes, parents, bindingOf, referencesOf }: ScriptReferences,
  sinks: ReturnType<typeof scriptSinks>, classic: boolean, scope?: MaterialScriptScope) {
  const result = new Set<object>()
  for (const node of allNodes) {
    if (node.type !== 'VariableDeclarator') continue
    const declaration = parents.get(node)!
    if (declaration.kind !== 'const' && declaration.kind !== 'let' || parents.get(declaration)?.type === 'ExportNamedDeclaration') continue
    const binding = bindingOf(node.id as JsNode)
    if (!binding || binding.duplicate) continue
    const idName = (node.id as JsNode).type === 'Identifier' ? String((node.id as JsNode).name) : undefined
    if (classic && idName && program.bindings.get(idName) === binding
      && (scope?.opaque || scope?.shared.has(idName))) continue
    const references = referencesOf(binding)
    if (references.length && references.every(sinks.textRead) && binding.initial) result.add(binding.initial)
  }
  return result
}

/** CSS spans arrive in source order. Map their boundaries back without reserializing the literal. */
function authoredOffsets(raw: string, encoding: 'html' | 'module') {
  const escapes = encoding === 'html' ? /&(?:#x[\da-f]+|#\d+|[a-z][\da-z]*);?/gi
    : /\\(?:x[\da-fA-F]{2}|u(?:\{[\da-fA-F]+\}|[\da-fA-F]{4})|\r\n|[\s\S])|\r\n/g
  let next = escapes.exec(raw), delta = 0
  return (index: number) => {
    while (next && next.index < index + delta) {
      const escape = next[0]
      const length = encoding === 'html' ? decodeHtmlEntities(escape).length
        : /^\\[\r\n\u2028\u2029]/.test(escape) ? 0
        : escape.startsWith('\\u{') && parseInt(escape.slice(3), 16) > 0xffff ? 2 : 1
      delta += escape.length - length
      next = escapes.exec(raw)
    }
    return index + delta
  }
}

export function mediaUrlSpans(source: string) {
  return imageResultSpans(source, 'html', undefined, undefined, false, undefined, false, true)
}

/** Use the same URL positions to inline resources and to diagnose unresolved references. */
export function imageResultSpans(source: string, kind: 'html' | 'css' | 'module',
  range?: { from: number; to: number }, invalid?: (value: string) => void, strict = false,
  scriptScope?: MaterialScriptScope, classicFile = false, allMedia = false) {
  // A CSS escape or cooked JS literal can contain an otherwise invisible scheme.
  if (!allMedia && !mayHaveResult(source, kind)) return []
  if (strict && kind === 'html') scriptScope ??= materialScriptGlobals(source)
  const spans: { start: number; end: number; value: string; resource: string; css?: boolean; script?: boolean }[] = []
  let malformed: string | undefined
  const add = (value: string, start: number, end: number, css = false) => {
    if (range && (start < range.from || end > range.to)) return
    const resource = allMedia ? value.trim() : imageResultReference(value)
    if (resource) spans.push({ start, end, value: value.trim(), resource, css })
    else if (invalid && /^(?:cw-result|workspace-image):/i.test(value.trim())) malformed ??= value
  }
  const style = (text: string, offset: number, raw = text, encoding: 'html' | 'module' = 'html') => {
    const authored = raw === text ? (index: number) => index : authoredOffsets(raw, encoding)
    for (const item of cssUrlReferences(text, true)) {
      add(item.reference, offset + authored(item.start), offset + authored(item.end), true)
    }
  }
  const script = (text: string, offset: number, classic = false) => {
    if (!allMedia && !mayHaveResult(text, 'module')) return
    let root: AnyNode
    try { root = parse(text, { ecmaVersion: 'latest', sourceType: classic ? 'script' : 'module' }) }
    catch { return } // Leave syntax diagnostics to the ordinary source importer.
    let index: ScriptReferences | undefined
    const references = () => index ??= indexJavaScriptReferences(root as unknown as JsNode)
    const sinks = scriptSinks(references, strict, scriptScope?.shadowed)
    const initializers = new Set<object>()
    const candidates: { node: AnyNode; value: string }[] = []
    function visit(node: AnyNode, sink?: ScriptSink): void {
      if (node.type === 'Identifier') return
      if (node.type === 'VariableDeclarator' && node.init) initializers.add(node.init)
      if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
        visit(node.left, sink)
        const name = memberName(node.left)
        // Chained assignments share the value. An image consumer on either side takes priority.
        if (imageProperties.has(name)) sink = 'image'
        else if (sink !== 'image' && textProperties.has(name)) {
          const textOnly = !strict || sinks.textRead(node.right as unknown as JsNode)
          sink = textOnly ? 'text' : 'image'
        }
        return visit(node.right, sink)
      }
      if (node.type === 'MemberExpression') {
        visit(node.object, sink)
        if (node.computed) visit(node.property, 'text')
        return
      }
      if (node.type === 'Property') {
        if (node.computed) visit(node.key, 'text')
        const key = node.key.type === 'Identifier' && !node.computed ? node.key.name : staticString(node.key)
        if (key && imageProperties.has(key)) sink = 'image'
        else if (key && textProperties.has(key)) sink = 'text'
        return visit(node.value, sink)
      }
      if (node.type === 'CallExpression') {
        visit(node.callee, sink)
        const args = sinks.argumentSink(node, sink)
        for (const argument of node.arguments) visit(argument, args)
        return
      }
      const value = staticString(node)
      if (value != null) {
        if (sink !== 'text' && (allMedia ? sink === 'image' || value.includes('url(') || value.startsWith('material:') : mayHaveResult(value, 'css'))) candidates.push({ node, value })
        return
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) {
          for (const item of child) if (item?.type) visit(item, sink)
        } else if (child?.type) visit(child, sink)
      }
    }
    visit(root)
    if (!candidates.length) return
    const labels = strict && candidates.some(({ node }) => initializers.has(node))
      ? textInitializers(references(), sinks, classic, scriptScope) : undefined
    const first = spans.length
    for (const { node, value } of candidates) {
      if (labels?.has(node)) continue
      const start = node.start + 1, end = node.end - 1
      if (/^\s*(?:cw-result:|workspace-image:)/i.test(value)) add(value, offset + start, offset + end)
      else if (value.includes('(')) {
        style(value, offset + start, text.slice(start, end), 'module')
      } else add(value, offset + start, offset + end)
    }
    for (let i = first; i < spans.length; i++) spans[i]!.script = true
  }
  if (kind === 'module') script(source, 0, classicFile)
  else if (kind === 'css') style(source, 0)
  else {
    const tokens = scanHtmlSource(source).tokens
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.kind === 'raw-text') {
        const { start, end } = token.span
        if (token.rawKind === 'style') style(source.slice(start, end), start)
        if (token.rawKind === 'script') {
          const opener = tokens[i - 1]
          const type = opener?.kind === 'start-tag' ? opener.attributes?.find(a => a.name === 'type')?.decodedValue : undefined
          script(source.slice(start, end), start, javascriptKind(type ?? null) === 'script')
        }
      }
    if (token.kind !== 'start-tag') continue
    const imageInput = token.name === 'input'
      && token.attributes?.find(attr => attr.name === 'type')?.decodedValue?.toLowerCase() === 'image'
    for (const attr of token.attributes ?? []) {
      if (!attr.valueSpan) continue
      const { start, end } = attr.valueSpan
      if (attr.name === 'style') style(attr.decodedValue ?? source.slice(start, end), start, source.slice(start, end))
      else if (attr.name === 'srcset' && (token.name === 'img' || token.name === 'source')) {
        mapSrcsetUrls(source.slice(start, end), (url, from, to) => { add(decodeHtmlEntities(url), start + from, start + to); return undefined })
      } else if ((token.name === 'img' || imageInput || allMedia && ['audio', 'video', 'source'].includes(token.name!)) && attr.name === 'src' || token.name === 'video' && attr.name === 'poster'
        || token.name === 'image' && ['href', 'xlink:href'].includes(attr.name)) add(attr.decodedValue ?? source.slice(start, end), start, end)
      }
    }
  }
  if (malformed) invalid?.(malformed)
  return spans
}

/** Inspect only image consumers. Prose and comments may describe an old slot. */
export function hasMaterialPlaceholder(content: string, kind: 'html' | 'css' | 'module' = 'html', scriptScope?: MaterialScriptScope) {
  let malformed = false
  const spans = imageResultSpans(content, kind, undefined, () => { malformed = true }, true, scriptScope)
  return malformed || spans.some(span => /^(?:cw-result|workspace-image):/i.test(span.value))
}

export function hasMaterialFilePlaceholder(name: string, bytes: Uint8Array, scriptScope?: MaterialScriptScope) {
  if (/\.html?$/i.test(name)) return hasMaterialPlaceholder(decodeHtmlSource(bytes).text, 'html', scriptScope)
  if (!/\.(?:css|[cm]?js|[jt]sx?)$/i.test(name)) return false
  const kind = /\.css$/i.test(name) ? 'css' : 'module'
  let malformed = false
  const spans = imageResultSpans(new TextDecoder().decode(bytes), kind, undefined, () => { malformed = true },
    true, scriptScope, kind === 'module' && !!scriptScope?.classicFiles.has(name))
  return malformed || spans.some(span => /^(?:cw-result|workspace-image):/i.test(span.value))
}

/** Keep the original source outside image URL spans. In particular, do not
 * serialize a fragment as a new page or touch labels and script comments. */
export function imageResultRewriter(resolve: (resource: string, usedInScript: boolean) => Promise<string | undefined>, invalid?: (value: string) => void) {
  const urls = new Map<string, Promise<string | undefined>>()
  return async (source: string, kind: 'html' | 'css' | 'module', range?: { from: number; to: number }) => {
    const spans = imageResultSpans(source, kind, range, invalid)
    const scripted = new Set(spans.filter(span => span.script).map(span => span.resource))
    const parts: string[] = []
    let cursor = 0
    for (const { start, end, resource, css } of spans) {
      let pending = urls.get(resource)
      if (!pending) { pending = resolve(resource, scripted.has(resource)); urls.set(resource, pending) }
      const url = await pending
      if (!url) continue
      parts.push(source.slice(cursor, start), css ? `url(${url})` : url)
      cursor = end
    }
    return parts.length ? parts.join('') + source.slice(cursor) : source
  }
}
