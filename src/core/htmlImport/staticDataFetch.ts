import { isMetaUrl } from '../../shared/html/modules/moduleMetadata'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from '../../shared/html/modules/sourceSyntax'
import { analyzeJavaScriptClosure, type JavaScriptClosureProof } from './javascriptClosureProof'

export const fetchDataFormats: Record<string, string> = {
  json: 'application/json', csv: 'text/csv', txt: 'text/plain', glb: 'model/gltf-binary', bin: 'application/octet-stream',
}

export function fetchDataMime(path: string): string | undefined {
  const filename = path.split(/[?#]/, 1)[0].split('/').pop() ?? ''
  const dot = filename.lastIndexOf('.')
  const ext = filename.slice(dot + 1).toLowerCase()
  return dot > 0 && Object.hasOwn(fetchDataFormats, ext) ? fetchDataFormats[ext] : undefined
}

export function staticString(value: Node): string | null {
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'TemplateLiteral' && (value.expressions as Node[]).length === 0)
    return ((value.quasis as Array<{ value: { cooked: string | null } }>)[0]?.value.cooked) ?? null
  return null
}

// Vite may stringify both URL arguments with an empty prefix or nest constructors.
const unstringify = (node: Node): Node => node.type === 'BinaryExpression' && node.operator === '+'
  && staticString(node.left as Node) === '' ? node.right as Node : node

export function moduleUrlLiteral(value: Node, proof: JavaScriptClosureProof): Node | undefined {
  const { mutableMetaUrl, declarations, ambiguous } = proof.names
  if (mutableMetaUrl || declarations.has('URL') || ambiguous.has('URL')) return
  let node = value
  for (;;) {
    if (node.type === 'MemberExpression' && proof.memberName(node) === 'href') node = node.object as Node
    if (node.type !== 'NewExpression' || (node.callee as Node)?.type !== 'Identifier' || (node.callee as Node).name !== 'URL') return
    const args = node.arguments as Node[]
    if (args.length !== 2 || !isMetaUrl(unstringify(args[1]))) return
    node = unstringify(args[0])
    if (staticString(node) !== null) return node
  }
}

type Options = { module?: boolean; workbookResponse?: boolean }

/** Only a direct, unshadowed, single-argument call. The document owns plain fetch
 * paths even in external modules. Only import.meta.url makes them module-relative. */
export function staticDataFetch(call: Node, proof: JavaScriptClosureProof, options: Options) {
  if (call.type !== 'CallExpression') return
  const args = call.arguments as Node[]
  if (args.length !== 1) return
  const callee = call.callee as Node
  const name = callee.type === 'Identifier' ? callee.name : proof.memberName(callee)
  if (name !== 'fetch' || proof.inInert(call) || proof.forwardsFetch(callee)) return
  const receiver = callee.type === 'MemberExpression' ? callee.object as Node : callee
  const binding = String(receiver.name)
  if (receiver.type !== 'Identifier' || receiver !== callee && !['window', 'self', 'globalThis'].includes(binding)
    || proof.names.declarations.has(binding) || proof.names.ambiguous.has(binding)) return
  const moduleAsset = options.module !== false && moduleUrlLiteral(args[0], proof)
  const target = moduleAsset || args[0]
  const reference = staticString(target)?.trim()
  if (!reference) return
  const embedded = /^data:([^;,]+);base64,/i.exec(reference)
  const supplied = (options.workbookResponse && !moduleAsset && (reference === './workbook.json' || reference === 'workbook.json'))
    || !!embedded && Object.values(fetchDataFormats).includes(embedded[1].toLowerCase())
  return { target, reference, moduleAsset: !!moduleAsset, supplied }
}

export function staticDataFetches(source: string | JavaScriptClosureProof, options: Options = {}) {
  const results: Array<{ reference: string; moduleAsset: boolean; start: number; end: number }> = []
  const root = typeof source === 'string' && source.includes('fetch') && parseSourceSyntax(source)
  const proof = typeof source === 'string' ? root && analyzeJavaScriptClosure(root) : source
  if (proof) for (const callee of proof.networkCalls) {
    const call = proof.parentOf(callee)
    if (!call || call.callee !== callee) continue
    const item = staticDataFetch(call, proof, options)
    if (item && !item.supplied) results.push({ reference: item.reference, moduleAsset: item.moduleAsset, start: item.target.start, end: item.target.end })
  }
  return results
}
