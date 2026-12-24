// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { liveReactRecord } from '../../src/shared/html/liveTextReader'
import { readHtmlTextOverrides, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { expect, it } from 'vitest'
import { applyCollectionPageEdit as apply, inspectCollectionPages as inspect } from '../../src/shared/html/htmlCollectionPages'

const deck = `<script type="module">
const cards = [
  {slug:'forest', caption:'Forest', clips:[{id:'leaf', begin:0, end:3}]},
  {slug:'ocean', caption:'Ocean', clips:[{id:'fish', begin:4, end:6}]}
]
const art = {forest:'leaf.svg', ocean:'wave.svg'}
const View = ({entry: item}) => art[item.slug]
function Navigation({pages: data}) {
  return data.map((page,i)=>_jsxs("button",{children:[String(i + 1),page.caption],onClick:()=>go(page)},page.slug))
}
function choose(clips,time){return clips.find(clip=>clip.begin<=time && clip.end>time)}
const list = cards.flatMap(parent=>parent.clips.map(clip=>({...clip,owner:parent.slug})))
const current = cards.find(record=>record.slug===route) ?? cards[0]
const hit = choose(list,1)
const active = hit?.owner===current.slug ? hit.id : null
const nav = _jsx(Navigation,{pages:cards})
const image = _jsx(View,{entry:current})
const independent = unrelated => art[unrelated.slug]
;({active,nav,image})
</script>`

function display(html: string, route: string) {
  return runInNewContext(html.slice(html.indexOf('>') + 1,html.indexOf('</script>')), {
    route,
    _jsx: (render: (props: unknown)=>unknown,props: unknown) => render(props),
    _jsxs: (_: string, {children}: {children: string[]}, key: string) => ({key, title:children.join(' ')}),
  })
}

it('uses the committed child when otherwise identical tabs share a host return path',()=>{
  const root:Record<string, unknown> = {}
  root.stateNode = {current:root}
  const old = {return:root,memoizedProps:{entry:{id:'pine'}}}
  const current = {return:root,memoizedProps:{entry:{id:'pine-copy'}}}
  root.child = {sibling:current}
  const original = {type:'div',return:old}
  const copy = {type:'div',return:current}
  Object.assign(old,{alternate:current,child:original})
  Object.assign(current,{alternate:old,child:copy})
  Object.assign(original,{alternate:copy})
  const el = {__reactFiber$test:original} as unknown as Element
  expect(liveReactRecord(el)).toBe(JSON.stringify([['entry','pine-copy']]))
})

it('removes overrides of a deleted tab before its key can be used again',()=>{
  const entry=inspect(deck)!.pages[0]
  const guard = (id:string)=>({react:JSON.stringify([['entry',id]])})
  const source=writeHtmlTextOverrides(apply(deck,{kind:'duplicate',id:entry.id})!,[
    {selector:'.label',index:0,before:'one',after:'parent',guard:guard(entry.id)},
    {selector:'.label',index:0,before:'one',after:'discard',guard:guard(entry.copyId)},
  ])
  const removed=apply(source,{kind:'delete',id:entry.copyId})!
  const again=apply(removed,{kind:'duplicate',id:entry.id})!
  expect(readHtmlTextOverrides(again).map(r=>r.after)).toEqual(['parent','parent'])
})

it('copies the keyed tab, keeps artwork and resolves overlapping cue ranges on the selected page', () => {
  const pages = inspect(deck, ['1 Forest','2 Ocean'])!.pages
  const copy = apply(deck,{kind:'duplicate', id:pages[0].id, title:'Grove'})!
  const key = pages[0].copyId
  expect(display(copy,'forest').active).toBe('leaf')
  const shown = display(copy,key)
  expect(shown.image).toBe('leaf.svg')
  expect(shown.active).toBeTruthy()
  expect(shown.active).not.toBe('leaf')
  expect(shown.nav[1]).toEqual({key, title:'2 Grove'})
  expect(copy).toContain('unrelated => art[unrelated.slug]')
  const moved = apply(copy,{kind:'order', ids:[key,'ocean','forest']})!
  expect(display(moved,'forest').active).toBe('leaf')
  const removed = apply(moved,{kind:'delete',id:'forest'})!
  expect(display(removed,key).image).toBe('leaf.svg')
  const another = apply(removed,{kind:'duplicate',id:key})!
  const third = display(another,inspect(removed)!.pages[0].copyId)
  expect(third.active).toBeTruthy()
  expect(third.active).not.toBe(shown.active)
  expect(third.image).toBe(shown.image)
})

it('supports direct createElement tabs and declines stale outlines, index keys and fixed position reads', () => {
  const direct = `<script>
    const data = [{uid:3,display:"Apple"},{uid:7,display:"Pear"}]
    const buttons = data.map((fruit,n) => React.createElement("button",{key:fruit.uid,onClick:()=>pick(fruit)},fruit.display))
  </script>`
  expect(inspect(direct)?.pages.map(p=>p.id)).toEqual(['3','7'])
  expect(inspect(direct,['Pear','Apple'])).toBeUndefined()
  expect(inspect(direct.replace('key:fruit.uid','key:n'))).toBeUndefined()
  expect(inspect(direct.replace('</script>', 'pick(data[1])</script>'))).toBeUndefined()
  expect(inspect(direct.replace('</script>', 'data.unshift(other)</script>'))).toBeUndefined()
  expect(inspect(direct.replace('</script>', 'data[0].uid = 8</script>'))).toBeUndefined()
  const pinned = direct.replace('</script>', 'const next = data.find(x=>x.uid===7)</script>')
  expect(apply(pinned,{kind:'delete',id:'7'})).toBeUndefined()
  expect(inspect(apply(pinned,{kind:'delete',id:'3'})!)?.pages[0].id).toBe('7')
})
