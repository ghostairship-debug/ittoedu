// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { prepareGlxTransfer } from '../../src/core/v2/glxTransfer'
import { buildToc, type ProjectData } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { rebindSharedPages } from '../../src/core/v2/sharedPageRebind'

const program = (rows: string[]) => `<main></main><script>
  const stops = ${JSON.stringify(rows.map(row => ({ key:row[0], title:row.slice(1), text:'等待' })))}
  let at = 0
  function show(to){ at=to; document.querySelector('main').textContent = stops[at].text }
  const next = () => show(at+1)
  show(0)
</script>`
const source = program(['a甲','b乙','c丙'])

function initial(html = source, arrange?: (data: ProjectData) => void) {
  const base = createGlxModel({title:'课文', files:{ 'index.html':Buffer.from(html),
    'other.html':Buffer.from('<h1>实验</h1>'), 'note.html':Buffer.from('<p>笔记</p>') }})
  const data = modelToProjectData(base)
  data.deck.pages = sharedPageImport(data.deck.pages[0], html, i => 'pg' + i)!
  expect(data.deck.pages).toHaveLength(3)
  arrange?.(data)
  data.deck.toc = buildToc(data.deck.pages)
  return projectDataToGlxModel(data, base)
}

function layered(data: ProjectData) {
  const [a,b,c] = data.deck.pages
  b.title = '自定名称'
  const other = {id:'outside', title:'实验', width:960, height:540, path:'other.html', nextPageId:b.id}
  data.deck.pages = [a,other,b,c]
  data.canvas.blocks.push({id:'note', pageId:b.id, path:'note.html', shared:true,
    frame:{x:12,y:24,w:210,h:90,z:1}})
}

it('局部改正文不动目录，改原生标题只更新未被用户覆盖的标题', () => {
  const before = modelToProjectData(initial(source, layered))
  const draft = structuredClone(before)
  draft.files['index.html'] = source.replace('等待','完成')
  const pages = draft.deck.pages
  expect(rebindSharedPages(before, draft)).toBe(false)
  expect(draft.deck.pages).toBe(pages)
  draft.files['index.html'] = program(['a第一站','b第二站','c丙'])
  expect(rebindSharedPages(before, draft)).toBe(true)
  expect(draft.deck.pages.map(p => p.title)).toEqual(['第一站','实验','自定名称','丙'])
})

it('外部源码调序、增删、改名后重开，图层和跳转跟随原记录，其他页面保留在混排位置', async () => {
  const base = initial(source, layered)
  const draft = modelToProjectData(base)
  draft.files['index.html'] = program(['b新乙','a甲','d新建'])
  const saved = projectDataToGlxModel(draft, base)
  const result = modelToProjectData(await readGlxModel(await createGlxBytes(saved)))
  const [b, other, a, d] = result.deck.pages
  expect(b).toMatchObject({id:'pg1',title:'自定名称',view:{index:0,key:'b'}})
  expect(other).toMatchObject({id:'outside',nextPageId:'pg1'})
  expect(a).toMatchObject({id:'start',view:{index:1,key:'a'}})
  expect(result.deck.entryPageId).toBe('start')
  expect(d).toMatchObject({title:'新建',view:{index:2,key:'d'}})
  expect(d.id).not.toBe('pg2')
  expect(result.canvas.blocks[0]).toMatchObject({pageId:'pg1',path:'note.html'})
  expect(result.deck.toc).toEqual(buildToc(result.deck.pages))
  expect(result.files['index.html']).toEqual(draft.files['index.html'])
  expect(draft.deck.pages[0].view?.key).toBe('a')
})

it('只选用了原件中的部分页时，改源文不会把未选用的页面重新加入工程', () => {
  const base = initial(source, data => { data.deck.pages.splice(1,1) })
  const draft = modelToProjectData(base)
  draft.files['index.html'] = program(['c新丙','d丁','b乙','a甲'])
  const result = modelToProjectData(projectDataToGlxModel(draft, base))
  expect(result.deck.pages.map(p => [p.id,p.view?.index,p.title])).toEqual([['pg2',0,'新丙'],['start',3,'甲']])
})

