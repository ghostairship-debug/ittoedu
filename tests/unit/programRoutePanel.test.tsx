// @vitest-environment node
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { applyProgramRouteEdit, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { editProgramStructure, inspectProgramStructure } from '../../src/shared/html/programStructure'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { launchTestChromium } from '../helpers/launchTestChromium'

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

function project(source: string, modules: Record<string, string> = {}) {
  const files = Object.fromEntries(Object.entries({ 'entry.html': source, ...modules }).map(([path, text]) => [path, Buffer.from(text)]))
  return new ProjectEditSession(modelToProjectData(createGlxModel({ title: '行程', entry: 'entry.html', files })))
}

it('reorders the standalone source while preserving a real nested frame and its independent script', () => {
  const frame = '<iframe srcdoc="&lt;p&gt;午场&lt;/p&gt;&lt;script&gt;window.day=2&lt;/script&gt;"></iframe>'
  const source = html + frame
  const original = new HtmlSourceAnalysis(source)
  expect(original.program.routes?.pages.map(p => p.title)).toEqual(['入口', '售票处', '展厅'])
  expect(original.program.lists).toEqual([])
  const next = editProgramStructure(source, { kind: 'order', ids: ['a', 'c', 'b'] })!
  const reopened = new HtmlSourceAnalysis(next)
  expect(reopened.program.routes?.pages.map(p => p.title)).toEqual(['入口', '展厅', '售票处'])
  expect(reopened.authoring.source).toBe(next)
  expect(next).toContain(frame)
  expect(replayScriptBytes(next)).toBe(0)
})

it('limits preview selection to the declared classic setter and leaves guards, reader builds and module scopes alone', async () => {
  const guarded = html
  expect(inspectProgramRoutes(guarded)?.previewFunction).toBe('move')
  const code = html.split('<script>')[1]!.split('</script>')[0]!
  expect(inspectProgramRoutes(code, 'module')?.previewFunction).toBeUndefined()
  expect(inspectProgramRoutes('<script>(()=>{' + code + '})()</script>')?.previewFunction).toBeUndefined()
  expect(inspectProgramRoutes(html.replace('move(active+1)', 'move(2)'))?.previewFunction).toBeUndefined()
  const data = project(guarded).snapshot()
  const render = (editing: boolean) => renderGlxSource(data, 'entry.html', {
    editing, mediaUrl: path => path, renderOffice: async () => '',
  })
  expect(await render(false)).not.toContain('glx.edit.page')
  const { window } = new JSDOM(await render(true), { runScripts: 'dangerously' })
  try {
    const go = (index: number, trusted = true) => window.dispatchEvent(new window.MessageEvent('message', {
      source: trusted ? window.parent : null, data: { type: 'glx.edit.page', index, setter: 'tickets' },
    }))
    const caption = () => window.document.querySelector('main')?.textContent
    go(1)
    expect(caption()).toBe('')
    window.eval('passengers=4')
    go(1, false)
    go(-1)
    go(.5)
    go(3)
    expect(caption()).toBe('')
    go(2)
    expect(caption()).toBe('展厅')
    window.eval('tickets()')
    expect(caption()).toBe('售票处')
  } finally { window.close() }
})

it('keeps a parallel lookup, a fixed page link and an unrelated price associated with their original roles', () => {
  const input = `<script>
    const cards=[{id:'a', title:'1+1'}, {id:'b', title:'2+2'}, {id:'c', title:'3+3'}]
    const values=[2,4,6], prices=[10,20,30]
    let at=0
    function read(){return [cards[at].title,values[at],prices[1]]}
    function next(){at++;return read()}
    function second(){at=1;return read()}
  </script>`
  const session = project(input)
  const data = session.snapshot()
  const changed = editProgramStructure(input, { kind: 'order', ids: ['a', 'c', 'b'] })!
  data.files['entry.html'] = changed
  session.commit(data, session.revision)
  const play = Function(changed.split('<script>')[1]!.split('</script>')[0] + '\nreturn {next,second}')()
  expect([play.next(), play.second()]).toEqual([['3+3', 6, 20], ['2+2', 4, 20]])
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files['entry.html']).toBe(input)
})

