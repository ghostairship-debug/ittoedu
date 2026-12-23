import { locateJsxData, type JsxModule } from './jsxData'
import { moduleSourceNames } from './modulePath'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from './sourceSyntax'

export type JsxSite = { token: string; depth: number; key?: string }
type Step = { name: string; index: number; id: string }
type Hit = { text?: string; path: Step[]; jsxSite?: JsxSite; list?: { host: string; tag: string; attribute: string; key: string } }
type Row = {
  element: Node; at: number; token: string; attr?: string; owner: string; keyField: string
  tag: string; host?: string
}

function member(node?: Node) {
  if (node?.type === 'MemberExpression' && !node.computed && !node.optional &&
      (node.object as Node).type === 'Identifier' && (node.property as Node).type === 'Identifier')
    return { owner: String((node.object as Node).name), field: String((node.property as Node).name) }
}

// Use a rendered host attribute that reads the same field as the JSX key.
// React's private key alone does not prove which instance the user picked.
function rows({ name, tree }: JsxModule) {
  const found: Row[] = []
  function visit(n: Node, parent?: Node) {
    if (n.type === 'JSXElement') {
      const opening = n.openingElement as Node, tag = opening.name as Node
      const attrs = opening.attributes as Node[]
      const key = attrs.filter(a => (a.name as Node)?.name === 'key')
      const data = key.length === 1 && member((key[0].value as Node)?.expression as Node)
      if (data && tag.type === 'JSXIdentifier' && /^[a-z]/.test(String(tag.name)) &&
          !attrs.some(a => a.type === 'JSXSpreadAttribute' || (a.name as Node)?.name === 'data-guoling-jsx-site')) {
        const visible = attrs.find(a => {
          const field = member((a.value as Node)?.expression as Node)
          return /^(?:id|data-[a-z0-9_-]+)$/.test(String((a.name as Node).name)) &&
            field?.owner === data.owner && field.field === data.field
        })
        const attr = visible && String((visible.name as Node).name)
        const host = ((parent?.openingElement as Node)?.attributes as Node[] | undefined)?.find(a => (a.name as Node)?.name === 'id')
        found.push({ element: n, at: tag.end, tag: String(tag.name), host: (host?.value as Node)?.value as string | undefined,
          owner: data.owner, keyField: data.field, attr, token: encodeURIComponent(name) + ':' + n.start + ':' + (attr ?? '') })
      }
    }
    for (const child of Object.values(n)) for (const part of Array.isArray(child) ? child : [child])
      if (part && typeof part === 'object' && 'type' in part) visit(part as Node, n.type === 'JSXElement' ? n : parent)
  }
  visit(tree)
  return found
}

/** Editor build only. The site is a lookup token, never a writable path or
 * range. Do not repeat a key expression or inject props into components. */
export function markJsxRows(name: string, source: string) {
  if (!/\.[jt]sx$/i.test(name) || !source.includes('key')) return source
  const tree = parseSourceSyntax(source)
  if (!tree) return source
  // Keep a site without an exposed key as a veto. Otherwise an equal SSR
  // placeholder at this DOM path would be mistaken for editable static text.
  for (const row of rows({ name, source, tree }).reverse())
    source = source.slice(0, row.at) + ' data-guoling-jsx-site="' + row.token + '"' + source.slice(row.at)
  return source
}

function rowExpression(row: Row, path: Step[]) {
  let node = row.element
  for (const step of path) {
    const children = node.children as Node[]
    // Another expression or component may emit any number of sibling nodes.
    if (children.some(child => child.type !== 'JSXText' && (child.type !== 'JSXElement' ||
        !/^[a-z]/.test(String(((child.openingElement as Node).name as Node).name))))) return
    node = children.filter(child => child.type === 'JSXElement')[step.index]
    if (!node || ((node.openingElement as Node).name as Node).name !== step.name) return
  }
  const body = (node.children as Node[]).filter(n => n.type !== 'JSXText' || String(n.value).trim())
  if (body.length === 1 && body[0].type === 'JSXExpressionContainer') return body[0].expression as Node
}

export function jsxRowField(scripts: {path: string; text: string}[], hit: Hit) {
  const { jsxSite: site, list, text } = hit
  if (!text || (!site && !list)) return
  const modules = new Map<string, JsxModule>()
  function load(name: string) {
    const source = scripts.find(script => script.path === name)?.text
    if (source !== undefined && !modules.has(name)) {
      const tree = parseSourceSyntax(source)
      if (tree) modules.set(name, { tree, name, source })
    }
    return modules.get(name)
  }
  const matches = []
  for (const { path } of scripts) {
    if (!/\.[jt]sx$/i.test(path)) continue
    const file = load(path)
    if (!file) continue
    const imported = (request: string) => {
      if (!/^\.{1,2}\//.test(request)) return
      const url = new URL(request, 'https://page.invalid/content/' + path.split('/').map(encodeURIComponent).join('/'))
      if (!url.pathname.startsWith('/content/')) return
      const names = moduleSourceNames(decodeURIComponent(url.pathname.slice('/content/'.length)))
      const imported = names.find(name => scripts.some(script => script.path === name))
      return imported ? load(imported) : undefined
    }
    for (const row of rows(file)) {
      const key = site ? site.key : list?.key
      if (!row.attr || !key) continue
      const depth = site?.depth ?? (hit.path.findLastIndex(step => step.name === row.tag) + 1)
      if (!depth || hit.path[depth - 1]?.name !== row.tag) continue
      const visible = row.attr === 'id' ? hit.path[depth - 1].id === key : row.attr === 'data-' + list?.attribute
      if (site ? site.token !== row.token : row.host !== list?.host || row.tag !== list?.tag || !visible) continue
      const expression = rowExpression(row, hit.path.slice(depth))
      const value = member(expression)
      if (!expression || !value || value.owner !== row.owner || value.field === row.keyField) continue
      const item = locateJsxData(file.tree, expression, text, key, { imported })
      if (item) matches.push({ path: item.module?.name ?? path, from: item.from, to: item.to,
        record: row.keyField + ':' + JSON.stringify(key), key: value.field })
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}
