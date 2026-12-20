import { registerRuntimeLightEditDocument } from '../../src/renderer/composition/runtime/runtimeLightEditCommands'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { componentContainerBuiltinKey, createComponentContainerInstance } from '../../src/shared/contracts/component-platform/project'
import { changeProgramRoute, programRouteSources } from '../../src/renderer/course/programRouteCommands'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { editProgramStructure } from '../../src/shared/html/programStructure'
import { reorderProgramChapter } from '../../src/renderer/course/programRouteChapters'
import { programSections } from '../../src/renderer/course/programSections'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { buildCourseTreeView, planCourseTreeReorder, ScenePanel } from '../../src/renderer/ui/ScenePanel'
import { BottomSceneNavigator } from '../../src/renderer/ui/BottomSceneNavigator'
import { DOCUMENT_BLOCK_DEFINITION } from '../../src/components/document-block'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const store = useEditorStore.getState
beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })
afterEach(() => { cleanup(); store().courseBridge.dispose() })

const html = `<main></main>
<script>
const stops = [
  {id:'a',title:'入口',feedback:'未领取'},
  {id:'b',title:'售票处',feedback:'未领取'},
  {id:'c',title:'展厅',feedback:'已领取'}
]
let active=0, passengers=0
function move(i) {
  if (passengers < 3) return
  active = i
  document.querySelector('main').textContent=stops[active].title
}
function forward(){ move(active+1) }
function tickets(){ move(1) }
</script>`

it('edits a standalone page and its original program without projecting the software runtime or losing frame sources', () => {
  const sources = { 'entry.html': { html: '<p>午场</p>', base: './' } }
  const source = patchHtmlAuthoringRecords(html, {}, { sources })
  const original = new HtmlSourceAnalysis(source)
  expect(original.program.routes?.pages.map(p => p.title)).toEqual(['入口', '售票处', '展厅'])
  expect(original.program.lists).toEqual([])
  const next = editProgramStructure(original.authoring.source, { kind: 'order', ids: ['a', 'c', 'b'] })!
  const reopened = new HtmlSourceAnalysis(reconcileHtmlRewrite(source, next).source)
  expect(reopened.program.routes?.pages.map(p => p.title)).toEqual(['入口', '展厅', '售票处'])
  expect(reopened.authoring.frameSources).toEqual(sources)
  expect(reopened.authoring.source).toBe(next)
})

async function setup(input = html, modules?: Record<string, string>) {
  const project = createBlankProgramProject('售票处'), id = project.rootIds[0]
  project.instances[id].data = { html: input, ...(modules && { modules }) }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ScenePanel />)
  return { host, id, source: () => programRouteSources(store().courseView)[0] }
}

it('edits numbers and flags of a module page through the same controls as a data row', async () => {
  const entry = '<script type="module" src="./catalog.js"></script>'
  const code = `const rows=[{id:'a',title:'纸',price:6,inStock:false},{id:'b',title:'笔',price:6,inStock:false}]
    let i=0
    const current=()=>rows[i], step=()=>{i=(i+1)%rows.length}`
  const { source } = await setup(entry, { 'catalog.js': code })
  fireEvent.click(screen.getByLabelText('编辑页面「笔」'))
  fireEvent.change(screen.getByRole('spinbutton', { name: '价格' }), { target: { value: '7.5' } })
  await act(async () => { fireEvent.click(screen.getByText('应用')) })
  fireEvent.change(screen.getByLabelText('inStock'), { target: { value: 'true' } })
  await act(async () => { fireEvent.click(screen.getByText('应用')) })
  expect(source().module!.text).toBe(code.replace("title:'笔',price:6,inStock:false", "title:'笔',price:7.5,inStock:true"))
})

