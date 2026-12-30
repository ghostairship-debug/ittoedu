// @vitest-environment node
import { expect, it } from 'vitest'
import { buildToc, entryPage, parseProjectDocuments, serializeProjectDocuments } from '../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { sharedPageSource } from '../../src/core/v2/sharedPageSource'
import { rebindSharedPages } from '../../src/core/v2/sharedPageRebind'
import { htmlPageStructure } from '../../src/renderer/editing/htmlPageStructure'

const path = 'story.html'
const slides = '<main><section class="slide" id="sea"><h2>海</h2></section>' +
  '<section class="slide" id="sun"><h2>日</h2></section><section class="slide" id="moon"><h2>月</h2></section></main>'
const program = `<script>
const stops=[{id:"x",title:"Sea"},{id:"y",title:"Sky"},{id:"z",title:"Sun"}]
let pos=0
function show(i){pos=i}
function next(){show(pos+1)}
function direct(){show(1)}
function render(){return stops[pos].title}
</script>`

function setup(source: string) {
  const plan = sharedPageSource(source)!
  const layout = { width: 800, height: 600 }
  const cards = plan.pages.map(({ title, key }, index) => ({
    ...layout, path, title, id: 'p' + index, view: { group: 'g', kind: plan.kind, index, key },
  }))
  const pages = [cards[0], { ...layout, path: 'title.html', title: '扉页', id: 'outside' }, ...cards.slice(1)]
  return new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'deck', title: '图册', entry: path },
    deck: { pages, toc: buildToc(pages) },
    canvas: {
      blocks: [{ id: 'icon', pageId: 'p0', path: 'icon.svg', frame: { x: 20, y: 20, w: 120, h: 120, z: 1 },
        onClick: { pageId: 'p0', stateId: 'marked' } }],
      states: [{ id: 'marked', pageId: 'p0', name: '强调', visibleBlockIds: ['icon'] }], cameras: [],
    },
    bindings: { links: [] },
    files: { [path]: source, 'title.html': '<h1>扉页</h1>', 'icon.svg': '<svg/>' },
  })
}

function edit(session: ProjectEditSession, ...operations: ProjectEditInput['operations']) {
  session.edit({ expectedRevision: session.revision, operationId: 'edit-' + session.revision, operations })
  return session.snapshot()
}

const linked = `<nav><button data-panel="sea"><span>1</span>海</button><button data-panel="sun"><span>2</span>日</button><button data-panel="moon"><span>3</span>月</button></nav>
  <main><section id="sea">甲<button data-panel="sun">前往</button></section>
    <section id="sun" hidden>乙</section><section id="moon" hidden>丙</section></main><script src="lesson.js"></script>`

it('uses original controls and keys when reordering an externally scripted deck', () => {
  const session = setup(linked)
  const before = session.snapshot()
  const moved = edit(session, { op: 'page.move', pageId: 'p2', index: 0 })
  const html = String(moved.files[path])
  expect(moved.deck.pages.filter(p => p.view).map(p => [p.view!.key,p.title])).toEqual([['moon','月'],['sea','海'],['sun','日']])
  expect(html).toContain('<button data-panel="moon"><span>1</span>月</button><button data-panel="sea"><span>2</span>海</button>')
  expect(html).toContain('<section id="sea">甲<button data-panel="sun">前往</button></section>')
  expect(html).toContain('<script src="lesson.js"></script>')
  expect(sharedPageSource(html)?.pages.map(p => p.key)).toEqual(['moon','sea','sun'])
  const outline = htmlPageStructure(linked, ['1 海','2 日','3 月'].map(title => ({kind:'tab',title})))!
  expect(outline.update({kind:'order',ids:[2,0,1].map(i=>outline.pages[i].id)})).toBe(html)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[path]).toBe(linked)
  const draft = structuredClone(before)
  draft.files[path] = linked.replace('甲','甲一')
  expect(rebindSharedPages(before,draft)).toBe(false)
  draft.files[path] = linked.replace('海','深海')
  expect(rebindSharedPages(before,draft)).toBe(true)
  expect(draft.deck.pages[0].title).toBe('深海')
})

it('requires unambiguous navigation and mutually exclusive panels, leaving prose and unrelated controls alone', () => {
  expect(sharedPageSource(linked.replaceAll(' hidden',''))).toBeUndefined()
  expect(sharedPageSource(linked.replace('data-panel="sun"','data-panel="sea"'))).toBeUndefined()
  expect(sharedPageSource(linked.replace('id="sun"','id="sea"'))).toBeUndefined()
  expect(sharedPageSource(linked.replace(/<nav>.*<\/nav>/,''))).toBeUndefined()
  expect(sharedPageSource(linked.replaceAll('data-panel','aria-controls'))?.kind).toBe('tab')
})

