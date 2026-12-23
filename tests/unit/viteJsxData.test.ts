// @vitest-environment node
import { expect, it } from 'vitest'
import { parseSourceSyntax, type SourceSyntaxNode } from '../../src/shared/html/modules/sourceSyntax'
import { directTextWrite, localTextWrite, locateJsxData, type JsxModule } from '../../src/shared/html/modules/jsxData'

function locate(source: string, jsx: string, value: string, key?: string, context?: Parameters<typeof locateJsxData>[4]) {
  const tree = parseSourceSyntax(source)!
  const at = source.lastIndexOf('{' + jsx + '}') + 1
  function find(input: unknown): SourceSyntaxNode | undefined {
    if (!input || typeof input !== 'object') return
    const node = input as SourceSyntaxNode
    if (node.start === at && node.end === at + jsx.length) return node
    for (const child of Object.values(node)) {
      const target = find(child)
      if (target) return target
    }
  }
  const target = find(tree)!
  expect(target).toBeDefined()
  return locateJsxData(tree, target, value, key, context)
}

it('keeps a shared Vite field out of a single-node edit and rejects stale or mutated text', () => {
  const hit = (next: string) => {
    const tree = parseSourceSyntax("const info = { title: '开场', place: '礼堂' }; heading.textContent = info.title; " + next)!
    const write = directTextWrite((tree.body as SourceSyntaxNode[])[1]!.expression as SourceSyntaxNode)!
    return { single: localTextWrite(tree, write.value), mapped: locateJsxData(tree, write.value, '开场'),
      stale: locateJsxData(tree, write.value, '已修改') }
  }
  expect(hit('place.textContent = info.place')).toMatchObject({ single: true, stale: null })
  expect(hit('other.innerText = info.title')).toMatchObject({ single: false, mapped: expect.any(Object) })
  expect(hit("info.title = '结束'").mapped).toBeNull()
})

it('targets a unique visible conditional label without guessing the runtime state', () => {
  const find = (expr: string) => locate('const a = <button>{' + expr + '}</button>', expr, '进校指引')
  const expr = 'open ? "收起" : bus ? "接驳车" : "进校指引"'
  const hit = find(expr)!
  expect(('const a = <button>{' + expr + '}</button>').slice(hit.from, hit.to)).toBe('"进校指引"')
  expect(find('open ? "进校指引" : "进校指引"')).toBeNull()
  expect(find('open ? label : "进校指引"')).toBeNull()
})

it('follows the referenced declaration, not another matching literal', () => {
  const source = "const title = '夏夜', intro = { title: '夏夜' } as const; export function Vote(){ return <h1>{intro.title}</h1> }"
  const hit = locate(source, 'intro.title', '夏夜')!
  expect(source.slice(0, hit.from) + '"秋日"' + source.slice(hit.to)).toBe(source.replace("title: '夏夜'", 'title: "秋日"'))
  expect(hit.description).toContain('intro.title')
  const direct = source.replace('{intro.title}', '{title}')
  expect(locate(direct, 'title', '夏夜')?.from).toBe(source.indexOf("'夏夜'"))
  expect(locate(source, 'intro.title', '已变更')).toBeNull()
  expect(locate(source.replace('Vote()', 'Vote(intro)'), 'intro.title', '夏夜')).toBeNull()
  expect(locate(source.replace('return', "intro.title = '夏夜'; return"), 'intro.title', '夏夜')).toBeNull()
})

function sourceModule(name: string, source: string): JsxModule {
  return { name, source, tree: parseSourceSyntax(source)! }
}