it('edits one data row in the canvas entry module and leaves the shared draw and hit logic intact', async () => {
  const entry = '<canvas></canvas><script type="module" src="./map.js"></script>'
  const code = `const pins=[{id:'a',name:'东门',x:40},{id:'b',name:'西门',x:130}]
    const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d')
    for(const pin of pins) ctx.fillRect(pin.x,15,36,36)
    export function hit(x){return pins.find(p=>x>=p.x&&x<p.x+36)}`
  const modules = { 'map.js': code, 'unused.js': code }
  const { host, id, source } = await setup(entry, modules)
  expect(screen.getAllByLabelText('编辑数据「东门」')).toHaveLength(1)
  const list = source().list!
  await act(async () => { await changeProgramRoute(store().courseView, source(), {
    kind: 'field', group: list.key, id: list.rows[0].id, key: 'x', value: 75,
  }) })
  expect(host.model().project.instances[id].data).toEqual({ html: entry, modules: { ...modules, 'map.js': code.replace('x:40', 'x:75') } })
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().module?.text).toBe(code)
})

it('offers an independent hit range by instance and applies both origins in one undo', async () => {
  const entry = '<canvas></canvas><script type="module" src="./map.js"></script>'
  const code = `const pins=[{id:1,name:'入口',x:40,y:60},{id:2,name:'入口',x:130,y:60}]
    const bounds=[{id:2,x:120,y:50},{id:1,x:30,y:50}]
    const c=document.querySelector('canvas'),ctx=c.getContext('2d')
    for(const pin of pins) ctx.fillRect(pin.x,pin.y,36,36)
    c.onclick=q=>bounds.find(b=>q.x>=b.x&&q.x<b.x+56&&q.y>=b.y&&q.y<b.y+56)`
  const { host, source } = await setup(entry, { 'map.js': code })
  expect(screen.getByText(/map\.js · pins/)).toBeInTheDocument()
  expect(screen.getByText(/map\.js · bounds/)).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('编辑数据「入口 · id:2」'))
  const input = screen.getByLabelText('x')
  fireEvent.change(input, { target: { value: '190' } })
  const move = screen.getByRole('checkbox', { name: /同移点击范围 · bounds · id:2.*120 → 180/ })
  expect(move).not.toBeChecked()
  fireEvent.click(move)
  fireEvent.change(input, { target: { value: '84' } })
  expect(screen.getByText(/120 → 74/)).toBeInTheDocument()
  expect(host.first.read().undoDepth).toBe(0)
  await act(async () => { fireEvent.click(screen.getByText('应用')) })
  expect(source().module?.text).toBe(code.replace('x:130', 'x:84').replace('x:120', 'x:74'))
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().module?.text).toBe(code)
})

it('distinguishes namesakes by their actual data keys after a source reorder', async () => {
  const entry = '<script type="module" src="./map.js"></script>'
  const code = `const pins=[{id:'west',name:'入口',x:30},{id:'east',name:'入口',x:150}]
    pins.forEach(pin=>console.log(pin.x))`
  const { source } = await setup(entry, { 'map.js': code })
  const list = source().list!
  await act(async () => { await changeProgramRoute(store().courseView, source(), {
    kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse(),
  }) })
  fireEvent.click(screen.getByLabelText('编辑数据「入口 · id:"east"」'))
  expect(screen.getByLabelText('x')).toHaveValue(150)
  expect(source().list!.rows[0].id).toBe('id:"east"')
})

it('keeps values read together on the same page through directory reorder, fixed navigation and undo', async () => {
  const input = `<script>
    const cards=[{id:'a', title:'1+1'}, {id:'b', title:'2+2'}, {id:'c', title:'3+3'}]
    const values=[2,4,6], prices=[10,20,30]
    let at=0
    function read(){return [cards[at].title,values[at],prices[1]]}
    function next(){at++;return read()}
    function second(){at=1;return read()}
  </script>`
  const { host, source, id } = await setup(input)
  expect(screen.getAllByLabelText(/^拖动页面/)).toHaveLength(3)
  await act(async () => { await changeProgramRoute(store().courseView, source(), { kind: 'order', ids: ['a', 'c', 'b'] }) })
  const saved = host.model().project.instances[id].data as { html: string }
  const play = Function(saved.html.split('<script>')[1].split('</script>')[0] + '\nreturn {next,second}')()
  expect([play.next(), play.second()]).toEqual([['3+3', 6, 20], ['2+2', 4, 20]])
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().html).toBe(input)
})