it('edits typed fields in the selected module and preserves other modules and their host page', () => {
  const entry = '<script type="module" src="./catalog.js"></script>'
  const code = `const rows=[{id:'a',title:'纸',price:6,inStock:false},{id:'b',title:'笔',price:6,inStock:false}]
    let i=0
    const current=()=>rows[i], step=()=>{i=(i+1)%rows.length}`
  const session = project(entry, { 'catalog.js': code, 'unused.js': code })
  const data = session.snapshot()
  const priced = editProgramStructure(code, { kind: 'field', id: 'b', key: 'price', value: 7.5 }, 'module')!
  data.files['catalog.js'] = editProgramStructure(priced, { kind: 'field', id: 'b', key: 'inStock', value: true }, 'module')!
  session.commit(data, session.revision)
  expect(session.snapshot().files).toMatchObject({ 'entry.html': entry, 'unused.js': code,
    'catalog.js': code.replace("title:'笔',price:6,inStock:false", "title:'笔',price:7.5,inStock:true") })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files['catalog.js']).toBe(code)
})

it('uses the actual host HTML to distinguish the delegated Jump control from the Answer in a second container', () => {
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
  const structure = inspectProgramStructure(code, 'module', entry)
  expect(structure.routes?.fixed.map(item => item.title)).toEqual(['A · Jump'])
  const edit = { kind: 'fixed' as const, key: structure.routes!.fixed[0]!.key, target: 'first' }
  const revised = editProgramStructure(code, edit, 'module', entry)
  expect(revised).toBe(code.replace("part(1,'Jump')", "part(0,'Jump')"))
})

it('moves only the chosen namesake and its opt-in canvas hit range in one undo step', () => {
  const entry = '<canvas></canvas><script type="module" src="./map.js"></script>'
  const code = `const pins=[{id:1,name:'入口',x:40,y:60},{id:2,name:'入口',x:130,y:60}]
    const bounds=[{id:2,x:120,y:50},{id:1,x:30,y:50}]
    const c=document.querySelector('canvas'),ctx=c.getContext('2d')
    for(const pin of pins) ctx.fillRect(pin.x,pin.y,36,36)
    c.onclick=q=>bounds.find(b=>q.x>=b.x&&q.x<b.x+56&&q.y>=b.y&&q.y<b.y+56)`
  const session = project(entry, { 'map.js': code, 'unused.js': code })
  const data = session.snapshot()
  const list = inspectProgramStructure(code, 'module').lists.find(group => group.name === 'pins')!
  const chosen = list.rows.find(row => row.id === 'id:2')!
  const area = chosen.fields.find(f => f.key === 'x')!.area!
  expect(area).toMatchObject({ name: 'bounds', origin: 120 })
  const edit = { kind: 'field' as const, group: list.key, id: chosen.id, key: 'x', value: 84 }
  const moved = code.replace('x:130', 'x:84')
  expect(editProgramStructure(code, edit, 'module')).toBe(moved)
  data.files['map.js'] = editProgramStructure(code, { ...edit, moveArea: area.group }, 'module')!
  session.commit(data, session.revision)
  expect(session.snapshot().files).toMatchObject({ 'entry.html': entry, 'unused.js': code,
    'map.js': moved.replace('x:120', 'x:74') })
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files['map.js']).toBe(code)
})

it('distinguishes namesakes by their data keys after reordering a module', () => {
  const code = `const pins=[{id:'west',name:'入口',x:30},{id:'east',name:'入口',x:150}]
    pins.forEach(pin=>console.log(pin.x))`
  const model = inspectProgramStructure(code, 'module').lists[0]!
  const reordered = editProgramStructure(code, { kind: 'order', group: model.key,
    ids: model.rows.map(row => row.id).reverse() }, 'module')!
  const row = inspectProgramStructure(reordered, 'module').lists[0]!.rows[0]!
  expect(row.id).toBe('id:"east"')
  expect(row.fields.find(f => f.key === 'x')?.value).toBe(150)
})

it('preserves incoming links on copy and requires an explicit replacement target on deletion', () => {
  const copied = applyProgramRouteEdit(html, { kind: 'duplicate', id: 'b', title: '复查' })!
  const routes = inspectProgramRoutes(copied)!
  expect(routes.pages.map(p => p.title)).toEqual(['入口', '售票处', '复查', '展厅'])
  expect(routes.fixed[0]?.target).toBe('b')
  expect(applyProgramRouteEdit(copied, { kind: 'delete', id: 'b' })).toBeUndefined()
  const next = applyProgramRouteEdit(copied, { kind: 'delete', id: 'b', redirect: 'b-copy' })!
  expect(inspectProgramRoutes(next)?.fixed[0]?.target).toBe('b-copy')
  expect(next).toContain('tickets(){ move(1) }')
})

