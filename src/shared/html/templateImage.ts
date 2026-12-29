import type { AnyNode } from 'acorn'
import { indexHtmlElements, type HtmlElementIndexEntry } from './htmlSourceScanner'
import { controlIdentity } from './programEdgeComparison'
import { property, scripts, syntax } from './programRouteSyntax'

type ImageTarget = { selector: string; tag: string; src: string; domPath?: readonly { name: string; index: number }[] }

/** A single replaceChildren mount preserves the fragment's complete element path.
 * Append/loop mounts and shared templates require an instance edit instead. */
export function templateImage(source: string, target: ImageTarget): { start: number } | undefined {
  const path = target.domPath
  if (!['img','video'].includes(target.tag) || !path?.length || !source.includes('cloneNode') || !/<template[\s>]/i.test(source)) return
  const { inputs, tokens } = scripts(source, 'html', undefined, 'interactive')
  const ast = syntax(inputs)
  const { elements } = indexHtmlElements(source, tokens)
  const lookup = (ref: AnyNode) => {
    let node = ref
    if (ref.type === 'Identifier') {
      const id = ast.bindingAt(ref, ref.name), declaration = id && ast.parent(id)
      if (declaration?.type !== 'VariableDeclarator' || !declaration.init ||
        ast.nodes.some(n => n.type === 'AssignmentExpression' && n.left.type === 'Identifier' &&
          ast.bindingAt(n.left, n.left.name) === id)) return
      node = declaration.init
    }
    const key = controlIdentity(node, ast)
    if (!key) return
    const id = key.match(/^(?:getElementById:|querySelector:#)(.+)$/)?.[1]
    const hits = elements.filter(el => id ? el.id === id : key === 'querySelector:' + el.name)
    return hits.length === 1 ? hits[0] : undefined
  }
  const mounts = new Map<HtmlElementIndexEntry, HtmlElementIndexEntry | undefined>()
  for (const clone of ast.nodes) {
    if (clone.type !== 'CallExpression' || clone.callee.type !== 'MemberExpression' ||
      property(clone.callee.property, clone.callee.computed) !== 'cloneNode') continue
    const content = clone.callee.object
    if (content.type !== 'MemberExpression' || property(content.property, content.computed) !== 'content') continue
    const template = lookup(content.object)
    if (!template) return
    const call = ast.parent(clone)
    const method = call?.type === 'CallExpression' && call.arguments.length === 1 ? call.callee : undefined
    const single = !mounts.has(template) && clone.arguments[0]?.type === 'Literal' && clone.arguments[0].value === true &&
      method?.type === 'MemberExpression' && property(method.property, method.computed) === 'replaceChildren'
    mounts.set(template, single ? lookup(method.object) : undefined)
  }
  let start: number | undefined
  const parent = (el: HtmlElementIndexEntry) => el.parent === null ? undefined : elements[el.parent]
  for (const image of elements) {
    if (image.name !== target.tag) continue
    let cursor = path.length
    let el: HtmlElementIndexEntry | undefined = image
    const matches = (item: HtmlElementIndexEntry) => {
      const step = path[--cursor]
      return step?.name === item.name && step.index === item.siblingIndex
    }
    while (el && el.name !== 'template' && matches(el)) el = parent(el)
    if (!el || el.name !== 'template') continue
    const host = mounts.get(el)
    if (!host) continue
    el = host
    while (el && el.name !== 'body' && matches(el)) el = parent(el)
    if (el && el.name !== 'body' || cursor > 0 && path[cursor - 1].name !== 'body') continue
    const src = tokens.find(t => t.span.start === image.startTag.start)?.attributes?.find(a => a.name === 'src')
    if ((!src?.valueSpan && target.tag === 'img') || (src?.decodedValue ?? '') !== target.src) continue
    if (start !== undefined) return
    start = image.startTag.start
  }
  return start === undefined ? undefined : { start }
}
