// @vitest-environment node
import { expect, it } from 'vitest'
import { sharedPageSource as read } from '../../src/core/v2/sharedPageSource'

const slides = '<section class="slide" id="one"><h2>North</h2></section><section class="slide" id="two"><h2>South</h2></section>'
const reveal = '<div class="reveal"><div class="slides"><section id="one">North</section><section id="two">South</section></div></div>'
const program = `<script>
const pages = [{id:'one',title:'North'},{id:'two',title:'South'}]
let current = 0
function go(n) {current=n}
function get(){return pages[current]}
function next(){go(current+1)}
</script>`
const driven = slides.replaceAll('class="slide"', 'class="view"') + `<script>
const items=Array.from(document.querySelectorAll('section.view'))
let at=0
function turn(n){at=n;items.forEach((el,i)=>{el.hidden=i!==n})}
function step(){turn(at+1)}
</script>`
const tabs = `<script>
const list = [{id:'one',name:'North'},{id:'two',name:'South'}]
const choices = list.map(o=>React.createElement("button",{role:"tab",key:o.id,onClick:()=>setTab(o)},o.name))
</script>`
const menu = `<script>
const items = [{pos:0,caption:'North'},{pos:1,caption:'South'}]
function onPress(e){
  if(e.target.dataset.to==='region')show({page:'room'})
  if(e.target.dataset.to==='info')show({page:'credits'})
}
const html = items.map(a=>\`<button data-key="\${a.pos}" data-to="region">\${a.caption}</button>\`)
</script>`

it.each([
  ['slide',slides], ['reveal',reveal], ['program',program], ['program',driven], ['tab',tabs], ['menu',menu],
])('uses a single %s source for 2 → 1 → 2 and a reorder without mounted labels', (kind, source) => {
  const model = read(source)!
  expect(model?.kind).toBe(kind)
  expect(read(source)).toBe(model)
  expect(model.pages.map(p=>p.title)).toEqual(['North','South'])
  const keys = kind === 'menu' ? ['0','1'] : ['one','two']
  expect(model.pages.map(p=>p.key)).toEqual(keys)
  if (kind === 'menu' || kind === 'tab') {
    const {from,to} = model.pages[0].sourceRange!
    expect(source.slice(from,to)).toContain("'North'")
  }
  const one = read(model.update({kind:'delete',id:model.pages[1].id})!)!
  expect(one.pages.map(p=>p.title)).toEqual(['North'])
  expect(one.update({kind:'delete',id:one.pages[0].id})).toBeUndefined()
  const copy = one.update({kind:'duplicate',id:one.pages[0].id})!
  expect(one.update({kind:'duplicate',id:one.pages[0].id})).toBe(copy)
  const pair = read(copy)!
  expect(pair.pages).toHaveLength(2)
  expect(new Set(pair.pages.map(p=>p.key)).size).toBe(2)
  const reordered = read(pair.update({kind:'order',ids:pair.pages.map(p=>p.id).reverse()})!)!
  expect(reordered.pages.map(p=>p.key)).toEqual(pair.pages.map(p=>p.key).reverse())
})

it('does not turn action buttons into tabs or let them hide an actual tablist',()=>{
  const buttons = tabs.replace('role:"tab",','')
  expect(read(buttons)).toBeUndefined()
  const products = buttons.replaceAll('list','products').replace('choices','actions').replace('setTab','buy')
  const group = buttons.replace('= list.map','= React.createElement("div",{role:"tablist"},list.map')
    .replace('o.name))','o.name)))')
  const model = read(group + products)!
  expect(model.kind).toBe('tab')
  const copy = model.update({kind:'duplicate',id:'one'})!
  expect(copy).toContain(products)
  expect(read(copy)?.pages.map(p=>p.key)).toEqual(['one','one-copy','two'])
  expect(read(tabs.replace('role:"tab"','className:current===o.id?"lesson-tab active":"lesson-tab"'))?.kind).toBe('tab')
})

it('uses offsets as edit handles only, without relying on titles or unrelated headings',()=>{
  const source = slides.replace('id="one"','').replace('id="two"','')
  expect(read(source)?.pages.map(p=>p.key)).toEqual([undefined,undefined])
  expect(read('<h1>North</h1><section>text</section><section>more</section>')).toBeUndefined()
  expect(read('<section hidden>A</section><section>B</section>')).toBeUndefined()
  const shifted = read('<p>Intro</p>'+slides)!
  expect(shifted.pages[0].id).not.toBe(read(slides)!.pages[0].id)
  expect(shifted.pages[0].key).toBe('one')
})

it('requires a valid redirection before deleting an incoming menu target',()=>{
  const source = menu.replace('</script>',`const shortcut='<button data-to="region" data-key="1">Go</button>'</script>`)
  const model = read(source)!
  expect(model.fixed).toHaveLength(1)
  const remove = {kind:'delete', id:'1'} as const
  expect(model.update(remove)).toBeUndefined()
  const changed = model.update(remove,{[model.fixed[0].key]:'0'})!
  expect(changed).toContain('data-key="0">Go</button>')
  expect(read(changed)?.pages.map(p=>p.title)).toEqual(['North'])
})

it('retargets a fixed program shortcut before removing its original page',()=>{
  const source = program.replace('</script>', 'function shortcut(){go(1)}</script>')
  const group = read(source)!
  const remove = {kind:'delete', id:'two'} as const
  expect(group.update(remove)).toBeUndefined()
  expect(group.update({...remove, redirect:'two'})).toBeUndefined()
  const updated = group.update({...remove, redirect:'one'})!
  expect(updated).toContain('function shortcut(){go(0)}')
  expect(read(updated)?.fixed[0].target).toBe('one')
})
