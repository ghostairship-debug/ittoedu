import { verifiedAuthorRoute, type AuthorScenePart } from '../../components/web/authoringLocation'
import type { ProgramLocation, ProgramLocationText } from './programDiscovery'
import { routeTextBindings } from '../../shared/html/programTextBindings'

export function routeTextPreviews(html: string): ProgramLocation[] {
  const bindings = routeTextBindings(html)
  if (!bindings) return []
  const { ast, pages, writes } = bindings
  const result: ProgramLocation[] = []
  for (const page of pages) {
    const preview: AuthorScenePart[] = [], texts: ProgramLocationText[] = []
    let titlePath: number[] | undefined
    for (const [part, { key, elementPath }] of writes) {
      const field = page.fields.find(f => f.key === key)
      if (!field || typeof field.value !== 'string') continue
      const path = [...part.path, 0], offset = ast.script(field.node).offset
      if (field.node === page.titleNode) titlePath = path
      texts.push({ path, elementPath, textIndex: 0, text: field.value, sharedWith: [],
        source: { from: offset + field.node.start, to: offset + field.node.end } })
      preview.push({ ...part, children: field.value.replaceAll('&', '&amp;').replaceAll('<', '&lt;') })
    }
    if (!titlePath) return []
    const location: ProgramLocation = { id: 'route:' + page.id, title: page.title, titlePath, texts,
      stable: !!page.identityNode, detail: '仅预览页面文字，不执行跳转', steps: [], reset: { path: [], label: '' },
      expected: { path: titlePath, text: page.title } }
    result.push(verifiedAuthorRoute(html, location, preview))
  }
  for (const scene of result) for (const field of scene.texts) {
    field.sharedWith = result.filter(other => other !== scene && other.texts.some(candidate =>
      candidate.text === field.text && candidate.path.join('.') === field.path.join('.'))).map(other => other.id)
  }
  return result
}