it('edits the actual module entry once, preserving its src, unused files and fixed targets', async () => {
  const entry = '<main></main><script type="module" src="./guide.js"></script>'
  const code = html.split('<script>')[1].split('</script>')[0] + '\nexport { move }'
  const modules = { 'guide.js': code, 'unused.js': code }
  const { host, source, id } = await setup(entry, modules)
  expect(screen.getAllByLabelText(/^拖动页面/)).toHaveLength(3)
  expect(source().module?.path).toBe('guide.js')
  await act(async () => { await changeProgramRoute(store().courseView, source(), { kind: 'order', ids: ['a', 'c', 'b'] }) })
  expect(source().routes!.pages.map(p => p.id)).toEqual(['a', 'c', 'b'])
  expect(source().module?.text).toContain('tickets(){ move(2) }')
  expect(host.model().project.instances[id].data).toEqual({ html: entry, modules: { ...modules, 'guide.js': source().module?.text } })
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().module?.text).toBe(code)
})

it('uses the host page for delegated module buttons when opening, writing and undoing a directory edit', async () => {
  const entry = '<nav></nav><main></main><script type="module" src="./guide.js"></script>'
  const code = `const nav=document.querySelector('nav'), panel=document.querySelector('main'), labels=['A','B']
    let at=0
    const part=(id,caption)=>\`<button data-index="\${id}">\${caption}</button>\`
    function first(){nav.innerHTML+=part(1,'Jump');return part(1,'Answer')}
    function second(){return 'B'}
    function go(id){at=id;show()}
    function show(){
      nav.innerHTML=labels.map((label,i)=>\`<button data-index="\${i}" aria-pressed="\${at===i}">\${label}</button>\`).join('')
      panel.innerHTML=[first,second][at]()
    }
    document.addEventListener('click', e=>{
      const button=e.target.closest('nav button[data-index]')
      if(button)go(+button.dataset.index)
    })
    show()`
  const { host, source, id } = await setup(entry, { 'guide.js': code })
  expect(source().routes?.fixed.map(item => item.title)).toEqual(['A · Jump'])
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'first' } })
  await act(async () => { fireEvent.click(screen.getByText('应用')) })
  expect(host.model().project.instances[id].data).toEqual({
    html: entry, modules: { 'guide.js': code.replace("part(1,'Jump')", "part(0,'Jump')") },
  })
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().module?.text).toBe(code)
})

it('writes the current program once per edit and rebuilds the directory on history and source changes', async () => {
  const { host, source } = await setup()
  const apply = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用' })) })
  expect(screen.getAllByLabelText(/^拖动页面/)).toHaveLength(3)
  await act(async () => { await changeProgramRoute(store().courseView, source(), { kind: 'order', ids: ['a', 'c', 'b'] }) })
  expect(screen.getAllByLabelText(/^拖动页面/)[1]).toHaveAttribute('aria-label', '拖动页面「展厅」')
  expect(screen.getByRole('combobox')).toHaveValue('b')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'c' } })
  await apply()
  expect(source().routes!.fixed[0].target).toBe('c')
  expect(host.first.read().undoDepth).toBe(2)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(screen.getByRole('combobox')).toHaveValue('b')
  expect(source().routes!.pages.map(p => p.id)).toEqual(['a', 'c', 'b'])
  fireEvent.click(screen.getByLabelText('编辑页面「售票处」'))
  fireEvent.change(screen.getByLabelText('反馈'), { target: { value: '请领票' } })
  await apply()
  expect(source().routes!.pages.map(p => p.fields.find(f => f.key === 'feedback')?.value)).toEqual(['未领取', '已领取', '请领票'])
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } })
  await apply()
  expect(source().html).toContain('passengers < 5')
  expect(host.first.read().undoDepth).toBe(3)
})

it('preserves a pending suggestion when another writer changes its source', async () => {
  const { host, id, source } = await setup()
  fireEvent.click(screen.getByLabelText('编辑页面「售票处」'))
  fireEvent.change(screen.getByLabelText('反馈'), { target: { value: '请领票' } })
  const value = html.replace('售票处', '取票台')
  await act(async () => { await store().courseBridge.edit([{ type: 'data.set', instanceId: id, path: ['html'], value }]) })
  expect(screen.getByLabelText('未应用的修改')).toHaveValue('请领票')
  expect(screen.getByLabelText('编辑页面「取票台」')).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '放弃这次修改' }))
  expect(screen.getByLabelText('编辑页面「取票台」')).toBeEnabled()
  expect(host.first.read().undoDepth).toBe(1)
  expect(source().html).toBe(value)
})