it('跨程序拖动只改编排，同源多选移动按最终顺序写回一次，入口仍指向原页', () => {
  const session = setup(slides)
  const interleaved = edit(session, { op: 'page.move', pageId: 'p1', index: 1 })
  expect(interleaved.files[path]).toBe(slides)
  expect(interleaved.deck.pages.map(p => p.id)).toEqual(['p0', 'p1', 'outside', 'p2'])
  const ordered = edit(session, { op: 'page.move', pageId: 'p2', index: 0 }, { op: 'page.move', pageId: 'p1', index: 1 })
  const cold = parseProjectDocuments(serializeProjectDocuments(ordered), ordered.files)
  expect(entryPage(cold).id).toBe('p0')
  expect(cold.deck.pages.map(p => p.view?.key)).toEqual(['moon', 'sun', 'sea', undefined])
  expect(cold.deck.pages.map(p => p.view?.index)).toEqual([0, 1, 2, undefined])
  expect(sharedPageSource(String(cold.files[path]))!.pages.map(p => p.title)).toEqual(['月', '日', '海'])
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(interleaved)
})

it('复制源内页并复制独立图层和状态，删除原页与撤销均不另存整份程序', () => {
  const session = setup(slides)
  const copied = edit(session, { op: 'page.duplicate', pageId: 'p0', newPageId: 'again', path: 'unused.html' })
  expect(Object.keys(copied.files)).toEqual([path, 'title.html', 'icon.svg'])
  expect(copied.deck.pages[1]).toMatchObject({ id: 'again', title: '海 副本', path, view: { group: 'g', index: 1 } })
  expect(copied.deck.pages[1].view?.key).not.toBe('sea')
  expect(copied.canvas.blocks[1]).toMatchObject({ pageId: 'again', id: 'again:icon', path: 'icon.svg',
    onClick: { pageId: 'again', stateId: 'again:marked' } })
  expect(copied.canvas.states[1].visibleBlockIds).toEqual(['again:icon'])
  const removed = edit(session, { op: 'page.remove', pageId: 'p0' })
  expect(removed.deck.pages[0].view?.index).toBe(0)
  expect(removed.canvas.blocks.map(b => b.id)).toEqual(['again:icon'])
  expect(sharedPageSource(String(removed.files[path]))!.pages).toHaveLength(3)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(copied)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[path]).toBe(slides)
})

it('删除固定跳转目标须按同一网页的幸存页面改接，复制后重读变化的源文偏移', () => {
  const session = setup(program)
  const key = sharedPageSource(program)!.fixed[0].key
  const duplicate = { op: 'page.duplicate', pageId: 'p1', newPageId: 'copy', path: 'unused.html' } as const
  const remove = { op: 'page.remove', pageId: 'p1' } as const
  expect(() => edit(session, duplicate, remove)).toThrow('同一网页')
  expect(() => edit(session, { ...remove, redirect: { [key]: 'outside' } })).toThrow('同一网页')
  expect(session.undoDepth).toBe(0)
  const after = edit(session, duplicate, { ...remove, redirect: { [key]: 'copy' } })
  const result = sharedPageSource(String(after.files[path]))!
  expect(result.fixed[0].target).toBe('y-copy')
  expect(result.pages.map(p => p.key)).toEqual(['x', 'y-copy', 'z'])
  expect(after.deck.pages.find(p => p.id === 'copy')?.view?.key).toBe('y-copy')
})

it('批量删页后按原发出页和页内次序改接固定跳转，重开和撤销均保留归属', () => {
  const html = `<script>
    const pages=[{id:"a",title:"甲",jump:()=>go(1)},{id:"b",title:"乙"},
      {id:"c",title:"丙",jump:()=>go(1),again:()=>go(1)},{id:"d",title:"丁"},{id:"e",title:"戊"}]
    let at=0
    function go(i){at=i}
    const next=()=>go(at+1),view=()=>pages[at]
  </script>`
  const session = setup(html), before = session.snapshot()
  const links = sharedPageSource(html)!.fixed
  expect(links.map(link => link.pageId)).toEqual(['a', 'c', 'c'])
  const after = edit(session, { op: 'page.remove', pageId: 'p0' }, {
    op: 'page.remove', pageId: 'p1', redirect: { [links[0].key]: 'p3', [links[1].key]: 'p4', [links[2].key]: 'p3' },
  })
  const cold = parseProjectDocuments(serializeProjectDocuments(after), after.files)
  expect(sharedPageSource(String(cold.files[path]))!.fixed.map(link => [link.pageId, link.target]))
    .toEqual([['c', 'e'], ['c', 'd']])
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(before)
})

