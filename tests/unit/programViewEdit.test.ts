import { expect, it } from 'vitest'
import { applyProgramRouteEdit, applyProgramRouteEdits, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { inspectProgramStructure } from '../../src/shared/html/programStructure'
import { liveStyleAddress, liveStyles, readHtmlTextOverrides, writeHtmlTextOverrides, writeLiveStyle } from '../../src/shared/html/liveEdit'

const story = `const state = { pos:0, points:0, flag:false, solved:[], unlocked:[] }
const names = ['海边','山里','雪地'], colors = ['blue','red','red']
const canvas={}, nav={}, end={}, views=[]
views[0] = () => "water" + state.points
const msg = 'trees'
views[1] = () => msg + state.flag + state.points + state.unlocked.includes(1)
views[2] = () => "snow"
function draw() {
  canvas.innerHTML = views[state.pos]()
  nav.innerHTML = names.map((text,j)=>text+(j===state.pos?colors[j]:'')+state.solved.includes(j)).join('|')
  end.disabled = state.pos===2
  canvas.progress = (state.pos+1)/3
  canvas.badge = \`\${state.pos+1}/3\`
}
function show(k){state.pos=Math.min(2,Math.max(k,0));draw()}
function next(){if(state.pos < 2)show(state.pos+1)}
function solve(n){if(!state.solved.includes(n))state.solved.push(n)}
function answer(){state.flag=true;state.points++;state.unlocked.push(state.pos);solve(1);draw()}
const first=()=>solve(0), final=()=>solve(2)
draw()`

function execute(src:string) {
  return Function(src + '\nreturn {canvas, nav, end, next, answer, show, state}')()
}
function ids(src:string) {
  return inspectProgramRoutes(src,'module')!.pages.map(p => p.id)
}

it('keeps local text and styles with their view and leaves a separate score unchanged', () => {
  const target = { selector: '.caption', guard: { view: { selector: '#page', text: '02 / 3' } } }
  const source = '<body><nav id="page"></nav><script>' +
    story.replace('canvas.badge = `${state.pos+1}/3`',
      'document.getElementById("page").textContent = `${String(state.pos+1).padStart(2,"0")} / 3`') +
    '</script></body>'
  const withText = writeHtmlTextOverrides(source, [
    { ...target, index: 0, before: 'test', after: 'edit' },
    { ...target, index: 1, before: 'each', after: 'all', guard: { view: { selector: '#score', text: '02 / 3' } } },
  ])
  const html = writeLiveStyle(withText, target, { color: 'red' })
  const keys = (s: string) => inspectProgramRoutes(s)!.pages.map(p => p.id)
  const copy = applyProgramRouteEdit(html, { kind: 'duplicate', id: keys(html)[1] })!
  const [a,b,c,d] = keys(copy)
  const moved = applyProgramRouteEdit(copy, { kind: 'order', ids: [b,a,d,c] })!
  const guards = (s: string) => readHtmlTextOverrides(s).map(row => row.guard)
  expect(guards(moved)).toEqual([{view:{selector:'#page', text:'01 / 4'}}, {view:{selector:'#page', text:'04 / 4'}},
    {view:{selector:'#score', text:'02 / 3'}}])
  expect([...liveStyles(moved).keys()].map(key => liveStyleAddress(key).guard)).toEqual(guards(moved).slice(0,2))
  const after = applyProgramRouteEdit(moved, { kind: 'delete', id: keys(moved)[0] })!
  expect(guards(after)).toEqual([{view:{selector:'#page',text:'03 / 3'}},{view:{selector:'#score',text:'02 / 3'}}])
})

it('moves and copies scattered view functions with parallel metadata, bounds and independently editable personal answers', () => {
  const copy = applyProgramRouteEdit(story,{kind:'duplicate',id:ids(story)[1]},'module')!
  const [a,b,c,d] = ids(copy)
  const move = applyProgramRouteEdits(copy,[{kind:'order',ids:[a,d,b,c]},
    {kind:'field',id:c,key:'label',value:'山谷'}],'module')!
  const app = execute(move)
  expect(app.canvas).toMatchObject({innerHTML:'water0',badge:'1/4', progress:0.25})
  app.next()
  expect(app.canvas.innerHTML).toBe('snow')
  app.next()
  app.answer()
  expect(app.canvas.innerHTML).toBe('treestrue1true')
  app.next()
  expect(app.end.disabled).toBe(true)
  expect(app.canvas.innerHTML).toBe('treesfalse1false')
  expect(app.nav.innerHTML).toBe('海边false|雪地false|山里true|山谷redfalse')
  app.answer()
  expect(app.state.solved).toEqual([2,3])
  app.show(2)
  expect(app.canvas.innerHTML).toBe('treestrue2true')
  const three = applyProgramRouteEdit(move,{kind:'delete',id:ids(move)[2]},'module')!
  const again = execute(three)
  again.show(8)
  expect(again.canvas.badge).toBe('3/3')
  again.answer()
  expect(again.canvas.innerHTML).toBe('treestrue1true')
})

it('keeps explicit destinations with their renderer, redirects incoming jumps, and leaves unknown jumps alone', () => {
  const src = story + '\nfunction shortcut(){show(1)}'
  const [a,b,c] = ids(src)
  const move = applyProgramRouteEdit(src,{kind:'order',ids:[c,a,b]},'module')!
  expect(move).toContain('function shortcut(){show(2)}')
  expect(applyProgramRouteEdit(src,{kind:'delete',id:b},'module')).toBeUndefined()
  expect(applyProgramRouteEdit(src,{kind:'delete',id:b,redirect:c},'module')).toContain('function shortcut(){show(1)}')
  const opaque = story + '\nfunction jump(){show(other())}'
  expect(inspectProgramRoutes(opaque,'module')?.orderIssue).toBeTruthy()
  expect(applyProgramRouteEdit(opaque,{kind:'order',ids:ids(opaque).reverse()},'module')).toBeUndefined()
})

it('keeps answers written through a key and a renderer helper isolated after a copy, move and delete', () => {
  const src = `const state={step:0, filters:{}, answers:{}}, host={}
    function read(){return state.filters.on}
    const show=[()=>read()&&state.answers.a,()=>0], menu=['甲','乙']
    function go(k){state.step=k;host.innerHTML=show[state.step]();host.nav=menu.map((v,i)=>i===state.step?v:'')}
    function next(){go(state.step+1)}
    function answer(key,n){state.filters.on=true;state[key].a=n}`
  const copy = applyProgramRouteEdit(src,{ kind:'duplicate',id:ids(src)[0] },'module')!
  const [a,b,c] = ids(copy)
  const move = applyProgramRouteEdit(copy,{ kind:'order',ids:[c,a,b] },'module')!
  const after = applyProgramRouteEdit(move,{ kind:'delete',id:ids(move)[0] },'module')!
  const { go,answer,host } = Function(after + '\nreturn {go,answer,host}')()
  go(0)
  answer('answers',3)
  go(1)
  expect(host.innerHTML).toBeUndefined()
  answer('answers',7)
  go(0)
  expect(host.innerHTML).toBe(3)
  go(1)
  expect(host.innerHTML).toBe(7)
})

it('preserves single-page duplication and scrolls grouped menus to the first surviving member', () => {
  const src = `const cards=[()=>"a",()=>"b",()=>"c"], names=["A","B","C"]
  const chapters=["I","II"], tags=[0,1,0], jumps=[0,1], host={}
  let pos=0
  function go(i){pos=i;draw()}
  function draw(){
    host.innerHTML=cards[pos]()
    host.labels=names.map((name,i)=>name+(i===pos)).join()
    host.menu=chapters.map((name,i)=>name+(i===tags[pos])).join()
  }
  function jump(i){go(jumps[i])}
  function next(){go(pos+1)}
  draw()`
  const two = applyProgramRouteEdit(src,{kind:'delete',id:ids(src)[1]},'module')!
  const ui = Function(two + '\nreturn {host,jump,next}')()
  expect(ui.host.menu).toBe('Itrue')
  ui.next()
  expect(ui.host.innerHTML).toBe('c')
  ui.jump(0)
  expect(ui.host.innerHTML).toBe('a')
  const single = applyProgramRouteEdit(two,{kind:'delete',id:ids(two)[1]},'module')!
  expect(ids(single)).toHaveLength(1)
  expect(applyProgramRouteEdit(single,{kind:'delete',id:ids(single)[0]},'module')).toBeUndefined()
  const copy = applyProgramRouteEdit(single,{kind:'duplicate',id:ids(single)[0]},'module')!
  expect(ids(copy)).toHaveLength(2)
})

it('updates an HTML event target at the decoded source offset and preserves its other operations', () => {
  const html = '<button onclick="this.value=&quot;visited&quot;;show(2)">go</button><script>' + story + '</script>'
  const pages = inspectProgramRoutes(html)!.pages
  const move = applyProgramRouteEdit(html,{ kind:'order', ids:pages.map(p => p.id).reverse() })!
  expect(move).toContain('onclick="this.value=&quot;visited&quot;;show(0)"')
})

it('writes a shared title and lookup key once and preserves distinct answers across copies', () => {
  const src = `const steps=[{name:'石桥'},{name:'石桥 副本'},{name:'沙滩'}], answers=new Map()
    let pos=0
    function open(k){pos=(k+steps.length)%steps.length}
    function next(){open(pos+1)}
    function direct(){open(steps.findIndex(s=>s.name==='石桥'))}
    function save(n){answers.set(steps[pos].name,n)}`
  const duplicate = { kind:'duplicate', id:'石桥' } as const
  const copy = applyProgramRouteEdit(src,duplicate,'module')!
  expect(ids(copy)).toEqual(['石桥','石桥 副本 2','石桥 副本','沙滩'])
  expect(applyProgramRouteEdit(src,{ ...duplicate, title:'沙滩' },'module')).toBeUndefined()
  const ui = Function(copy + '\nreturn {save,answers,next}')()
  ui.save(1)
  ui.next()
  ui.save(2)
  expect([...ui.answers]).toEqual([['石桥',1],['石桥 副本 2',2]])
  expect(applyProgramRouteEdit(copy,{kind:'delete',id:'石桥'},'module')).toBeUndefined()
  const after = applyProgramRouteEdit(copy,{kind:'delete',id:'石桥',redirect:'沙滩'},'module')!
  expect(inspectProgramRoutes(after,'module')?.fixed[0].target).toBe('沙滩')
})

it('keeps a one-way cycle of anonymous settings in the editable data rather than projecting it as pages', () => {
  const data = `const choices=[{name:'Fog',n:2},{name:'Snow',n:7}]
    let level=0
    function change(){level=(level+1)%choices.length}
    function paint(){const selected=choices[level];return selected.n}`
  const menu = inspectProgramStructure(data,'module')
  expect(menu.routes).toBeUndefined()
  expect(menu.lists.some(x=>x.name==='choices')).toBe(true)
  const render = data.replace('return selected.n','return present(selected)')
  expect(inspectProgramRoutes(render,'module')?.pages).toHaveLength(2)
})
