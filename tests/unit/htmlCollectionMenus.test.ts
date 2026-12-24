// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { applyCollectionPageEdit as edit, inspectCollectionPages as inspect } from '../../src/shared/html/htmlCollectionPages'
import { readHtmlTextOverrides, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { liveTargetSchema } from '../../src/shared/html/liveTarget'

const menu = `<script>
const atlas=[
  {slot:0,place:"Pine",art:"land0",paths:[{key:0,caption:"River",stops:[{id:"X-1"}]},{key:1,caption:"Grove"}]},
  {slot:1,place:"Bay",art:"land1",paths:[{key:0,caption:"Dune",stops:[{id:"Y-1"}]},{key:1,caption:"Lake"}]}
]
function route(e){
  const {action}=e.target.dataset
  if (action==='region') show({page:'map'})
  if (action==='path') show({page:'walk'})
}
function draw({atlas,active,paths,page}){
  const link=\`<button data-code="1" data-action="region">Open default</button>\`
  const choices=atlas.map(a=>\`<button data-code="\${a.slot}" data-action="region">\${a.place}</button>\`)
  return page==='map'?\`<article><h1>\${active.place}</h1>\${paths.map(p=>\`<button data-action="path" data-code="\${p.key}">\${p.caption}</button>\`).join("")}</article>\`:choices
}
const current=atlas[cursor.slot]
const view={atlas,active:current,page,paths:current.paths.map(x=>({...x}))}
const flag=cursor.slot===0
const unrelated=other=>other.slot===0
;({title:current.place,visible:draw(view),flag,children:current.paths})
</script>`

function display(html:string,slot:number) {
  return runInNewContext(html.slice(8,html.indexOf('</script>')),{cursor:{slot},page:'map'})
}

it('uses the original numeric identities for state and fixed links, without duplicating the program',()=>{
  expect(inspect(menu,['Pine','Bay'])?.pages.map(p=>p.id)).toEqual(['0','1'])
  expect(inspect(menu,['Bay','Pine'])).toBeUndefined()
  expect(edit(menu,{kind:'delete',id:'1'})).toBeUndefined()
  expect(edit(menu,{kind:'order',ids:['0','0']})).toBeUndefined()
  const copy=edit(menu,{kind:'duplicate',id:'0',title:'Hill'})!
  expect(inspect(copy)?.pages.map(p=>p.title)).toEqual(['Pine','Hill','Bay'])
  expect(display(copy,2)).toMatchObject({title:'Hill',flag:true})
  expect(display(copy,2).visible).toContain('data-page-entry="2"')
  expect(display(copy,2).children[0].stops[0].id).not.toBe('X-1')
  expect(copy).toContain('other=>other.slot===0')
  const reordered=edit(copy,{kind:'order',ids:['1','0','2']})!
  const after=edit(reordered,{kind:'delete',id:'0'})!
  expect(inspect(after)?.pages.map(p=>p.title)).toEqual(['Bay','Hill'])
  expect(display(after,0).title).toBe('Pine')
  expect(display(after,2).title).toBe('Hill')
  expect(after.match(/function draw/g)).toHaveLength(1)
})

it('requires an explicit surviving destination for each fixed link and leaves history keys intact',()=>{
  const src=menu.replace('const link=',"const second='<button data-action=region data-code=1>Jump</button>';const link=")
  const copy=edit(src,{kind:'duplicate',id:'1'})!
  const links=inspect(copy)!.fixed!
  expect(links.map(f=>f.label).sort()).toEqual(['Jump','Open default'])
  const del={kind:'delete' as const,id:'1'}
  expect(edit(copy,del,undefined,undefined,{[links[0].key]:'0'})).toBeUndefined()
  expect(edit(copy,{...del,redirect:'1'})).toBeUndefined()
  const result=edit(copy,del,undefined,undefined,Object.fromEntries(links.map(l=>[l.key,l.label==='Jump'?'0':'2'])))!
  expect(result).toContain('data-code=0>Jump')
  expect(result).toContain('data-code="2" data-action="region">Open default')
  expect(display(result,1).title).toBe('Bay')
  expect(inspect(result)?.pages.map(p=>p.id)).toEqual(['0','2'])
})

it('edits a child series independently of back and auxiliary actions and other parents',()=>{
  const labels=['Back','River','Grove','Print','Save']
  expect(inspect(menu,labels,'Bay')).toBeUndefined()
  expect(inspect(menu,labels,'Pine')?.start).toBe(1)
  const copy=edit(menu,{kind:'duplicate',id:'1',title:'Hill'},labels,'Pine')!
  const order=edit(copy,{kind:'order',ids:['2','0','1']},['River','Grove','Hill'],'Pine')!
  const removed=edit(order,{kind:'delete',id:'1'},['Hill','River','Grove'],'Pine')!
  expect(inspect(removed,['Hill','River'],'Pine')?.pages.map(p=>p.id)).toEqual(['2','0'])
  expect(display(removed,0).visible).toContain('Hill</button>')
  expect(display(removed,0).visible).not.toContain('Grove')
  expect(display(removed,1).visible).toBe(display(menu,1).visible)
  expect(edit(menu.replace('slot:0','slot:9'),{kind:'duplicate',id:'0'})).toBeUndefined()
})

it('carries local edits to a distinct parent key and a distinct nested item',()=>{
  const source=writeHtmlTextOverrides(menu,[
    {selector:'button[data-action="path"][data-code="0"]',index:0,before:'River',after:'Reed',guard:{view:{selector:'.icon.land0',text:''}}},
    {selector:'.detail',index:0,before:'Orange',after:'Gold',guard:{up:1,path:[0],text:'X-1 · first'}},
  ])
  const copy=edit(source,{kind:'duplicate',id:'0'})!
  const rows=readHtmlTextOverrides(copy)
  expect(rows).toHaveLength(4)
  expect(rows[0].selector).toContain('[data-page-entry="0"]')
  expect(rows[2].selector).toContain('[data-page-entry="2"]')
  expect(liveTargetSchema.shape.selector.safeParse(rows[2].selector).success).toBe(true)
  expect(rows[3].guard).toMatchObject({text:'X-1-copy · first'})
})