it('reorders entire HTML sections while retaining nested content, native positioning and the opening state', () => {
  const script = '<script>const pages=document.querySelectorAll("section");let pos=0;' +
    'function play(i){pages[pos].classList.remove("active");pos=i;pages[pos].classList.add("active")}' +
    'function next(){play(pos+1)}</script>'
  const first = '<section class="active" id="a"><h2 style="translate:12px">同名</h2><strong>甲</strong></section>'
  const last = '<section id="b"><h2>同名</h2><strong>乙</strong></section>'
  const source = '<main>' + first + '<hr>' + last + '</main>' + script
  const routes = inspectProgramRoutes(source)!
  expect(routes.previewFunction).toBe('play')
  const next = applyProgramRouteEdit(source, { kind: 'order', ids: routes.pages.map(p => p.id).reverse() })!
  const { window } = new JSDOM(next, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('main > section.active strong')?.textContent).toBe('乙')
    expect(window.document.querySelector('hr + section')?.id).toBe('a')
    expect(window.document.querySelector('#a h2')?.getAttribute('style')).toBe('translate:12px')
    window.eval('next()')
    expect(window.document.querySelector('section.active strong')?.textContent).toBe('甲')
  } finally { window.close() }
})

it('keeps derived calculations live while editing a reordered source row', () => {
  const input = `<main></main><script>
    const trips=[{name:'湖畔',capacity:14,booked:8},{name:'林间',capacity:16,booked:6}]
      .map(t=>({...t,left:t.capacity-t.booked}))
    document.querySelector('main').textContent=trips.map(t=>t.name+t.left).join('/')
  </script>`
  const { routes, lists } = inspectProgramStructure(input)
  expect(routes).toBeUndefined()
  const group = lists[0]!
  const reordered = editProgramStructure(input, { kind: 'order', group: group.key, ids: group.rows.map(row => row.id).reverse() })!
  const current = inspectProgramStructure(reordered).lists[0]!
  expect(current.rows.map(row => row.title)).toEqual(['林间', '湖畔'])
  const revised = editProgramStructure(reordered, { kind: 'field', group: current.key,
    id: current.rows[1]!.id, key: 'capacity', value: 17 })!
  expect(revised).toContain('left:t.capacity-t.booked')
  const { window } = new JSDOM(revised, { runScripts: 'dangerously' })
  try { expect(window.document.querySelector('main')?.textContent).toBe('林间10/湖畔9') }
  finally { window.close() }
})

it('changes the source of a shared field without overwriting the row-specific override', () => {
  const input = `<script>
    const common={price:25}
    const trips=[{name:'东岸',...common},{name:'西岸',...common,price:30}]
    document.body.textContent=trips.map(t=>t.name+t.price).join('/')
  </script>`
  const list = inspectProgramStructure(input).lists[0]!
  expect(list.rows[0]!.fields.find(f => f.key === 'price')?.source).toBe('common.price')
  const revised = editProgramStructure(input, { kind: 'field', group: list.key,
    id: list.rows[0]!.id, key: 'price', value: 28 })!
  expect(revised).toContain('common={price:28}')
  expect(revised).toContain("name:'西岸',...common,price:30")
})

it('changes the route guard and chosen feedback without replacing a lookalike condition', () => {
  const guarded = html.replace('if (passengers < 3) return', 'if (!ready()) return').replace('</script>', [
    'function ready(){',
    "if (!Number.isInteger(passengers) || passengers < 1) { note.textContent='请填人数，至少3人'; return false }",
    'if (passengers < 3) { note.textContent = `至少3人，还差${3-passengers}人`; return false }',
    'return true }',
    'function similar(){ if(passengers < 3) return false }',
    '</script>',
  ].join('\n'))
  const conditions = inspectProgramRoutes(guarded)!.conditions
  expect(conditions).toHaveLength(1)
  const condition = conditions[0]!
  expect(condition.label).toContain('ready')
  const feedback = condition.feedback!.map(({ key, value }) => ({
    key, value: typeof value === 'number' ? 6 : value.replace('至少3人', '至少6人'),
  }))
  const revised = applyProgramRouteEdit(guarded, { kind: 'condition', key: condition.key, value: 6, feedback })!
  expect(revised).toContain('if (passengers < 6)')
  expect(revised).toContain('请填人数，至少6人')
  expect(revised).toContain('`至少6人，还差${6-passengers}人`')
  expect(revised).toContain('function similar(){ if(passengers < 3) return false }')
})