it('shows incoming links, duplicates and renames the copy, then deletes and redirects in one undoable step', async () => {
  const { host, source } = await setup()
  const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  await click('编辑页面「售票处」')
  await click('复制此页')
  expect(source().routes?.pages.map(p => p.id)).toEqual(['a', 'b', 'b-copy', 'c'])
  expect(screen.getByLabelText('标题')).toHaveValue('售票处 副本')
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '复查' } })
  await click('应用')
  await click('编辑页面「售票处」')
  await click('删除此页')
  expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled()
  expect(screen.getByText(/move\(1\).*指向此页/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('跳转改到'), { target: { value: 'b-copy' } })
  await click('确认删除')
  expect(source().routes?.fixed[0].target).toBe('b-copy')
  expect(host.first.read().undoDepth).toBe(3)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().routes?.fixed[0].target).toBe('b')
  expect(source().routes?.pages.map(p => p.title)).toEqual(['入口','售票处','复查','展厅'])
})

it('selects an embedded program under a program root and only changes the chosen source', async () => {
  const project = createBlankProgramProject('原程序'), id = project.rootIds[0], root = project.instances[id]
  root.data = { html }
  project.instances.visit = { ...root, id: 'visit', name: '展厅程序', data: {
    html: html.replace('售票处', '取票处').replace('<main>', '<main><h2 id="child">展厅路线</h2>'),
  },
    frame: { width: 400, height: 280, transform: [1,0,0,1,100,80] } }
  root.childIds = ['visit']
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<><ScenePanel /><BottomSceneNavigator documentId={host.first.documentId} /></>)
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '在画布中选中程序' }).at(-1)!) })
  expect(store().courseView.selectedInstanceId).toBe('visit')
  expect(host.first.read().undoDepth).toBe(0)
  await waitFor(() => expect(within(screen.getByRole('group', { name: '展厅程序' })).getByLabelText('展开程序位置')).toBeEnabled())
  expect(screen.getByLabelText('展厅程序 · 程序目录')).toHaveTextContent('展厅路线')
  fireEvent.click(screen.getByLabelText('编辑页面「取票处」'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '复制此页' })) })
  expect(host.model().project.instances[id].data).toMatchObject({ html })
  expect(screen.getByLabelText('编辑页面「取票处 副本」')).toBeEnabled()
  expect(host.first.read().undoDepth).toBe(1)
})