it('跨工程只取前两页，原件暂时只剩这两页再恢复，重开后仍保留选用范围和手改', async () => {
  const base = createGlxModel({ title: '讲义' })
  const { next } = await prepareGlxTransfer(modelToProjectData(initial()), modelToProjectData(base), {
    source: { documentId: 'src', epoch: 'e', baseRevision: 0, pageId: 'start', blockIds: [] },
    pages: ['start', 'pg1'], pageId: 'start',
  }, 'book')
  const file = next.deck.pages[1].path
  next.deck.pages[2].title = '自定名称'
  const imported = projectDataToGlxModel(next, base)
  const short = modelToProjectData(imported)
  short.files[file] = program(['a甲', 'b乙'])
  const saved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(short, imported)))
  const restored = modelToProjectData(saved)
  restored.files[file] = program(['c丙', 'b乙', 'a甲'])
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(restored, saved))))
  expect(reopened.deck.pages.slice(1).map(p => [p.id, p.view?.index, p.title]))
    .toEqual([['book-pg1', 1, '自定名称'], ['book-start', 2, '甲']])
  expect(reopened.files[file]).toBe(restored.files[file])
})

it('暂存未完成脚本再修复时只接回选用的页，完整原件仍同步新增页', async () => {
  const base = initial(source, data => { data.deck.pages.splice(1,1) })
  const draft = modelToProjectData(base)
  draft.files['index.html'] = source.replace('show(0)', 'show(')
  const saved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(draft, base)))
  expect(draft.deck.pages[0].view?.partial).toBeUndefined()
  const repaired = modelToProjectData(saved)
  repaired.files['index.html'] = program(['c丙','b乙','a甲','d丁'])
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(repaired, saved))))
  expect(reopened.deck.pages.map(p => [p.id,p.view?.key,p.view?.index])).toEqual([['pg2','c',0],['start','a',2]])

  const complete = initial(), next = modelToProjectData(complete)
  next.files['index.html'] = program(['a甲','b乙','c丙','d丁'])
  expect(modelToProjectData(projectDataToGlxModel(next, complete)).deck.pages.map(p => p.view?.key))
    .toEqual(['a','b','c','d'])

  // Complete keyed presentation saved with an incomplete script, then repaired with a new page.
  const completeBroken = modelToProjectData(complete)
  completeBroken.files['index.html'] = source.replace('show(0)', 'show(')
  const completeSaved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(completeBroken, complete)))
  const completeRepaired = modelToProjectData(completeSaved)
  completeRepaired.files['index.html'] = program(['a甲','b乙','c丙','d丁'])
  expect(modelToProjectData(projectDataToGlxModel(completeRepaired, completeSaved)).deck.pages.map(p => p.view?.key))
    .toEqual(['a','b','c','d'])

  // Contiguous prefix selection saved with an incomplete script must stay partial on repair.
  const prefix = initial(source, data => { data.deck.pages.splice(2, 1) })
  const prefixBroken = modelToProjectData(prefix)
  prefixBroken.files['index.html'] = source.replace('show(0)', 'show(')
  const prefixSaved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(prefixBroken, prefix)))
  const prefixRepaired = modelToProjectData(prefixSaved)
  prefixRepaired.files['index.html'] = program(['a甲','b乙','c丙','d丁'])
  expect(modelToProjectData(projectDataToGlxModel(prefixRepaired, prefixSaved)).deck.pages.map(p => p.view?.key))
    .toEqual(['a','b'])
})

it('同名新键不能接管原页的手改、图层和跳转，整组换键也要检查移除', () => {
  const session = new ProjectEditSession(modelToProjectData(initial(source, layered)))
  const before = session.snapshot()
  for (const rows of [['a甲','d乙','c丙'], ['x一','y二','z三']]) {
    const draft = session.snapshot()
    draft.files['index.html'] = program(rows)
    expect(() => session.commit(draft, session.revision)).toThrow(/自定名称/)
    expect(session.snapshot()).toEqual(before)
  }
  const base = initial(), draft = modelToProjectData(base)
  draft.files['index.html'] = program(['a甲','d乙','c丙'])
  const replacement = modelToProjectData(projectDataToGlxModel(draft, base)).deck.pages[1]
  expect(replacement).toMatchObject({ title: '乙', view: { key: 'd' } })
  expect(replacement.id).not.toBe('pg1')
})

