import { expect, it } from 'vitest'
import { applyProgramRouteEdit, applyProgramRouteEdits, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { inspectProgramStructure } from '../../src/shared/html/programStructure'

const source = '<button id="back">查看乙</button><script>' + [
  "const stops = [{key:'a',title:'同名',feedback:'等待'}, {key:'b',title:'同名',feedback:'等待'}, {key:'c',title:'丙'}]",
  'let at = 0, count = 0, score = 1',
  'function show(to){ if(to===1 && score<2) return; at=to; count++ }',
  'const view = () => stops[at]',
  'const check = at => at === 1',
  'const next = () => show(at+1)',
  'const jump = () => show(1)',
  'const home = () => show(0)',
  'const scoreTo = v => score=v',
  'const visits = () => count',
  'const b = () => stops[1].title',
].join('\n') + '</script>'

function play(html: string) {
  const body = html.split('<script>')[1].split('</script>')[0]
  return Function(body + '\nreturn {view,next,jump,home,scoreTo,visits,b,check}')()
}

it('reads the accessible name of a fixed navigation button from its element ID', () => {
  const page = source
    .replace('<button id="back">', '<span id="caption">Review</span><button id="back" aria-labelledby="caption">')
    .replace('</script>', '\ndocument.getElementById("back").onclick=()=>show(1)</script>')
  const action = inspectProgramRoutes(page)?.fixed.find(item => item.title === 'Review')
  expect(action).toMatchObject({ target: 'b', label: 'Review · show(1)' })
})

it('keeps typed page fields with their record through a reorder and a later edit in the same module', () => {
  const code = `const items=[{id:'a',title:'同名',起点:-3,visible:false,单位:'米',total:base},
      {id:'b',title:'同名',起点:-3,visible:false,单位:'米',total:base}]
    let at=0
    const current=()=>items[at], next=()=>{at=(at+1)%items.length}`
  const { routes, lists } = inspectProgramStructure(code, 'module')
  expect(lists).toHaveLength(0)
  expect(routes?.pages[0].fields).toEqual([
    { key: 'title', value: '同名' }, { key: '起点', value: -3 }, { key: 'visible', value: false }, { key: '单位', value: '米' },
  ])
  const edit = { kind: 'field', id: 'a', key: '起点', value: 0 } as const
  expect(applyProgramRouteEdit(code, { ...edit, value: '0' }, 'module')).toBeUndefined()
  expect(applyProgramRouteEdit(code, { ...edit, value: Infinity }, 'module')).toBeUndefined()
  expect(applyProgramRouteEdit(code, { ...edit, key: 'id', value: 'c' }, 'module')).toBeUndefined()
  const reordered = applyProgramRouteEdits(code, [edit, { kind: 'order', ids: ['b', 'a'] }], 'module')!
  const result = applyProgramRouteEdit(reordered, { ...edit, key: 'visible', value: true }, 'module')!
  const ui = Function('base', result + ';return {current,next}')(12)
  expect(ui.current()).toMatchObject({ id: 'b', 起点: -3, visible: false, total: 12 })
  ui.next()
  expect(ui.current()).toMatchObject({ id: 'a', 起点: 0, visible: true, total: 12 })
})

it('changes the running program, keeping fixed links, guards, shadowed names and input intact', () => {
  const html = applyProgramRouteEdit(source, { kind: 'order', ids: ['a', 'c', 'b'] })!
  const ui = play(html)
  ui.next()
  expect(ui.view().key).toBe('c')
  ui.jump()
  expect(ui.visits()).toBe(1)
  ui.scoreTo(2)
  ui.jump()
  expect([ui.view().key, ui.b(), ui.visits(), ui.check(1)]).toEqual(['b', '同名', 2, true])
  ui.home()
  ui.jump()
  expect([ui.view().key, ui.visits()]).toEqual(['b', 4])
})

it('translates separate lookups once, even when the page or cursor is captured and reordered again', () => {
  const program = `<script>
    const rows=[{id:"a",x:1},{id:"b",x:2},{id:"c",x:3}]
    const alias=rows, projected=rows.map(row=>row.x), data=[1,2,3]
    let index=0
    function next(){index++}
    function view(){
      const here=index
      return [rows[index].x,alias[index].x,projected[index],data[here],data[1]]
    }
  </script>`
  let result=program
  for (const [ids, expected] of [[['a','c','b'],3], [['c','a','b'],1], [['a','b','c'],2]] as const) {
    result = applyProgramRouteEdit(result, { kind: 'order', ids: [...ids] })!
    const ui = Function(result.split('<script>')[1].split('</script>')[0] + '\nreturn {view,next}')()
    ui.next()
    expect(ui.view()).toEqual([expected, expected, expected, expected, 2])
  }
  expect(result).toContain('data[here]')
})

it('follows actual index inputs across calls, preserving fixed callers and already reordered rows', () => {
  let code = `const rows=[{id:'a', value:2},{id:'b', value:4},{id:'c', value:6}]
    const answers=[2,4,6], prices=[10,20,30], projection=rows.map(row=>row.value)
    const pair = slot => [answers[slot], prices.at(slot)]
    const widget = { at(position){return position} }
    let pos=0
    function read(){return [rows.at(pos).id, answers.at(pos), projection.at(pos), pair(pos), pair(1), widget.at(pos)]}
    function next(){pos++; return read()}
    function fixed(){pos=1; return read()}`
  const order = (ids: string[]) => {
    code = applyProgramRouteEdit(code, { kind: 'order', ids }, 'module')!
    return Function(code + '\nreturn {next,fixed}')()
  }
  const ui = order(['a','c','b'])
  expect(ui.next()).toEqual(['c', 6, 6, [6,30], [4,20], 1])
  expect(ui.fixed()).toEqual(['b', 4, 4, [4,20], [4,20], 2])
  expect(order(['a','b','c']).next()).toEqual(['b', 4, 4, [4,20], [4,20], 1])
  expect(code).toContain('answers.at(pos), projection.at(pos), pair(pos)')
})

it('uses the cursor’s actual navigation table when another column also has unique keys', () => {
  const code = `const values=['2','4','6'], labels=['one','two','three']
    let i=0
    function read(){return [labels[i], values.at(i)]}
    function next(){i=(i+1)%labels.length; return read()}
    function second(){i=1; return read()}`
  const result = applyProgramRouteEdit(code, { kind: 'order', ids: ['one', 'three', 'two'] }, 'module')!
  const ui = Function(result + '\nreturn {next,second}')()
  expect(ui.next()).toEqual(['three', '6'])
  expect(ui.second()).toEqual(['two', '4'])
  expect(inspectProgramRoutes(code.replace('i=(i+1)%labels.length', 'i++'), 'module')).toBeUndefined()
  expect(inspectProgramRoutes(code + '\nfunction prev(){i=(i-1)%values.length}', 'module')).toBeUndefined()
  expect(inspectProgramRoutes(code + "\nconst other=['A','B']; let j=0; function step(){j++;return other[j]}", 'module')).toBeUndefined()
})

it('keeps endpoints positional and translates only the page uses of a constant', () => {
  const html = '<script>' + [
    "const steps=['A','B','C']; let i=0; const b=1;",
    'function next(){if(i===2)return; i++}',
    'function prev(){if(0===i){return} i--}',
    'function view(){return steps[i]}',
    'function jump(){return steps[b]}',
    'function amount(){return b}',
  ].join('\n') + '</script>'
  const changed = applyProgramRouteEdit(html, { kind: 'order', ids: ['A', 'C', 'B'] })!
  const ui = Function(changed.split('<script>')[1].split('</script>')[0] + '\nreturn {next,prev,view,jump,amount}')()
  expect([ui.view(), ui.jump(), ui.amount()]).toEqual(['A', 'B', 1])
  for (const page of ['C', 'B', 'B']) { ui.next(); expect(ui.view()).toBe(page) }
  for (const page of ['C', 'A', 'A']) { ui.prev(); expect(ui.view()).toBe(page) }
  const unknown = html.replace('const b=1', 'const b=selection()')
  expect(inspectProgramRoutes(unknown)?.orderIssue).toContain('steps[b]')
  expect(applyProgramRouteEdit(unknown, { kind: 'order', ids: ['A', 'C', 'B'] })).toBeUndefined()
})

it('binds a disabled endpoint to its own step handler and leaves unrelated page-specific checks movable', () => {
  const html = "<script>const pages=['A','B','C'],button={};let i=0;" +
    'button.onclick=()=>i++;function render(){button.disabled=i===2;return [pages[i],i===2,button.disabled]}</script>'
  const changed = applyProgramRouteEdit(html, { kind: 'order', ids: ['A', 'C', 'B'] })!
  const body = changed.split('<script>')[1].split('</script>')[0]
  const ui = Function(body + '\nreturn {button,render}')()
  ui.button.onclick()
  expect(ui.render()).toEqual(['C', true, false])
  ui.button.onclick()
  expect(ui.render()).toEqual(['B', false, true])
  expect(inspectProgramRoutes(html.replace('button.onclick', 'other.onclick'))?.relative).toBe(false)
})

it('compiles page-local changes, guard and fixed destination together against one draft', () => {
  const model = inspectProgramRoutes(source)!
  const run = applyProgramRouteEdits(source, [
    { kind: 'field', id: 'b', key: 'feedback', value: "改成'提醒'" },
    { kind: 'order', ids: ['a', 'c', 'b'] },
    { kind: 'condition', key: model.conditions[0].key, value: 3 },
    { kind: 'fixed', key: model.fixed[0].key, target: 'c' },
  ])!
  const ui = play(run)
  expect(ui.view().feedback).toBe('等待')
  ui.jump()
  expect(ui.view().key).toBe('c')
  ui.scoreTo(2)
  ui.next()
  expect(ui.view().key).toBe('c')
  ui.scoreTo(3)
  ui.next()
  expect(ui.view().feedback).toBe("改成'提醒'")
  const updated = inspectProgramRoutes(run)!
  expect(updated.conditions[0].value).toBe(3)
  expect(updated.fixed[0].target).toBe('c')
})

it('updates author event attributes and key-based jumps in place', () => {
  const program = '<button onclick="return go(&quot;sea&quot;)">查看海岛</button><script>' +
    "const places=['bay','sea','river']; let i=0; const go=k=>{i=places.indexOf(k)};" +
    'const next=()=>i++;const view=()=>places[i]</script>'
  const model = inspectProgramRoutes(program)!
  expect(model.fixed[0].label).toContain('查看海岛')
  const run = applyProgramRouteEdits(program, [
    { kind: 'order', ids: ['bay', 'river', 'sea'] },
    { kind: 'fixed', key: model.fixed[0].key, target: 'river' },
  ])!
  expect(run).toContain('onclick="return go(&quot;river&quot;)"')
  expect(inspectProgramRoutes(run)?.fixed[0].target).toBe('river')
})

it('uses the actual findIndex key for a cyclic route and keeps it distinct from editable labels', () => {
  const html = '<script>' +
    "const spots=[{name:'north',task:'同文'},{name:'east',task:'同文'},{name:'south',task:'同文'}];" +
    'let i=0;function visit(n){i=(n+spots.length)%spots.length;return spots[i]}' +
    "const next=()=>visit(i+1);const jump=()=>visit(spots.findIndex(p=>p.name==='east'))</script>"
  const model = inspectProgramRoutes(html)!
  expect(model.pages[0].fields.map(f => f.key)).toEqual(['task'])
  expect(model.fixed[0].target).toBe('east')
  const changed = applyProgramRouteEdits(html, [
    { kind: 'order', ids: ['north', 'south', 'east'] },
    { kind: 'fixed', key: model.fixed[0].key, target: 'south' },
  ])!
  expect(inspectProgramRoutes(changed)?.fixed[0].target).toBe('south')
  expect(changed).toContain('i=(n+spots.length)%spots.length')
})

it('binds a dispatch menu to the same cursor as delegated buttons and updates only one feedback branch', () => {
  const html = '<script>' + [
    "let cursor=0, paid=false; const panel=document.querySelector('main'), nav=document.querySelector('nav'), labels=['选择','进度','取票']",
    "const button=(id,text)=>" + '`<button data-jump="\${id}">\${text}</button>`',
    "function choose(){return button(1,'查看进度')}",
    "function status(){return button(2,'去取票')}",
    "function ticket(){return button(0,'重新选择')}",
    "function to(id){if(id===2&&!paid)return;cursor=id}",
    "function click(event){const node=event.target.closest('button');const data=node.dataset;to(+data.jump);render()}",
    "document.addEventListener('click',click)",
    "function menu(){return labels.map((text,i)=>" + '`<button data-jump="\${i}" aria-pressed="\${i===cursor}">\${text}</button>`' + ").join('')}",
    "function update(){let note=paid?'完成':'待支付';panel.textContent=note}",
    "function render(){nav.innerHTML=menu();panel.innerHTML=[choose,status,ticket][cursor]();if(cursor===1)update()}",
  ].join('\n') + '</script><nav></nav><main></main>'
  const model = inspectProgramRoutes(html)!
  expect(model.relative).toBe(false)
  expect(model.pages.map(page => page.title)).toEqual(['选择', '进度', '取票'])
  expect(model.fixed.map(button => button.target)).toEqual(['status', 'ticket', 'choose'])
  const changed = applyProgramRouteEdits(html, [
    { kind: 'field', id: 'status', key: '反馈 · paid 不成立', value: '等待付款' },
    { kind: 'field', id: 'ticket', key: 'label', value: '我的票' },
    { kind: 'fixed', key: model.fixed[2].key, target: 'status' },
  ])!
  const body = changed.split('<script>')[1].split('</script>')[0]
  const doc = document.implementation.createHTMLDocument()
  doc.body.innerHTML = '<nav></nav><main></main>'
  const pay = Function('document', body + '\nrender();return ()=>{paid=true;render()}')(doc)
  const click = (selector: string) => doc.querySelector<HTMLButtonElement>(selector)!.click()
  const panel = doc.querySelector('main')!
  click('main button')
  expect(panel.textContent).toBe('等待付款')
  click('nav button:last-child')
  expect(panel.textContent).toBe('等待付款')
  pay()
  expect(panel.textContent).toBe('完成')
  expect(doc.querySelector('nav button:last-child')!.textContent).toBe('我的票')
  click('nav button:last-child')
  expect(panel.textContent).toBe('重新选择')
  click('main button')
  expect(panel.textContent).toBe('完成')
  expect(inspectProgramRoutes(html.replace('+data.jump', '+data.other'))).toBeUndefined()
  expect(inspectProgramRoutes(html.replace("document.addEventListener('click',click)", ''))).toBeUndefined()
})

it('binds a helper argument only where its output is inserted under its own delegate and matches the clicked element', () => {
  const html = `<header><nav></nav></header><main></main><script>
    const nav=document.querySelector('nav'), panel=document.querySelector('main'), labels=['Start','Check','End']
    let at=0
    const part=(id,caption)=>\`<button data-index="\${id}">\${caption}</button>\`
    const note=(id,caption)=>\`<span data-index="\${id}">\${caption}</span>\`
    function first(){
      part(1,'Discarded')
      nav.innerHTML+=part(1,'Jump')+note(1,'Count')
      return part(1,'Answer')
    }
    function second(){return 'Check'}
    function third(){return 'End'}
    function show(){
      nav.innerHTML=labels.map((label,i)=>\`<button data-index="\${i}" aria-pressed="\${at===i}">\${label}</button>\`).join('')
      panel.innerHTML=[first,second,third][at]()
    }
    function go(id){at=id;show()}
    document.querySelector('header').onclick=e=>{
      const item=e.target.closest('button[data-index]')
      if(item) go(Number(item.dataset.index))
    }
  </script>`
  const { routes } = inspectProgramStructure(html)
  expect(routes?.fixed.map(b => b.title)).toEqual(['Start · Jump'])
  const edit = { kind: 'fixed', key: routes!.fixed[0].key, target: 'third' } as const
  expect(applyProgramRouteEdit(html, edit)).toBe(html.replace("part(1,'Jump')", "part(2,'Jump')"))
  const detached = html.replace('e.target.closest', 'panel.closest')
  expect(applyProgramRouteEdit(detached, edit)).toBeUndefined()
  const sibling = html.replace("document.querySelector('header').onclick", 'nav.onclick')
  expect(inspectProgramRoutes(sibling)?.fixed.map(b => b.title)).toEqual(['Start · Jump'])
  const module = sibling.split('<script>')[1].split('</script>')[0]
  const buttons = inspectProgramStructure(module, 'module').routes!.fixed
  expect(buttons.map(b => b.title)).toEqual(['Start · Jump'])
  expect(applyProgramRouteEdit(module, { ...edit, key: buttons[0].key }, 'module'))
    .toBe(module.replace("part(1,'Jump')", "part(2,'Jump')"))
  const reversed = sibling.replace('nav.onclick', 'panel.onclick')
  expect(inspectProgramRoutes(reversed)?.fixed.map(b => b.title)).toEqual(['Start · Answer'])
  for (const selector of ['nav button[data-index]', 'button[data-index]:not(main button)']) {
    const delegated = sibling.replace('nav.onclick', 'document.onclick').replace('button[data-index]', selector)
    expect(inspectProgramRoutes(delegated)?.fixed.map(b => b.title)).toEqual(['Start · Jump'])
    const script = delegated.split('<script>')[1].split('</script>')[0]
    expect(inspectProgramStructure(script, 'module')?.routes?.fixed).toEqual([])
    expect(inspectProgramStructure(script, 'module', '<nav></nav><main></main>').routes?.fixed.map(b => b.title))
      .toEqual(['Start · Jump'])
  }
})

it('keeps usable fields local when order is dynamic and rejects ambiguous or conflicting edits', () => {
  const dynamic = source.replace('show(1)', 'show(Number(input.value))')
  expect(inspectProgramRoutes(dynamic)?.relative).toBe(false)
  expect(applyProgramRouteEdit(dynamic, { kind: 'order', ids: ['b', 'c', 'a'] })).toBeUndefined()
  const field = { kind: 'field', id: 'a', key: 'title', value: '局部修订' } as const
  expect(play(applyProgramRouteEdit(dynamic, field)!).view().title).toBe('局部修订')
  expect(applyProgramRouteEdits(source, [field, { ...field, value: '同时改' }])).toBeUndefined()
  expect(applyProgramRouteEdits(source, [field, { ...field, id: 'missing' }])).toBeUndefined()
  expect(inspectProgramRoutes(source.replace("key:'b'", "key:'a'"))).toBeUndefined()
  expect(inspectProgramRoutes(source.replace('const view = () => stops[at]', 'const view = () => stops[0]'))).toBeUndefined()
  expect(inspectProgramRoutes("<script>const list=['a','b'];function draw(){for(let i=0;i<2;i++)render(list[i])}</script>")).toBeUndefined()
})

it('retains the source order when another reference can also call the page setter', () => {
  const html = source.replace('const jump = () => show(1)', 'const visit = show; const jump = () => visit(1)')
  expect(inspectProgramRoutes(html)?.orderIssue).toContain('visit = show')
  expect(applyProgramRouteEdit(html, { kind: 'order', ids: ['a', 'c', 'b'] })).toBeUndefined()
  const field = applyProgramRouteEdit(html, { kind: 'field', id: 'b', key: 'feedback', value: '已收到' })
  const ui = play(field!)
  ui.scoreTo(2)
  ui.jump()
  expect([ui.view().key, ui.view().feedback]).toEqual(['b', '已收到'])
})

it('copies a page in the authored list and retargets an incoming button only on explicit deletion', () => {
  const original = source.replace('if(to===1 && score<2)', 'if(score<2)').replace('stops[1].title', 'stops[at].title')
    .replace('show(at+1)', '{ if(at===2)return; show(at+1) }')
  const reordered = applyProgramRouteEdit(original, { kind: 'order', ids: ['a', 'c', 'b'] })!
  const copy = applyProgramRouteEdit(reordered, { kind: 'duplicate', id: 'c' })!
  const first = play(copy)
  first.scoreTo(2)
  first.next(); first.next()
  expect(first.view()).toMatchObject({ key: 'c-copy', title: '丙 副本' })
  first.next(); first.next()
  expect(first.view().key).toBe('b')
  first.home(); first.jump()
  expect(first.view().key).toBe('b')
  expect(applyProgramRouteEdit(copy, { kind: 'delete', id: 'b' })).toBeUndefined()
  expect(applyProgramRouteEdit(copy, { kind: 'delete', id: 'b', redirect: 'b' })).toBeUndefined()
  const changed = applyProgramRouteEdit(copy, { kind: 'delete', id: 'b', redirect: 'c-copy' })!
  const second = play(changed)
  second.scoreTo(2); second.jump(); second.next()
  expect(second.view().key).toBe('c-copy')
  expect(inspectProgramRoutes(changed)?.pages.map(p => p.id)).toEqual(['a', 'c', 'c-copy'])
  const another = applyProgramRouteEdit(changed, { kind: 'duplicate', id: 'c', title: '替换内容' })!
  expect(inspectProgramRoutes(another)?.pages[2]).toMatchObject({ id: 'c-copy-2', title: '替换内容' })
})

it('does not delete a page used in a guard or resize a parallel lookup; still allows a title edit', () => {
  expect(inspectProgramRoutes(source)?.pages[1].deleteIssue).toContain('仍依赖')
  expect(applyProgramRouteEdit(source, { kind: 'delete', id: 'b', redirect: 'c' })).toBeUndefined()
  const parallel = source.replace('count++', 'count++; states[at]++')
  expect(inspectProgramRoutes(parallel)?.structureIssue).toContain('states[at]')
  expect(applyProgramRouteEdit(parallel, { kind: 'duplicate', id: 'b' })).toBeUndefined()
  expect(applyProgramRouteEdit(parallel, { kind: 'field', id: 'b', key: 'title', value: '新标题' })).toContain('新标题')
})

it('keeps fixed names attached and refuses to leave a dynamic named route pointing at a deleted page', () => {
  const template = '<script>const scenes=[{id:"a",title:"门厅"},{id:"b",title:"走廊"},{id:"c",title:"屋顶"}];' +
    'let i=0;const read=()=>scenes[i], next=()=>i++, jump=()=>i=scenes.findIndex(p=>p.id==="b")</script>'
  const remove = { kind: 'delete', id: 'b', redirect: 'c' } as const
  expect(applyProgramRouteEdit(template, remove)).toContain('p.id==="c"')
  const dynamic = template.replace('==="b"', '===input.value')
  expect(inspectProgramRoutes(dynamic)?.relative).toBe(true)
  expect(inspectProgramRoutes(dynamic)?.structureIssue).toContain('input.value')
  expect(applyProgramRouteEdit(dynamic, remove)).toBeUndefined()
})

it('translates a page-owned jump and lookup in both copies, and discards outgoing uses with a removed page', () => {
  const original = '<script>const pages=[{id:"a",title:"甲",jump:()=>go(1),read:()=>pages[1].title},{id:"b",title:"乙"}];' +
    'let at=0;function go(i){at=i}const next=()=>go(at+1),view=()=>pages[at]</script>'
  const run = (html: string) => Function(html.split('<script>')[1].split('</script>')[0] +
    ';return {pages,view,next,go}')()
  const copy = applyProgramRouteEdit(original, { kind: 'duplicate', id: 'a' })!
  const runtime = run(copy)
  for (const page of runtime.pages.slice(0, 2)) {
    runtime.go(0)
    page.jump()
    expect(runtime.view().id).toBe('b')
    expect(page.read()).toBe('乙')
  }
  const removed = applyProgramRouteEdit(copy, { kind: 'delete', id: 'a' })!
  const remaining = run(removed)
  expect(remaining.view().id).toBe('a-copy')
  remaining.view().jump()
  expect(remaining.view().id).toBe('b')
  const self = original.replace('jump:()=>go(1)', 'jump:()=>go(0)')
  expect(run(applyProgramRouteEdit(self, { kind: 'delete', id: 'a' })!).view().id).toBe('b')
  const incoming = original.replace(',read:()=>pages[1].title', '')
  const redirected = run(applyProgramRouteEdit(incoming, { kind: 'delete', id: 'b', redirect: 'a' })!)
  redirected.view().jump()
  expect(redirected.view().id).toBe('a')
})

it('keeps separate helper feedback untouched unless requested and treats edited template copy as plain text', () => {
  const guarded = source.replace('if(to===1 && score<2)', 'if(!enough())')
    .replace('</script>', ';function enough(){if(score<3){note.textContent=`差${3-score}位`;return false}return true}</script>')
  const condition = inspectProgramRoutes(guarded)!.conditions[0]
  const edit = { kind: 'condition' as const, key: condition.key, value: 5 }
  expect(applyProgramRouteEdit(guarded, edit)).toContain('if(score<5){note.textContent=`差${3-score}位`')
  const value = '` ${score++} </script>'
  const next = applyProgramRouteEdit(guarded, { ...edit, feedback: [{ key: condition.feedback![0].key, value }] })!
  expect(inspectProgramRoutes(next)!.conditions[0].feedback![0].value).toBe(value)
  expect(applyProgramRouteEdit(guarded, { ...edit, feedback: [{ key: 'unrelated', value }] })).toBeUndefined()
  for (const alternative of ['if (!other())', 'if (!obj.enough())', 'if (!call(enough))']) {
    expect(inspectProgramRoutes(guarded.replace('if(!enough())', alternative))?.conditions).toEqual([])
  }
  expect(inspectProgramRoutes(guarded.replace('function show(to)', 'function show(to, enough)'))?.conditions).toEqual([])
})