it.each(['spatial', 'slide'] as const)('reorders a namesake in a nested %s from the whole page and keeps its own state', async kind => {
  const project = createBlankProgramProject('导览'), root = project.instances[project.rootIds[0]]
  const input = html.replace('<main>', '<main><h2 id="start">导览说明</h2>')
  root.data = { html: input }
  const definitionId = componentContainerBuiltinKey(kind)
  project.definitions[definitionId] = { id: definitionId, role: 'mixed', implementation: { kind: 'builtin', key: definitionId } }
  project.instances.region = { ...createComponentContainerInstance({
    id: 'region', title: '东门', kind, childIds: ['inner'], designSize: { width: 400, height: 280 },
    ...(kind === 'slide' && { presentation: { states: [{ id: 'busy', title: '高峰', overrides: {} }] } }),
  }, definitionId), frame: { width: 400, height: 280, transform: [1,0,0,1,120,80] } }
  project.instances.inner = { ...root, id: 'inner', frame: { width: 380, height: 240, transform: [1,0,0,1,10,20] } }
  root.childIds = ['region']
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const doc = host.first.documentId
  if (kind === 'slide') store().courseBridge.selectPresentationState(doc, 'busy', 'region')
  render(<><ScenePanel /><BottomSceneNavigator documentId={doc} /></>)
  const panel = screen.getByText('程序页序与交互 · 东门 / 导览').closest('section')!
  expect(within(panel).getAllByLabelText(/^拖动页面/)).toHaveLength(3)
  expect(panel.textContent?.includes('仅修改当前展示状态')).toBe(kind === 'slide')
  expect(screen.getByLabelText('东门 / 导览 · 程序目录')).toHaveTextContent('导览说明')
  const controls = within(screen.getByRole('group', { name: '东门 / 导览' }))
  await waitFor(() => expect(controls.getByLabelText('展开程序位置')).toBeEnabled())
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '在画布中选中程序' })) })
  expect(store().courseView).toMatchObject({ rootInstanceId: root.id, editingContainerId: null, selectedInstanceId: 'inner' })
  const inner = () => programRouteSources(store().courseView).find(s => s.instanceId === 'inner')!
  await act(async () => { await changeProgramRoute(store().courseView, inner(), { kind: 'order', ids: ['a', 'c', 'b'] }) })
  expect(store().courseView).toMatchObject({ editingContainerId: null, selectedInstanceId: 'inner' })
  expect(host.model().project.instances[root.id].data).toEqual({ html: input })
  if (kind === 'slide') expect(host.model().project.instances.inner.data).toEqual({ html: input })
  const script = inner().html.split('<script>')[1].split('</script>')[0]
  const page = document.createElement('main')
  const play = Function('document', script + '\nreturn {forward,tickets,board(){passengers=3}}')({ querySelector: () => page })
  play.forward()
  expect(page.textContent).toBe('')
  play.board()
  play.forward()
  expect(page.textContent).toBe('展厅')
  play.tickets()
  expect(page.textContent).toBe('售票处')
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(doc) })
  expect(inner().html).toBe(input)
  await act(async () => { store().courseBridge.enterContainer(doc, 'region') })
  expect(screen.getAllByLabelText(/^拖动页面/)).toHaveLength(3)
  expect(inner().html).toBe(input)
})

