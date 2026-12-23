// @vitest-environment node
import { expect, it } from 'vitest'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { editorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { effectiveTextField, type InlinePlacement } from '../../../src/renderer/glx/glxInlineTarget'
import { prepareInlineEdit, textConflict } from '../../../src/renderer/glx/glxInlineEdit'
import { passageAt, rebasePassage } from '../../../src/renderer/glx/glxPassageSource'
import { searchChanges, searchIndex, searchMatches } from '../../../src/renderer/glx/glxSearchIndex'

const path = 'show.html'
const body = '<article><h2>心愿</h2><p>试一试</p><blockquote id="line">星光</blockquote></article>'
const data = 'const guests=[{id:"fox",name:"狐狸",wish:"星光"},{id:"deer",name:"小鹿",wish:"叶子"}];'
const writer = data + 'let cursor=0;function render(){ const guest=guests[cursor];document.getElementById("line").textContent=guest.wish }' +
  'function advance(){ cursor=(cursor+1)%guests.length;render() }render()'
const html = body + '<script>' + writer + '</script>'
const project = (source: string, js?: string) => parseProject({
  manifest: { schemaVersion: 2, projectId: 'story', title: '心愿', entry: path },
  deck: { pages: [{ id: 'first', title: '第一页', path, width: 800, height: 450 }], toc: [{ pageIds: ['first'] }] },
  canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
  files: js ? { [path]: source, 'main.js': js } : { [path]: source },
})
function point(active: number) {
  const rows = ['h2','p','blockquote'].map((name,index) => ({ name, index, id:index===2 ? 'line' : '',
    x:0,y:index*40,width:300,height:30,lineHeight:30,font:'16px sans-serif',color:'black',background:'white',
    textAlign:'start',letterSpacing:'normal' }))
  const steps = ['html','body','article',rows[active].name].map((name,i) =>
    ({ name, index:i===3 ? active : i%2, id:i===3 ? rows[active].id : '', className:'' }))
  return editorHit.parse({ type:'glx.edit.hit', request:1, path:steps, box:steps,
    text:['心愿','试一试','星光'][active], display:'block', translate:'none',
    inverse:[1,0,0,1], rect:{ x:0,y:active*40,width:300,height:30 }, passage:{ active, rows, ordinal:0,offset:1 } })
}

it('原位写入实际记录，标题变化不丢稿，同字段冲突和更换放置不覆盖', () => {
  const hit = point(2)
  const target = effectiveTextField(path, html, project(html).files, hit)
  expect(target.field).toBeDefined()
  expect(passageAt(html, hit)).toBeUndefined()
  const draft = { placement:{ pageId:'first', path, source:html, revision:1 } as InlinePlacement,
    hit, field:target.field!, value:'今天，星光', runs:[], composing:false,
    program:{ path, record:target.record, key:target.key } }
  const state = { active:true, pageId:'first', revision:1, project:project(html) }
  const expected = html.replace('wish:"星光"', 'wish:"今天，星光"')
  expect(prepareInlineEdit(draft, state, hit).source).toBe(expected)
  const next = html.replace('心愿', '新心愿')
  expect(prepareInlineEdit(draft, { ...state, revision:2, project:project(next) }).source)
    .toBe(expected.replace('心愿','新心愿'))
  const changed = html.replace('wish:"星光"', 'wish:"别的心愿"')
  expect(() => prepareInlineEdit(draft, { ...state, revision:2, project:project(changed) })).toThrow(/星光.*别的心愿/)
  expect(draft.value).toBe('今天，星光')
  expect(() => prepareInlineEdit(draft, { ...state, pageId:'other' }, hit)).toThrow('当前页面')
})

it('外链记录编辑期间只有入口标题变化，换帧后保留新标题和原记录落点', () => {
  const entry = body + '<script src="main.js"></script>'
  const hit = { ...point(2), programWrite:{ file:0, writer:0, row:0 } }
  const target = effectiveTextField(path, entry, project(entry,writer).files, hit)
  expect(target.field).toBeDefined()
  const draft = { placement:{ pageId:'first', path, source:entry, revision:1 } as InlinePlacement,
    hit, field:target.field!, value:'月光', runs:[], composing:false, baseSource:writer,
    program:{ path:target.path, record:target.record, key:target.key } }
  const next = entry.replace('心愿','新心愿')
  const state = { active:true, pageId:'first', revision:2, project:project(next, writer) }
  expect(prepareInlineEdit(draft, state)).toMatchObject({
    path:'main.js', revision:2, source:writer.replace('wish:"星光"','wish:"月光"'),
  })
  expect(() => prepareInlineEdit(draft, { ...state, project:project(entry, writer) })).toThrow('当前画面')
  expect(() => prepareInlineEdit(draft, { ...state, project:project(next.replace('id="line"','id="other"'), writer) })).toThrow()
})

it('删除跨过原编辑范围时不把下一段误报为替换文字', () => {
  const tail = '另一个客人的心愿完全保留'
  const error = textConflict('星光和别的字' + tail,tail,0,2)
  expect(error.message).toContain('原文「星光」已删除')
  expect(error.message).not.toContain('另一个客人')
})

it.each([false,true])('静态正文仍可续写，跨段和批量替换不能改到脚本初值，外链=%s', linked => {
  const source = linked ? body + '<script src="main.js"></script>' : html
  const doc = project(source, linked ? writer : undefined)
  const context = { path, files:doc.files }
  expect(passageAt(source,point(2),context)).toBeUndefined()
  const hit = point(1)
  const text = passageAt(source,hit,context)!
  expect(text.model.textContent).toBe('心愿试一试')
  const next = source.replace('试一试','<b>试一试</b></p><p>下一段')
  expect(rebasePassage(source,source,next,text,hit,context)).toBe(next)
  const { entries } = searchIndex(doc,false,[],1)
  const find = (query:string) => searchMatches(entries,{query,kind:'text',shared:true})
  expect(find('星光')[0].reason).toContain('程序')
  expect(() => searchChanges(doc, find('星光'), '月亮')).toThrow()
  expect(searchChanges(doc,find('心愿'),'愿望')[0].after).toBe(source.replace('心愿','愿望'))
})

it('静态编辑期间外链开始写入时，正文和旧检索都重新检查当前来源', () => {
  const source = body + '<script src="main.js"></script>'
  const before = project(source,'void 0'), after = project(source,writer)
  const hit=point(2)
  const text=passageAt(source,hit,{path,files:before.files})!
  expect(text.model.childCount).toBe(3)
  expect(rebasePassage(source,source,source.replace('星光','月亮'),text,hit,{path,files:after.files})).toBeUndefined()
  const matches=searchMatches(searchIndex(before,false,[],1).entries,{ query:'星光',kind:'text',shared:true })
  expect(() => searchChanges(after,matches,'月亮')).toThrow('来源')
})
