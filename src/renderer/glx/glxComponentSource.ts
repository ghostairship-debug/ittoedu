import { parseHtmlStartTag } from '../../shared/html/htmlSourceScanner'
import { locateJsxData, type JsxModule } from '../../shared/html/modules/jsxData'
import { moduleSourceNames } from '../../shared/html/modules/modulePath'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from '../../shared/html/modules/sourceSyntax'
import { templateText, vueTemplateIndex, walk } from '../../shared/html/modules/vueTemplateText'
import { scripts, syntax } from '../../shared/html/programRouteSyntax'
import { documentWrites } from '../../shared/html/v2/documentWrites'
import type { PageSource } from '../../shared/html/pageSources'
import type { EditorHit } from './glxSourceEditing'

type Range = { from: number; to: number; module?: JsxModule }
const jsonPrefix = 'export default '

// Use the actual runtime import graph. There is no project-wide search for
// equal strings. A location opens the original, it never grants an edit.
export function componentSourceAt(html: string, files: PageSource[], hit: EditorHit, inMarkup: boolean) {
  const leaf = hit.path.at(-1), value = hit.text
  if (!leaf || !value || hit.list) return
  const tag = leaf.name.toLowerCase()
  const textIndex = hit.live?.tag === tag && hit.live.text === value ? hit.live.index : undefined
  const body = hit.path.findIndex(step => step.name === 'body')
  const path = hit.path.slice(body + 1)
  const originals = new Map(files.map(file => [file.path, file.text]))
  const cache = new Map<string, JsxModule | undefined>()
  const ranges = new Map<string, { path: string; from: number; to: number }>()
  let writers = 0
  function read(name: string) {
    if (cache.has(name)) return cache.get(name)
    let source = originals.get(name)
    if (!source) return
    if (/\.json$/i.test(name)) {
      try { JSON.parse(source.replace(/^\uFEFF/, '')) } catch { return }
      source = jsonPrefix + source
    }
    const tree = parseSourceSyntax(source)
    const file = tree && { name, source, tree }
    cache.set(name, file)
    return file
  }
  for (const { path: name, text } of files) {
    const imported = (request: string) => {
      if (!/^(?:\.{1,2})?\/(?!\/)/.test(request)) return
      try {
        const base = 'https://page.invalid/content/'
        const url = request.startsWith('/') ? new URL('.' + request, base)
          : new URL(request, base + name.split('/').map(encodeURIComponent).join('/'))
        if (!url.href.startsWith(base)) return
        const names = moduleSourceNames(decodeURIComponent(url.pathname.slice('/content/'.length)))
        const target = names.find(path => originals.has(path))
        if (target) return read(target)
      } catch { return }
    }
    const add = (span?: Range | null) => {
      if (!span) return
      const path = span.module?.name ?? name
      const offset = /\.json$/i.test(path) ? jsonPrefix.length : 0
      const from = span.from - offset, to = span.to - offset
      ranges.set(JSON.stringify([path, from, to]), { path, from, to })
    }
    const matches = (id?: string, classes?: string) => (id ?? '') === (leaf.id ?? '') &&
      (!classes || classes.split(/\s+/).every(token => !token || leaf.className?.split(/\s+/).includes(token)))
    if (/\.vue$/i.test(name)) {
      const template = vueTemplateIndex(text)
      for (const e of template.elements) {
        if (e.name !== tag || !e.endTag || text[e.startTag.start + 1] !== tag[0]) continue
        const attrs = parseHtmlStartTag(text, e.startTag.start)?.attributes
        if (!attrs || attrs.some(a => /^(?:v-bind$|v-(?:text|html|for)$|(?:v-bind)?:id$)/.test(a.name)) ||
          !matches(e.id ?? '', attrs.find(a => a.name === 'class')?.decodedValue)) continue
        add(templateText(text, e.startTag.start, { tag, value, call: { child: 0, count: 1, textIndex } }, imported, template))
      }
      continue
    }
    const jsx = /\.[jt]sx$/i.test(name)
    if (!jsx && !(inMarkup && /\.[cm]?[jt]s$/i.test(name) && /\b(?:textContent|innerText)\b/.test(text))) continue
    const module = read(name)
    if (!module) continue
    const { tree } = module
    const resolve = (node: Node, domAssignment?: Node) => {
      if (node.type === 'Literal' || node.type === 'JSXText') {
        if (node.value === value) add({ from: node.start, to: node.end })
      } else add(locateJsxData(tree, node, value, undefined, { imported, domAssignment }))
    }
    if (jsx) {
      walk(tree, node => {
        if (node.type !== 'JSXElement') return
        const opening = node.openingElement as Node
        if ((opening.name as Node).name !== tag) return
        const attrs = opening.attributes as Node[]
        if (attrs.some(a => a.type === 'JSXSpreadAttribute' || (a.name as Node).name === 'key')) return
        const attr = (key: string) => (attrs.find(a => (a.name as Node).name === key)?.value as Node | undefined)?.value as string | undefined
        if (!matches(attr('id'), attr('className'))) return
        const children = (node.children as Node[]).filter(c => c.type !== 'JSXText' || String(c.value).trim())
        if (children.length === 1 && !textIndex) {
          const child = children[0]!
          resolve(child.type === 'JSXExpressionContainer' ? child.expression as Node : child)
        } else if (textIndex !== undefined && children.every(c => c.type === 'JSXText' ||
            c.type === 'JSXElement' && /^[a-z]/.test(String(((c.openingElement as Node).name as Node).name)))) {
          const child = children.filter(c => c.type === 'JSXText')[textIndex]
          if (child) resolve(child)
        }
      })
    } else if (body >= 0) {
      const { inputs } = scripts(text, 'module')
      if (!inputs.length) continue
      const writes = documentWrites(html, syntax(inputs), true)?.assignments ?? []
      for (const { target, possible, prop, node } of writes) {
        if (!target.leaf || target.part.tag !== tag || target.part.id !== (leaf.id ?? '') ||
          target.elementPath.length !== path.length || target.elementPath.some((index, i) => path[i].index !== index)) continue
        if (++writers > 1 || possible || node.type !== 'AssignmentExpression' || node.operator !== '=' ||
          !['textContent', 'innerText'].includes(prop)) return
        // The DOM resolver uses Acorn. Only join the two trees on the exact
        // assignment node, so a reused identifier resolves in its own scope.
        walk(tree, item => {
          if (item.type === node.type && item.start === node.start && item.end === node.end) {
            resolve(item.right as Node, item)
            return true
          }
        })
      }
    }
  }
  return ranges.size === 1 ? ranges.values().next().value : undefined
}