it('项目会话拒绝丢弃有图层和跳转的页面，普通删页则同步更新', () => {
  const session = new ProjectEditSession(modelToProjectData(initial(source, layered)))
  const draft = session.snapshot()
  draft.files['index.html'] = program(['a甲','c丙'])
  expect(() => session.commit(draft, session.revision)).toThrow(/自定名称/)
  expect(session.snapshot().files['index.html']).toBe(source)
  draft.files['index.html'] = program(['a甲','b乙'])
  session.commit(draft, session.revision)
  expect(session.snapshot().deck.pages.map(p=>p.id)).toEqual(['start','outside','pg1'])
})

it('暂存未完成脚本不丢失原页，完整重写为单页时只保留入口', () => {
  const base = initial(source, data => { data.deck.entryPageId = 'pg2' })
  const draft = modelToProjectData(base)
  draft.files['index.html'] = source.replace('show(0)', 'show(')
  expect(modelToProjectData(projectDataToGlxModel(draft, base)).deck.pages).toHaveLength(3)
  draft.files['index.html'] = '<main>新单页</main>'
  const result = modelToProjectData(projectDataToGlxModel(draft, base))
  expect(result.deck.pages.map(p => [p.id,p.view])).toEqual([['pg2',undefined]])
})

it('AI 在普通空白工程中首次写出多页源码，立刻得到可管理的页面并保留手动名称', () => {
  const base = createGlxModel({title:'课文'})
  const draft = modelToProjectData(base)
  draft.deck.pages[0].title = '导入前改名'
  draft.files['index.html'] = source
  const result = modelToProjectData(projectDataToGlxModel(draft, base))
  expect(result.deck.pages.map(p => [p.title,p.view?.key])).toEqual([['导入前改名','a'],['乙','b'],['丙','c']])
  expect(result.deck.pages[0].id).toBe('start')
})

it('外部改源码保留原先独立混排的顺序，包内副本使用新路径', () => {
  const base = initial(source, data => {
    layered(data)
    const [a,other,b,c] = data.deck.pages
    data.deck.pages = [c,other,a,b]
  })
  const draft = modelToProjectData(base)
  draft.manifest.entry = 'copy.html'
  draft.files['copy.html'] = program(['b乙','a甲','c丙'])
  draft.deck.pages.forEach(p => { if (p.view) p.path = 'copy.html' })
  const result = modelToProjectData(projectDataToGlxModel(draft, base))
  expect(result.deck.pages.map(p => [p.id,p.view?.index])).toEqual([
    ['pg2',2],['outside',undefined],['start',1],['pg1',0],
  ])
  expect(result.files['index.html']).toBe(source)
})

it('匿名页面同名时，改第一项不交换图层，后续按目录名重新定位', () => {
  const views = (labels: string[]) => `<script>
    const names=${JSON.stringify(labels)}, cards=[()=>'one',()=>'two',()=>'three']
    const body={}, nav={}
    let position=0
    function show(to){position=to;body.innerHTML=cards[position]()
      nav.innerHTML=names.map((s,i)=>s+(i===position)).join('')}
    const next=()=>show(position+1)
    show(0)
  </script>`
  const base = initial(views(['甲','甲','丙']), layered)
  const draft = modelToProjectData(base)
  expect(draft.deck.pages[0].view?.key).toBeUndefined()
  draft.files['index.html'] = views(['新甲','甲','丙'])
  const updated = projectDataToGlxModel(draft,base)
  const data = modelToProjectData(updated)
  expect(data.deck.pages.map(p => p.id)).toEqual(['start','outside','pg1','pg2'])
  data.files['index.html'] = '<!--偏移-->' + views(['丙','新甲','甲'])
  const saved = modelToProjectData(projectDataToGlxModel(data,updated))
  expect(saved.deck.pages.map(p => p.id)).toEqual(['pg2','outside','start','pg1'])
  expect(saved.deck.pages[3].title).toBe('自定名称')
  expect(saved.canvas.blocks[0].pageId).toBe('pg1')
})
