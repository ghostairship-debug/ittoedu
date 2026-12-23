// @vitest-environment node
import { expect, it } from 'vitest'
import { parseSourceSyntax, type SourceSyntaxNode } from '../../src/shared/html/modules/sourceSyntax'
import { jsxCallText } from '../../src/shared/html/modules/jsxData'
import { replaceJsxText, updateJsxCall } from '../../src/renderer/documentFiles/html/HtmlJsxTextEditor'

const source = `function Note({open}:{open:()=>void}) {
  return <span><button onClick={open}>详情</button></span>
}
const first = <Note open={a}/>
const second = <Note open={b}/>`

function target(source: string, position: number, value: string) {
  const tree = parseSourceSyntax(source)!
  const elements: SourceSyntaxNode[] = []
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    if ('type' in n && n.type === 'JSXElement') elements.push(n as SourceSyntaxNode)
    Object.values(n).forEach(visit)
  }
  visit(tree)
  const at = source.indexOf('<button')
  const host = elements.find(e => e.start === at)!
  const caller = elements.filter(e => source.startsWith('<Note', e.start))[position]!
  const text = jsxCallText({ name: 'view.tsx', source, tree }, host, caller, value)
  return text && { name: 'view.tsx', path: 'view.tsx', source, line: 1, ...text }
}

it('changes a single call, then the shared default, edits the exception again and restores inheritance', () => {
  const found = target(source, 1, '详情')!
  const local = updateJsxCall(found, '详情 {二}').source
  expect(local).toContain('label?: string')
  expect(local).toContain('const first = <Note open={a}/>')
  expect(local).toContain('const second = <Note label={"详情 {二}"} open={b}/>')
  const next = replaceJsxText(target(local, 0, '详情')!, '查看')
  expect(next).toContain('label = "查看"')
  expect(next).toContain('label={"详情 {二}"}')
  const again = replaceJsxText(target(next, 1, '详情 {二}')!, '新的详情')
  expect(again).toContain('label={"新的详情"}')
  expect(updateJsxCall(target(again, 1, '新的详情')!).source).toBe(next.replace(' label={"详情 {二}"}', ''))
})

it('reuses an authored optional prop with an alias and does not shadow another field', () => {
  const input = source.replace('{open}:{open', '{title: copy = "详情", open}:{title?: string; open').replace('>详情<', '>{copy}<')
  expect(updateJsxCall(target(input, 0, '详情')!, '新标题').source).toBe(input.replace('<Note ', '<Note title={"新标题"} '))
  const noProps = source.replace('{open}:{open:()=>void}', '').replace(' onClick={open}', '').replace(' open={a}', '').replace(' open={b}', '')
  const output = updateJsxCall(target(noProps, 0, '详情')!, '看这条').source
  expect(replaceJsxText(target(output, 1, '详情')!, '查阅')).toContain('label = "查阅"')
})

it('edits just one literal JSX child at its actual invocation and leaves the shared component alone', () => {
  for (const [params, child] of [['{children: text}', 'text'], ['props', 'props.children']]) {
    const page = 'function Note(' + params + '){return <button>{' + child + '}</button>}' +
      ' const a=<Note>详情</Note>, b=<Note>详情</Note>'
    const here = target(page, 1, '详情')!
    expect(here.directCall).toBe(true)
    expect(replaceJsxText(here, '更改')).toBe(page.replace('b=<Note>详情', 'b=<Note>更改'))
    expect(target(page.replace('b=<Note>详情', 'b=<Note>{runtime}'), 1, '详情')).toBeUndefined()
  }
})

it('keeps computed props, dynamic rows and opaque types in their existing editing paths', () => {
  for (const page of [
    source.replace('<Note open={b}', '<Note {...options} open={b}'),
    source.replace('const second = <Note open={b}/>', 'const second = rows.map(row => <Note open={row.show}/>)'),
    source.replace('{open:()=>void}', 'Props'),
    source.replace('>详情<', '>{ready ? "详情" : "售罄"}<'),
  ]) expect(target(page, 1, '详情')).toBeUndefined()
})

it('leaves identity, JSX children, dependent form values and required props alone', () => {
  for (const page of [
    'function Note({key="详情"}){return <button>{key}</button>} const a=<Note/>',
    'function Note({ref="详情"}){return <button>{ref}</button>} const a=<Note/>',
    'function Note({children="详情"}){return <button>{children}</button>} const a=<Note>详情</Note>',
    'function Note({label="详情", id=label}){return <button value={id}>{label}</button>} const a=<Note/>',
    'function Note({label="原文"}:{label:string}){return <button>{label}</button>} const a=<Note label="详情"/>',
  ]) expect(target(page, 0, '详情')).toBeUndefined()
})