it('批量删除后保留一个源内页，能从最后一页再复制并跨过扉页', () => {
  const session = setup(slides)
  const single = edit(session, { op: 'page.remove', pageId: 'p0' }, { op: 'page.remove', pageId: 'p2' })
  expect(single.deck.pages.map(p => p.view?.key)).toEqual([undefined, 'sun'])
  expect(single.deck.pages[1].view?.index).toBe(0)
  const after = edit(session, { op: 'page.duplicate', pageId: 'p1', newPageId: 'second', path },
    { op: 'page.move', pageId: 'second', index: 0 })
  expect(after.deck.pages.map(p => p.id)).toEqual(['second', 'outside', 'p1'])
  expect(after.deck.pages.map(p => p.view?.index)).toEqual([0, undefined, 1])
  expect(sharedPageSource(String(after.files[path]))!.pages.map(p => p.key))
    .toEqual([after.deck.pages[0].view?.key, 'sun'])
})

it('跨工程只复制部分页面时，移动、增删均不改变未放置页面的内容', () => {
  const project = setup(slides).snapshot()
  project.deck.pages = project.deck.pages.filter(p => p.id !== 'p1')
  project.deck.toc = buildToc(project.deck.pages)
  const session = new ProjectEditSession(project)
  const moved = edit(session, { op: 'page.move', pageId: 'p0', index: 2 })
  expect(sharedPageSource(String(moved.files[path]))!.pages.map(p => p.key)).toEqual(['moon', 'sun', 'sea'])
  const after = edit(session, { op: 'page.duplicate', pageId: 'p0', newPageId: 'other', path },
    { op: 'page.remove', pageId: 'p2' })
  expect(after.deck.pages.map(p => p.view?.index)).toEqual([undefined, 1, 2])
  expect(sharedPageSource(String(after.files[path]))!.pages.map(p => p.title)).toEqual(['日', '海', '海'])
})

it('整体移除共享程序保留原文件，不对已无工程页的程序逐项执行删除', () => {
  const session = setup(program)
  const after = edit(session, ...['p0', 'p1', 'p2'].map(pageId => ({ op: 'page.remove' as const, pageId })))
  expect(after.files[path]).toBe(program)
  expect(entryPage(after).id).toBe('outside')
  expect(after.deck.pages.map(p => p.id)).toEqual(['outside'])
})

it('旧版删页不能抹掉后来设置的跨页进入条件或仅在此页启用的教师工具', () => {
  const remove = { op: 'page.remove', pageId: 'p0' } as const
  const updates: ProjectEditInput['operations'] = [
    { op: 'page.update', pageId: 'p1', patch: { requires: { states: ['marked'], match: 'all', message: '先完成强调步骤' } } },
    { op: 'page.update', pageId: 'p0', patch: {}, teacher: { buttons: ['next'], pages: ['p0'], corner: 'right', theme: 'light', collapsed: false } },
  ]
  for (const update of updates) {
    const session = setup(slides)
    const latest = edit(session, update)
    expect(() => session.edit({ expectedRevision: 0, operationId: 'late', operations: [remove] })).toThrow('project-edit-conflict')
    expect(session.snapshot()).toEqual(latest)
  }
  const session = setup(slides)
  edit(session, { op: 'page.update', pageId: 'outside', patch: { title: '新扉页' } })
  session.edit({ expectedRevision: 0, operationId: 'late', operations: [remove] })
  expect(session.snapshot().deck.pages[0].title).toBe('新扉页')
})

it('删步骤时检查后来指定的页面缩略图', () => {
  const session = setup(slides)
  const latest = edit(session, { op: 'page.update', pageId: 'p0', patch: { thumbnail: { kind: 'state', id: 'marked' } } })
  expect(() => session.edit({ expectedRevision: 0, operationId: 'late',
    operations: [{ op: 'state.remove', stateId: 'marked' }] })).toThrow('project-edit-conflict')
  expect(session.snapshot()).toEqual(latest)
})