const editor = `
  import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
  function Editor() {
    const [view, setView] = useState(window.initial)
    window.openRevision = setView
    return <GlxSourceEditor {...view} onClose={()=>{}} onDirtyChange={()=>{}}
      onCommit={async (source, revision) => setView(await window.commit(source, revision))}/>
  }
  createRoot(document.querySelector('main')).render(<Editor/>)
`

// Drive the shipped panel and its sandbox with actual editor-mode GLX pages.
// The host callback is the normal revision-checked project transaction.
it('previews, reorders, edits and undoes real inner pages while retaining an input across a concurrent document change', async () => {
  const source = html.replace('passengers=0', 'passengers=4').replace('</script>', 'move(0)\n</script>')
  const session = project(source)
  const current = () => session.snapshot().files['entry.html'] as string
  const views = new Map<string, string>()
  async function view() {
    const revision = session.revision
    const previewUrl = 'https://glx.invalid/page/' + revision
    const result = await renderGlxSource(session.snapshot(), 'entry.html', {
      editing: true, mediaUrl: path => path, renderOffice: async () => '',
    })
    views.set(previewUrl, result)
    return { source: current(), path: 'entry.html', revision, previewUrl }
  }
  const bundle = await build({ stdin: { contents: editor, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, offline: true })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(3500)
    await page.exposeFunction('commit', async (next: string, revision: number) => {
      const data = session.snapshot()
      data.files['entry.html'] = next
      session.commit(data, revision)
      return view()
    })
    await page.route('**/*', route => {
      const body = views.get(route.request().url())
      return body ? route.fulfill({ body, contentType: 'text/html; charset=utf-8' }) : route.abort()
    })
    await page.setContent('<style>main{height:96vh}</style><main></main>')
    await page.evaluate(initial => { Object.assign(window, { initial }) }, await view())
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const selector = page.getByLabel('选择程序内页'), code = page.getByLabel('原件源码')
    const show = async (title: string) => {
      // A just-reordered page already had this title in the previous frame.
      // Wait for the new revision before checking its visible page.
      const url = 'https://glx.invalid/page/' + session.revision
      await expect.poll(() => !!page.frame({ url }), { timeout: 3500 }).toBe(true)
      await page.frame({ url })!.getByText(title, { exact: true }).waitFor()
    }
    const order = () => inspectProgramRoutes(current())!.pages.map(p => p.id)
    const openRevision = async () => page.evaluate(view => Reflect.get(window, 'openRevision')(view), await view())
    await show('入口')
    expect(await selector.locator('option').allTextContents()).toEqual(['1 · 入口', '2 · 售票处', '3 · 展厅'])
    await selector.selectOption('1')
    await show('售票处')
    expect(session.undoDepth).toBe(0)
    await page.getByLabel('下移内页').click()
    await expect.poll(order).toEqual(['a', 'c', 'b'])
    await expect.poll(() => selector.inputValue()).toBe('2')
    await show('售票处')
    expect(current()).toContain('tickets(){ move(2) }')
    expect(session.undoDepth).toBe(1)
    expect(replayScriptBytes(current())).toBe(0)
    await selector.selectOption('1')
    await show('展厅')
    await page.getByLabel('移至内页位置').selectOption('0')
    await expect.poll(order).toEqual(['c', 'a', 'b'])
    await expect.poll(() => selector.inputValue()).toBe('0')
    await show('展厅')
    expect(session.undoDepth).toBe(2)
    expect(session.undo()).toBe(true)
    await openRevision()
    await expect.poll(() => code.inputValue()).toBe(current())
    await show('入口')
    await selector.selectOption('2')
    await show('售票处')
    const next = current().replace('售票处', '取票台')
    await code.fill(next)
    expect(await selector.isDisabled()).toBe(true)
    await page.getByRole('button', { name: '应用修改' }).click()
    await expect.poll(current).toBe(next)
    await show('取票台')
    expect(session.undoDepth).toBe(2)
    const pending = current().replace('取票台', '临时建议')
    await code.fill(pending)
    const data = session.snapshot()
    data.files['entry.html'] = current().replace('取票台', '手改标题')
    session.commit(data, session.revision)
    await openRevision()
    await page.getByRole('alert').waitFor()
    expect(await code.inputValue()).toBe(pending)
    expect(await page.getByRole('button', { name: '应用修改' }).isDisabled()).toBe(true)
    await page.getByRole('button', { name: '还原输入' }).click()
    await expect.poll(() => code.inputValue()).toBe(current())
    expect(current()).toContain('手改标题')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