it('exposes editable data separately from navigation and keeps derived calculations in the script', async () => {
  const { host, source } = await setup(`<main></main><script>
    const trips=[{name:'湖畔',capacity:14,booked:8},{name:'林间',capacity:16,booked:6}]
      .map(t=>({...t,left:t.capacity-t.booked}))
    document.querySelector('main').textContent=trips.map(t=>t.name+t.left).join('/')
  </script>`)
  expect(screen.queryByLabelText('程序页序与交互')).not.toBeInTheDocument()
  const list = source().list!
  expect(screen.getByLabelText('拖动数据「湖畔」')).toBeEnabled()
  await act(async () => { await changeProgramRoute(store().courseView, source(), {
    kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse(),
  }) })
  expect(source().list!.rows[0].title).toBe('林间')
  fireEvent.click(screen.getByLabelText('编辑数据「湖畔」'))
  fireEvent.change(screen.getByLabelText('容量'), { target: { value: '17' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用' })) })
  expect(source().list!.rows[1].fields.find(f => f.key === 'capacity')?.value).toBe(17)
  expect(source().html).toContain('left:t.capacity-t.booked')
  expect(host.first.read().undoDepth).toBe(2)
})

it('identifies shared fields before a write and leaves the row overrides intact', async () => {
  const { host, source } = await setup(`<script>
    const common={price:25}
    const trips=[{name:'东岸',...common},{name:'西岸',...common,price:30}]
    document.body.textContent=trips.map(t=>t.name+t.price).join('/')
  </script>`)
  fireEvent.click(screen.getByLabelText('编辑数据「东岸」'))
  expect(screen.getByText(/来自 common.price/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('价格'), { target: { value: '28' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用' })) })
  expect(source().html).toContain('common={price:28}')
  expect(source().html).toContain("name:'西岸',...common,price:30")
  expect(host.first.read().undoDepth).toBe(1)
})

it('retains an unapplied list field across a moved script and the removal of the entire data group', async () => {
  const input = `<main></main><script>
    const trips=[{name:'湖畔',capacity:14},{name:'林间',capacity:16}]
    document.querySelector('main').textContent=trips.map(t=>t.name).join('/')
  </script>`
  const { host, id } = await setup(input)
  fireEvent.click(screen.getByLabelText('编辑数据「湖畔」'))
  fireEvent.change(screen.getByLabelText('容量'), { target: { value: '17' } })
  for (const value of ['<header>改版</header>' + input, '<main>暂停预约</main>']) {
    await act(async () => { await store().courseBridge.edit([{ type: 'data.set', instanceId: id, path: ['html'], value }]) })
    expect(screen.getByLabelText('未应用的修改')).toHaveValue('17')
    expect(screen.queryByRole('button', { name: '应用' })).toBeNull()
    expect(host.model().project.instances[id].data).toMatchObject({ html: value })
  }
})

it.each(['program', 'interactive-page'])('moves complete HTML chapters in %s with local geometry, nested order and bookmarks', async kind => {
  const program = createBlankProgramProject(), id = program.rootIds[0]
  const project = kind === 'program' ? program : createBlankCourseProjectV10()
  if (kind !== 'program') {
    Object.assign(project.definitions, program.definitions)
    project.instances[id] = { ...program.instances[id], frame: { width: 800, height: 600, transform: [1, 0, 0, 1, 0, 0] } }
    project.instances[project.rootIds[0]].childIds = [id]
  }
  const first = '<section id="a"><h2>乙</h2><article><h3>子项</h3></article></section>'
  const last = '<section id="b"><h2>乙</h2></section>'
  const input = '<main>' + first + '<hr>' + last + '</main>'
  project.instances[id].data = { html: input }
  project.instances[id].authoring = { programBookmarks: [{ id: 'id:a', title: '讲解' }],
    records: { first: { kind: 'text', binding: { kind: 'dom', baseline: '乙', path: [
      { tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'section', index: 0, attributes: { id: 'a' } }, { tag: 'h2', index: 0 },
    ] }, overrides: { geometry: { translateX: 12 } } } } }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ScenePanel />)
  expect(screen.getAllByLabelText('拖动章节「乙」')).toHaveLength(2)
  const [a, child, b] = programSections(input)
  expect(child.chapter).toBeUndefined()
  await act(async () => {
    expect(await reorderProgramChapter(store().courseView, id, a.chapter!, b.chapter!)).toBe(true)
  })
  const item = host.model().project.instances[id]
  expect(item.data).toMatchObject({ html: '<main>' + last + '<hr>' + first + '</main>' })
  expect(item.authoring?.records?.first.binding.path[2].index).toBe(2)
  expect(item.authoring?.records?.first.overrides.geometry?.translateX).toBe(12)
  expect(item.authoring?.programBookmarks).toEqual(project.instances[id].authoring?.programBookmarks)
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(host.model().project.instances[id].authoring?.records?.first.binding.path[2].index).toBe(0)
})

it('reorders only sibling Flow sections, keeping their contents and the other paragraph in place', async () => {
  const chapter = (id: string, childIds: string[]) => ({ id, definitionId: DOCUMENT_BLOCK_DEFINITION.id,
    data: { type: 'section', title: { inlines: [{ type: 'text', text: id }] }, collapsedByDefault: false }, childIds })
  const paragraph = (id: string) => ({ id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData(id))) })
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'guide', revision: 0, title: '导览',
    definitions: { [DOCUMENT_BLOCK_DEFINITION.id]: DOCUMENT_BLOCK_DEFINITION, [TEXT_DEFINITION.id]: TEXT_DEFINITION },
    instances: { intro: chapter('intro', ['note']), note: chapter('note', ['detail']), detail: paragraph('detail'),
      pause: paragraph('pause'), end: chapter('end', ['summary']), summary: paragraph('summary') },
    surfaces: [{ id: 'flow', kind: 'flow', title: '导览', childIds: ['intro', 'pause', 'end'] }],
    global: { underlay: [], overlay: [] }, assets: {} })
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ScenePanel />)
  const pages = buildCourseTreeView(project).pages
  expect(screen.getByLabelText('拖动“intro”')).toBeEnabled()
  expect(planCourseTreeReorder(project, pages, 'intro', 'note')).toBeNull()
  const plan = planCourseTreeReorder(project, pages, 'intro', 'end')
  if (plan?.kind !== 'chapters') throw new Error('Expected a chapter reorder')
  await act(async () => { store().reorderNodes(plan.sectionIds); await store().courseBridge.drain() })
  const moved = host.model().project.instances
  expect(moved.flow.childIds).toEqual(['end', 'pause', 'intro'])
  expect(moved.intro.childIds).toEqual(['note'])
  expect(moved.note.childIds).toEqual(['detail'])
  expect(host.first.read().undoDepth).toBe(1)
})

it('lists matching headings on other pages without probing them and activates only their own program', async () => {
  const project = createBlankProgramProject('甲'), first = project.rootIds[0]
  const section = '<h1 id="intro">同行说明</h1>'
  project.instances[first].data = { html: section }
  project.instances.second = { ...project.instances[first], id: 'second', name: '乙',
    data: { html: section + '<button>继续</button><script>let step=0</script>' } }
  project.rootIds.push('second')
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const doc = host.first.documentId
  const discover = vi.spyOn(await import('../../src/renderer/course/programDiscovery'), 'discoverProgramLocations').mockResolvedValue([])
  const reveal = vi.fn(async () => true)
  const release = registerRuntimeLightEditDocument(doc, {
    revealAuthorLocation: reveal, authorSpots: () => [], subscribeAuthorSpots: () => () => {},
  } as unknown as Parameters<typeof registerRuntimeLightEditDocument>[1], store().courseBridge)
  try {
    render(<ScenePanel />)
    const buttons = () => screen.getAllByRole('button', { name: '同行说明' })
    expect(buttons()).toHaveLength(2)
    expect(discover).not.toHaveBeenCalled()
    fireEvent.click(buttons()[1])
    await waitFor(() => expect(buttons()[1]).toHaveAttribute('aria-current', 'location'))
    expect(store().courseView.rootInstanceId).toBe('second')
    expect(discover).toHaveBeenCalledTimes(1)
    expect(reveal).toHaveBeenCalledWith('second', expect.objectContaining({ elementId: 'intro' }))
    fireEvent.click(buttons()[0])
    await waitFor(() => expect(buttons()[0]).toHaveAttribute('aria-current', 'location'))
    expect(buttons()[1]).not.toHaveAttribute('aria-current')
    expect(store().courseView.rootInstanceId).toBe(first)
    expect(reveal).toHaveBeenLastCalledWith(first, expect.objectContaining({ elementId: 'intro' }))
    expect(host.first.read().undoDepth).toBe(0)
  } finally { release(); discover.mockRestore() }
})

it('distinguishes matching headings in same-name programs on one page and follows the active instance', async () => {
  const project = createBlankProgramProject('导览'), first = project.rootIds[0]
  const root = project.instances[first]
  root.name = '导览'
  root.data = { html: '<h1 id="intro">同行说明</h1>' }
  project.instances.second = { ...root, id: 'second', frame: { width: 400, height: 280, transform: [1,0,0,1,100,80] } }
  root.childIds = ['second']
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const reveal = vi.fn(async () => true)
  const release = registerRuntimeLightEditDocument(host.first.documentId, {
    revealAuthorLocation: reveal, authorSpots: () => [], subscribeAuthorSpots: () => () => {},
  } as unknown as Parameters<typeof registerRuntimeLightEditDocument>[1], store().courseBridge)
  try {
    render(<><ScenePanel /><BottomSceneNavigator documentId={host.first.documentId} /></>)
    const buttons = screen.getAllByRole('button', { name: '同行说明' })
    expect(buttons).toHaveLength(2)
    for (const index of [1, 0, 1]) {
      fireEvent.click(buttons[index])
      await waitFor(() => expect(buttons[index]).toHaveAttribute('aria-current', 'location'))
      expect(buttons[1 - index]).not.toHaveAttribute('aria-current')
      expect(reveal).toHaveBeenLastCalledWith(index ? 'second' : first, expect.objectContaining({ elementId: 'intro' }))
    }
    for (const index of [0, 1]) {
      const name = '程序 ' + (index + 1) + ' · 导览'
      expect(screen.getByLabelText(name + ' · 程序目录')).toContainElement(buttons[index])
      expect(screen.getByRole('group', { name })).toHaveTextContent(name)
    }
    expect(host.first.read().undoDepth).toBe(0)
  } finally { release() }
})

it('opens a guarded route preview in the named sibling from a text selection without dispatching its actions', async () => {
  const project = createBlankProgramProject('主程序'), root = project.instances[project.rootIds[0]]
  const input = html.replace('<main></main>', '<main></main><form><button>提交</button></form>')
  root.data = { html: input }
  project.instances.other = { ...root, id: 'other', name: '另一程序',
    frame: { width: 400, height: 280, transform: [1,0,0,1,100,80] } }
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.note = { id: 'note', definitionId: TEXT_DEFINITION.id,
    data: JSON.parse(JSON.stringify(createTextComponentData('正文'))), frame: { width: 80, height: 30, transform: [1,0,0,1,0,0] } }
  root.childIds = ['other', 'note']
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const doc = host.first.documentId
  const reveal = vi.fn(async () => true)
  const release = registerRuntimeLightEditDocument(doc, {
    revealAuthorLocation: reveal, authorSpots: () => [], subscribeAuthorSpots: () => () => {},
  } as unknown as Parameters<typeof registerRuntimeLightEditDocument>[1], store().courseBridge)
  try {
    store().courseBridge.selectInstances(doc, ['note'])
    render(<><ScenePanel /><BottomSceneNavigator documentId={doc} /></>)
    const directory = await screen.findByLabelText('另一程序 · 程序目录')
    expect(screen.getAllByLabelText('展开程序位置')).toHaveLength(2)
    expect(store().courseView.selectedInstanceId).toBe('note')
    expect(reveal).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(within(directory).getByRole('button', { name: /展厅.*仅预览/ }))
      await store().courseBridge.drain()
    })
    expect(reveal).toHaveBeenCalledWith('other', { route: expect.objectContaining({ id: 'route:c' }) })
    expect(store().courseView.selectedInstanceId).toBe('other')
    expect(host.first.read().undoDepth).toBe(0)
  } finally { cleanup(); release() }
})