it('resolves imported aliases and default data without using shadowed or mutated bindings', () => {
  const no = "const other='相同';"
  const caption = "import { text as title } from './data'; function View(){ return <p>{title}</p> }"
  const data = sourceModule('data.js', no + " const label='相同'; export {label as text}")
  const ctx = { imported: (path: string) => path === './data' ? data : undefined }
  expect(locate(caption, 'title', '相同', undefined, ctx)).toMatchObject({ module: data, from: data.source.lastIndexOf("'相同'") })
  expect(locate(caption.replace('View()', 'View(title)'), 'title', '相同', undefined, ctx)).toBeNull()
  expect(locate(caption.replace('./data', './other'), 'title', '相同', undefined, ctx)).toBeNull()
  const byDefault = "import meta from './data'; const view = <p>{meta.title}</p>"
  const exported = "const config = { title: '初稿' }; export default config"
  const read = (source: string) => locate(byDefault, 'meta.title', '初稿', undefined, {
    imported: () => sourceModule('data.ts', source),
  })
  expect(read(exported)?.from).toBe(exported.indexOf("'初稿'"))
  expect(read(exported + "; config.title = '初稿'")).toBeNull()
})

it('traces the actual JSX invocation through component props and a keyed, reordered imported list', () => {
  const list = sourceModule('data.ts', "export const rows = [{id:'a', label:'相同'}, {id:'b', label:'相同'}] as const")
  const imported = (path: string) => path === './data' ? list : undefined
  const view = "export function Story({row: item}) {return <h2>{item.label}</h2>}"
  function context(attr: string) {
    const module = sourceModule('App.tsx', "import {rows as groups} from './data'; [...groups].reverse().map(x=><Story key={x.id} " + attr + "/>)")
    const tree = module.tree
    const statement = (tree.body as SourceSyntaxNode[])[1]!
    const callback = ((statement.expression as SourceSyntaxNode).arguments as SourceSyntaxNode[])[0]!
    return { imported, caller: () => ({ module, tree, element: callback.body as SourceSyntaxNode, imported }) }
  }
  const ctx = context('row={x}')
  expect(locate(view, 'item.label', '相同', 'b', ctx)).toMatchObject({ module: list, from: list.source.lastIndexOf("'相同'") })
  expect(locate(view, 'item.label', '相同', 'a', ctx)?.from).toBe(list.source.indexOf("'相同'"))
  const nested = 'export const Story = props => <h2>{props.row.label}</h2>'
  expect(locate(nested, 'props.row.label', '相同', 'b', ctx)?.from).toBe(list.source.lastIndexOf("'相同'"))
  expect(locate(view, 'item.label', '相同', undefined, ctx)).toBeNull()
  expect(locate(view, 'item.label', '相同', 'b', context('row={x} {...other}'))).toBeNull()
  expect(locate(view.replace('return', "item.label='相同';return"), 'item.label', '相同', 'b', ctx)).toBeNull()
  const label = 'export const Story = props => <h2>{props.title}</h2>'
  expect(locate(label, 'props.title', '相同', 'a', context('title={x.label}'))?.from).toBe(list.source.indexOf("'相同'"))
  expect(locate(label, 'props.title', '相同', 'b', context('title="相同"'))).toMatchObject({ jsxAttribute: true })
})

it('uses the actual JSX key for a repeated field, never a text match or row position', () => {
  const source = "const groups=[{id:'a', label:'去'}, {id:'b', label:'去'}]; const view = groups.map(item => <button key={item.id} onClick={() => choose(item.id)}><strong>{item.label}</strong></button>)"
  const hit = locate(source, 'item.label', '去', 'b')!
  expect(hit.from).toBe(source.lastIndexOf("'去'"))
  expect(hit.description).toContain('id 为 b')
  expect(locate(source, 'item.label', '去')).toBeNull()
  expect(locate(source.replace("id:'a'", "id:'b'"), 'item.label', '去', 'b')).toBeNull()
  expect(locate(source.replace('item.id', 'item.label'), 'item.label', '去', '去')).toBeNull()
  expect(locate(source.replace('key={item.id}', 'key={index}'), 'item.label', '去', 'b')).toBeNull()
  const reordered = source.replace('groups.map', '(reverse ? [...groups].reverse() : groups).map')
  expect(locate(reordered, 'item.label', '去', 'a')?.from).toBe(source.indexOf("'去'"))
  expect(locate(reordered.replace(': groups)', ': other)'), 'item.label', '去', 'a')).toBeNull()
})