it('edits a direct guard and independently chosen feedback literals in a single undo step', async () => {
  const guarded = html.replace('if (passengers < 3) return', 'if (!ready()) return').replace('</script>', [
    'function ready(){',
    "if (!Number.isInteger(passengers) || passengers < 1) { note.textContent='请填人数，至少3人'; return false }",
    'if (passengers < 3) { note.textContent = `至少3人，还差${3-passengers}人`; return false }',
    'return true }',
    'function similar(){ if(passengers < 3) return false }',
    '</script>',
  ].join('\n'))
  const { host, source } = await setup(guarded)
  const fields = source().routes!.conditions
  expect(fields).toHaveLength(1)
  expect(fields[0].label).toContain('ready')
  const set = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  set(/^判断条件 · ready/, '5')
  expect(screen.getByLabelText(/^反馈算式 /)).toHaveValue(3)
  set(/^反馈 · /, '第3组请填人数，至少5人')
  fireEvent.click(screen.getByRole('button', { name: '将 2 个反馈字段中的 3 预填为 5' }))
  expect(screen.getByLabelText(/^反馈算式 /)).toHaveValue(5)
  expect(screen.getByLabelText(/^反馈文字 1/)).toHaveValue('至少5人，还差')
  set(/^判断条件 · ready/, '3')
  fireEvent.click(screen.getByRole('button', { name: '将 2 个预填反馈更新为 3' }))
  expect(screen.getByLabelText(/^反馈算式 /)).toHaveValue(3)
  set(/^判断条件 · ready/, '5')
  fireEvent.click(screen.getByRole('button', { name: '将 2 个反馈字段中的 3 预填为 5' }))
  set(/^判断条件 · ready/, '6')
  fireEvent.click(screen.getByRole('button', { name: '将 2 个预填反馈更新为 6' }))
  expect(screen.getByLabelText(/^反馈 · /)).toHaveValue('第3组请填人数，至少5人')
  expect(screen.getByLabelText(/^反馈算式 /)).toHaveValue(6)
  expect(screen.getByLabelText(/^反馈文字 1/)).toHaveValue('至少6人，还差')
  set(/^反馈 · /, '第3组请填人数，至少6人')
  expect(source().html).toBe(guarded)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用' })) })
  expect(source().html).toContain('if (passengers < 6)')
  expect(source().html).toContain('第3组请填人数，至少6人')
  expect(source().html).toContain('`至少6人，还差${6-passengers}人`')
  expect(source().html).toContain('function similar(){ if(passengers < 3) return false }')
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(source().html).toBe(guarded)
})
