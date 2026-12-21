import { expect, it } from 'vitest'
import { applyProgramDataEdit, inspectProgramDataRows } from '../../src/shared/html/programDataRows'
import { planProgramScriptMerge } from '../../src/shared/html/programScriptMerge'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'
import { editProgramStructure, inspectProgramStructure } from '../../src/shared/html/programStructure'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'

it('edits the selected literal of a named sequence without moving it or its other readers', () => {
  const base = 'const waits=[8, /* afternoon */ 8]; const rates=[2,3]; show(waits[index], rates[index])'
  const [list] = inspectProgramDataRows(base, undefined, 'module')
  expect(list?.name).toBe('waits')
  expect(list.rows.map(row => row.title)).toEqual(['8', '8'])
  const edit = { kind: 'field' as const, group: list.key, id: list.rows[1].id, key: list.rows[1].fields[0].key, value: 9 }
  const local = applyProgramDataEdit(base, edit, 'module')!
  expect(local).toBe(base.replace('*/ 8', '*/ 9'))
  expect(applyProgramDataEdit(base, { ...edit, value: '9' }, 'module')).toBeUndefined()
  expect(applyProgramDataEdit(base, { kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse() }, 'module')).toBeUndefined()
  const next = base.replace('rates=[2,3]', 'rates=[2,5]')
  expect(mergedDocumentSource(planProgramScriptMerge(base, local, next))).toBe(next.replace('*/ 8', '*/ 9'))
  expect(planProgramScriptMerge(base, local, base.replace('*/ 8', '*/ 7')).conflicts).toHaveLength(1)
})

it('keeps source values distinct from computed items and retains workbook bindings in a sequence', () => {
  const html = '<script>const headings=["A","B"];const turns=[-4,7];const derived=[item(),5];const sparse=[,2];const cache=[0,0];cache[i]=n</script>'
  const lists = inspectProgramDataRows(html)
  expect(lists.map(list => list.name)).toEqual(['headings', 'turns'])
  const [row] = lists[1].rows
  const link = { kind: 'cell' as const, group: lists[1].key, id: row.id, key: row.fields[0].key, value: -4 }
  const reading = { sheet: 'Data', cell: 'C3' }
  const bound = applyProgramDataEdit(html, { ...link, reading })!
  expect(inspectProgramDataRows(bound)[1].rows[0].fields[0].reading).toEqual(reading)
  expect(applyProgramDataEdit(bound, link)).toBe(html)
})

it('edits named records and follows their keys through reorder, even with identical fields', () => {
  const base = 'const ratios={left:{value:12}, right:{value:12}}'
  const [list] = inspectProgramDataRows(base, undefined, 'module')
  expect(list.rows.map(row => row.title)).toEqual(['left', 'right'])
  const edit = { kind: 'field' as const, group: list.key, id: list.rows[0].id, key: 'value', value: 19 }
  const local = applyProgramDataEdit(base, edit, 'module')!
  expect(local).toBe('const ratios={left:{value:19}, right:{value:12}}')
  expect(applyProgramDataEdit(base, { kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse() }, 'module')).toBeUndefined()
  const next = 'const ratios={right:{value:12}, left:{value:12}}'
  expect(applyProgramDataEdit(next, edit, 'module')).toBe('const ratios={right:{value:12}, left:{value:19}}')
  const merge = planProgramScriptMerge(base, local, next)
  expect(merge.conflicts).toEqual([])
  expect(mergedDocumentSource(merge)).toBe('const ratios={right:{value:12}, left:{value:19}}')
  expect(planProgramScriptMerge(base, local, next.replace('left:{value:12}', 'left:{value:8}')).conflicts).toHaveLength(1)
  for (const key of ['left', '[which]', '__proto__']) {
    expect(inspectProgramDataRows(base.replace('right', key), undefined, 'module')).toEqual([])
  }
})

it.each([
  ['scalar', '"Gate"', '值'],
  ['record with coordinates', '{label:"Gate",position:[11,20]}', 'label'],
])('keeps a changed property on its own key when the author reorders a %s dictionary', (_, entry, key) => {
  const base = 'const places={left:' + entry + ', right:' + entry + '};show(places[k])'
  const mine = base.replace('"Gate"', '"Hall"')
  const reordered = base.replace('left:', 'right:').replace(', right:', ', left:')
  const combined = planProgramScriptMerge(base, mine, reordered)
  expect(combined.conflicts).toEqual([])
  expect(mergedDocumentSource(combined)).toBe(reordered.replace('left:' + entry, 'left:' + entry.replace('"Gate"', '"Hall"')))
  const lists = inspectProgramDataRows(base, undefined, 'module')
  expect(lists).toHaveLength(1)
  const list = lists[0]
  expect(list.rows.map(row => row.title)).toEqual(['left', 'right'])
  const edit = { kind: 'field' as const, group: list.key, id: list.rows[0].id, key, value: 'Hall' }
  expect(applyProgramDataEdit(base, edit, 'module')).toBe(mine)
  expect(applyProgramDataEdit(reordered, edit, 'module')).toBe(mergedDocumentSource(combined))
  expect(planProgramScriptMerge(base, mine, reordered.replace('left:' + entry,
    'left:' + entry.replace('"Gate"', '"Park"'))).conflicts).toHaveLength(1)
  expect(planProgramScriptMerge(base, mine, reordered.replace('left:', 'annex:')).conflicts.length).toBeGreaterThan(0)
  expect(applyProgramDataEdit(base, { kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse() }, 'module')).toBeUndefined()
})

it.each(['other()', '[1,2]', '{note:"extra"}', '[{id:"p",x:1}]', '{a:{id:"p",x:1}}'])('keeps independent dictionary edits next to %s', extra => {
  const base = 'const options={other:' + extra + ', west:"same", east:"same"};paint(options[id])'
  const list = inspectProgramDataRows(base, undefined, 'module').find(group => group.name === 'options')!
  const incoming = base.replace('west:"same", east:"same"', 'east:"same", west:"same"')
  const mine = base.replace('west:"same"', 'west:"hall"')
  const result = planProgramScriptMerge(base, mine, incoming)
  expect(result.conflicts).toEqual([])
  expect(mergedDocumentSource(result)).toBe(incoming.replace('west:"same"', 'west:"hall"'))
  const west = list.rows.find(row => row.title === 'west')!
  expect(applyProgramDataEdit(base, { kind: 'field', group: list.key, id: west.id, key: '值', value: 'hall' }, 'module')).toBe(mine)
})

it('keeps independent dictionary edits and reordered nested records in the same source', () => {
  const base = 'const board={width:10,pins:[{id:"a",x:2},{id:"b",x:2}],left:"A",right:"A"}'
  const mine = base.replace('width:10', 'width:9').replace('x:2', 'x:7').replace('left:"A"', 'left:"B"')
  const incoming = 'const board={width:10,pins:[{id:"b",x:2},{id:"a",x:2}],right:"A",left:"A"}'
  const result = planProgramScriptMerge(base, mine, incoming)
  expect(result.conflicts).toEqual([])
  expect(mergedDocumentSource(result)).toBe('const board={width:9,pins:[{id:"b",x:2},{id:"a",x:7}],right:"A",left:"B"}')
  expect(inspectProgramDataRows(base, undefined, 'module').map(x => x.name)).toEqual(['board', 'board.pins'])
})

it('edits one element in a record list without using its index as a cross-revision key', () => {
  const base = 'const groups=[{id:"a", title:"North", days:["Sat","Sun"]},{id:"b",days:["Sat","Sun"]}]'
  const [list] = inspectProgramDataRows(base, undefined, 'module')
  expect(list.orderIssue).toContain('按原位置')
  const edit = { kind: 'field' as const, group: list.key, id: list.rows[0].id, key: 'days[0]', value: 'Fri' }
  const local = base.replace('"Sat"', '"Fri"')
  expect(applyProgramDataEdit(base, edit, 'module')).toBe(local)
  const changed = base.replace('North', 'Main hall')
  const plan = planProgramScriptMerge(base, local, changed)
  expect(plan.conflicts).toEqual([])
  expect(mergedDocumentSource(plan)).toBe(local.replace('North', 'Main hall'))
  expect(planProgramScriptMerge(base, local, base.replace('"Sat","Sun"', '"Sun","Sat"')).conflicts).toHaveLength(1)
})

it('honours overrides and exact field names when linking an array element', () => {
  const source = 'const sites={a:{fees:[2,3], "fees[0]":6}, b:{fees:[4,5], ...other, name:"B"}}'
  const [list] = inspectProgramDataRows(source, undefined, 'module')
  const [a,b] = list.rows
  expect(a.fields.map(f => [f.key, f.value])).toEqual([['fees[0]', 6], ['fees[1]', 3]])
  expect(b.fields.map(f => f.key)).toEqual(['name'])
  const edit = { kind: 'cell' as const, group: list.key, id: a.id, key: 'fees[1]', value: 3 }
  const reading = { sheet: 'Week', cell: 'C4' }
  const linked = applyProgramDataEdit(source, { ...edit, reading }, 'module')!
  expect(inspectProgramDataRows(linked, undefined, 'module')[0].rows[0].fields[1].reading).toEqual(reading)
  expect(applyProgramDataEdit(linked, edit, 'module')).toBe(source)
})

it('keeps literal dictionary values editable across enumeration and worksheet binding', () => {
  const base = 'const levels={start:4,exit:6};Object.keys(levels).forEach(k=>paint(levels[k]))'
  const [list] = inspectProgramDataRows(base, undefined, 'module')
  expect(list?.name).toBe('levels')
  const link = { kind: 'cell' as const, group: list.key, id: list.rows[1].id, key: '值', value: 6 }
  const reading = { sheet: 'Visitors', cell: 'B2' }
  const bound = applyProgramDataEdit(base, { ...link, reading }, 'module')!
  expect(inspectProgramDataRows(bound, undefined, 'module')[0].rows[1].fields[0].reading).toEqual(reading)
  expect(applyProgramDataEdit(bound, link, 'module')).toBe(base)
  for (const key of ['start', '[unknown]', '__proto__']) {
    expect(inspectProgramDataRows(base.replace('exit', key), undefined, 'module')).toEqual([])
  }
  expect(inspectProgramDataRows(base + ';levels[k]=1', undefined, 'module')).toEqual([])
})

it('keeps independent properties editable beside a calculation or a linked cell', () => {
  const base = 'const options={west:{count:2}, east:{count:3}}'
  const [list] = inspectProgramDataRows(base, undefined, 'module')
  const target = { group: list.key, id: list.rows[0].id, key: 'count', value: 5 }
  const computed = base.replace('count:3', 'count:total()')
  const local = applyProgramDataEdit(base, { ...target, kind: 'field' }, 'module')!
  const merge = planProgramScriptMerge(base, local, computed)
  expect(merge.conflicts).toEqual([])
  expect(mergedDocumentSource(merge)).toBe(computed.replace('count:2', 'count:5'))
  const reading = { sheet: 'Sheet', cell: 'B2' }
  const linked = applyProgramDataEdit(computed, { ...target, kind: 'cell', reading }, 'module')!
  const [panel] = inspectProgramDataRows(linked, undefined, 'module')
  expect(panel.rows[0].fields[0].reading).toEqual(reading)
  expect(panel.rows[1].fields).toEqual([])
  expect(applyProgramDataEdit(linked, { ...target, kind: 'cell', value: 2 }, 'module')).toBe(computed)
})

it('moves only the explicitly chosen axis of the keyed hit row after sorting, ignoring other uses and shadowed names', () => {
  const code = `const canvas=document.querySelector("canvas"), pen=canvas.getContext("2d")
    const zones=[{key:"a",x:10,y:55},{key:"b",x:10,y:55}]
    const pins=[{key:"b",x:20,y:65},{key:"a",x:20,y:65}]
    pins.sort((a,b)=>a.key.localeCompare(b.key))
    for(const item of pins) pen.fillRect(item.x,item.y,40,30)
    const other=[{key:"b",x:10,y:55}]
    function report(zones){ return zones.find(p=>p.y===55) }
    canvas.addEventListener('click',q=>zones.find(p=>q.x>=p.x&&q.x<p.x+60&&q.y>=p.y&&q.y<p.y+50))`
  const lists = (source: string) => inspectProgramDataRows(source, undefined, 'module')
  const [zones, pins, other] = lists(code)
  const edit = { kind: 'field' as const, group: pins.key, id: pins.rows[0].id, key: 'y', value: -7 }
  const single = code.replace('y:65', 'y:-7')
  expect(applyProgramDataEdit(code, edit, 'module')).toBe(single)
  expect(applyProgramDataEdit(code, { ...edit, moveArea: zones.key }, 'module')).toBe(single.replace('key:"b",x:10,y:55','key:"b",x:10,y:-17'))
  expect(applyProgramDataEdit(code, { ...edit, moveArea: other.key }, 'module')).toBeUndefined()
  const drag = { kind: 'move' as const, group: pins.key, id: pins.rows[0].id, x: 130, y: -7 }
  const moved = code.replace('x:20,y:65', 'x:130,y:-7')
  expect(applyProgramDataEdit(code, drag, 'module')).toBe(moved)
  expect(applyProgramDataEdit(code, { ...drag, moveArea: zones.key }, 'module'))
    .toBe(moved.replace('key:"b",x:10,y:55', 'key:"b",x:120,y:-17'))
  expect(applyProgramDataEdit(code, { ...drag, moveArea: other.key }, 'module')).toBeUndefined()
  expect(applyProgramDataEdit(code, { ...drag, y: NaN }, 'module')).toBeUndefined()
  for (const variant of [
    code.replace('canvas.add', 'another.add'),
    code.replace('canvas.add', 'function f(canvas){canvas.add') + '}',
    code.replace('q=>zones', 'q=>{const zones=[];return zones').replace('+50))', '+50)})'),
    code.replace('q.x>=p.x&&q.x<p.x+60&&', ''),
    code.replaceAll('key:', 'name:'),
    code.replace('q.y<p.y+50', 'q.y<p.x+50'),
  ]) expect(lists(variant).flatMap(g => g.rows.flatMap(r => r.fields.filter(f => f.area)))).toEqual([])
})

it('moves only the selected getter offsets relative to the common origin, with optional hit area', () => {
  const code = `const surface=element, ctx=surface.getContext("2d")
    const center=()=>width/2, other=()=>width/2
    const points=[{id:1,label:"A",get x(){return center()-5},y:25},{id:2,label:"A",get x(){return center()+60},y:25}]
    const zones=[{id:2,get x(){return center()+58},y:23},{id:1,get x(){return center()-7},y:23}]
    for(const row of points) ctx.fillRect(row.x,row.y,10,10)
    surface.onclick=q=>zones.find(p=>q.x>=p.x&&q.x<p.x+14&&q.y>=p.y&&q.y<p.y+14)?.id`
  const lists = (source: string) => inspectProgramDataRows(source, undefined, 'module')
  const [points, zones] = lists(code)
  const target = { group: points.key, id: points.rows[0].id }
  expect(points.rows[0].fields.some(f => f.key === 'x')).toBe(false)
  expect(applyProgramDataEdit(code, { ...target, kind: 'field', key: 'x', value: 20 }, 'module')).toBeUndefined()
  expect(applyProgramDataEdit(code, { ...target, kind: 'move', x: 20, y: 26 }, 'module')).toBeUndefined()
  const drag = { ...target, kind: 'move' as const, dx: 20, dy: 1 }
  const alone = applyProgramDataEdit(code, drag, 'module')!
  const moved = applyProgramDataEdit(code, { ...drag, moveArea: zones.key }, 'module')!
  const play = (source: string, width: number, x: number) => Function('element', 'width', 'x',
    source + '\nreturn [points.map(p=>[p.x,p.y]),surface.onclick({x,y:26})]')({ getContext: () => ({ fillRect() {} }) }, width, x)
  expect(play(alone, 100, 70)).toEqual([[[65, 26], [110, 25]], undefined])
  expect(play(moved, 100, 70)).toEqual([[[65, 26], [110, 25]], 1])
  expect(play(moved, 200, 163)).toEqual([[[115, 26], [160, 25]], 2])
  expect(lists(moved)[0].rows[0].offsets?.x?.area?.origin).toBe(13)
  // A second author reorders both lists and changes the shared scale.
  // Keep the signed offset on this point, even when the drag crossed zero.
  const reorder = (source: string) => source.replace(/\[(\{.*?\}),(\{.*?\})\]/g, '[$2,$1]').replace('width/2', 'width/4')
  const incoming = reorder(code)
  const plan = planProgramScriptMerge(code, moved, incoming)
  expect(plan.conflicts).toEqual([])
  expect(mergedDocumentSource(plan)).toBe(reorder(moved))
  expect(play(mergedDocumentSource(plan), 200, 70)[1]).toBe(1)
  expect(planProgramScriptMerge(code, moved, incoming.replaceAll('center()', 'other()')).conflicts.length).toBeGreaterThan(0)
  const different = code.replace('center()-7', 'other()-7')
  expect(lists(different)[0].rows[0].offsets).toBeUndefined()
  expect(applyProgramDataEdit(different, drag, 'module')).toBeUndefined()
})

it.each([['code', 'id'], ['id', 'code']])('links canvas rows by the consumed %s, not the position stored in %s', (key, position) => {
  const entry = (n: number, id: string, x: number) => `{${position}:${n},${key}:"${id}",x:${x},y:0}`
  const scene = (reverse: boolean, x: number) => {
    const points = reverse ? [entry(1, 'b', 100), entry(2, 'a', x)] : [entry(1, 'a', x), entry(2, 'b', 100)]
    const areas = reverse ? [entry(1, 'a', x-1), entry(2, 'b', 99)] : [entry(1, 'b', 99), entry(2, 'a', x-1)]
    return `const surface=document.querySelector('canvas'), c=surface.getContext('2d')
      const points=[${points}], areas=[${areas}]
      function unrelated(item){return item.${position}}
      for(const item of points){ c.fillStyle=item.${key}==="a"?"red":"blue"; c.fillRect(item.x,item.y,10,10) }
      surface.onclick=q=>{
        const picked=areas.find(p=>q.x>=p.x&&q.x<p.x+12&&q.y>=p.y&&q.y<p.y+12)
        return picked?picked.${key}:null
      }`
  }
  const base = scene(false, 25)
  const [points, areas] = inspectProgramDataRows(base, undefined, 'module')
  const drag = { kind: 'move' as const, group: points.key, id: points.rows[0].id, dx: 20, dy: 0, moveArea: areas.key }
  expect(drag.id).toBe(areas.rows[1].id)
  const local = applyProgramDataEdit(base, drag, 'module')!
  expect(local).toBe(scene(false, 45))
  const merge = planProgramScriptMerge(base, local, scene(true, 25))
  expect(merge.conflicts).toEqual([])
  expect(mergedDocumentSource(merge)).toBe(scene(true, 45))
  for (const unclear of [base.replace('picked.' + key, 'picked.' + position),
    base.replace('item.' + key, 'item.' + position).replace('picked.' + key, 'null'),
    base.replace('return picked?', 'if (picked) picked.' + key + '="changed"; return picked?'),
    base.replace('const picked=', 'const alias=points;const picked=')]) {
    const [list] = inspectProgramDataRows(unclear, undefined, 'module')
    expect(list.rows[0].fields.some(field => field.area)).toBe(false)
    expect(applyProgramDataEdit(unclear, { ...drag, id: list.rows[0].id }, 'module')).toBeUndefined()
  }
})

it('edits a selected canvas module only, keeping unknown drawing operations and sibling files intact', () => {
  const code = 'const points=[{id:"a",pos:20},{id:"b",pos:40}], c=surface.getContext("2d");' +
    'for(const point of points) c.fillRect(point.pos,10,8,8)'
  for (const variant of [code, code + '; c.drawImage(img,0,0)', code + '; helper(c)', code + '; requestAnimationFrame(run)',
    code.replace('pos,10', 'pos,other.y')]) {
    const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '绘制', files: {
      'index.html': Buffer.from('<script type="module" src="draw.js"></script>'),
      'draw.js': Buffer.from(variant), 'other.js': Buffer.from(code),
    } })))
    const data = session.snapshot()
    const source = data.files['draw.js'] as string
    const { lists } = inspectProgramStructure(source, 'module')
    expect(lists.some(list => list.drawing)).toBe(false)
    const [list] = lists
    const row = { group: list.key, id: list.rows[0].id }
    expect(editProgramStructure(source, { ...row, kind: 'move', dx: 8, dy: 0 }, 'module')).toBeUndefined()
    const applied = editProgramStructure(source, { ...row, kind: 'field', key: 'pos', value: 28 }, 'module')
    expect(applied).toBe(variant.replace('pos:20', 'pos:28'))
    data.files['draw.js'] = applied!
    session.commit(data, session.revision)
    expect(session.snapshot().files).toMatchObject({ 'draw.js': applied, 'other.js': code })
    expect(session.undo()).toBe(true)
    expect(session.snapshot().files['draw.js']).toBe(variant)
  }
})

it('edits one direct paint in its exact module without treating equal arguments as a shared shape', () => {
  const code = `const pen=canvas.getContext("2d")
    pen.fillRect(-5,10,80,2)
    pen.translate(5,50)
    pen.fillRect(-5,10,80,2)
    pen.fillRect(x,10,80,2)
    function other(pen){pen.fillRect(-5,10,80,2)}`
  const [drawing] = inspectProgramDataRows(code, undefined, 'module')
  expect(drawing.rows).toHaveLength(2)
  const target = { group: drawing.key, id: drawing.rows[1].id }
  expect(applyProgramDataEdit(code, { ...target, kind: 'move', dx: 2, dy: -15 }, 'module'))
    .toBe(code.replace('50)\n    pen.fillRect(-5,10', '50)\n    pen.fillRect(-3,-5'))
  expect(applyProgramDataEdit(code, { ...target, kind: 'field', key: 'height', value: 4 }, 'module'))
    .toBe(code.replace('2)\n    pen.fillRect(x', '4)\n    pen.fillRect(x'))
  expect(applyProgramDataEdit(code, { group: drawing.key, kind: 'order', ids: drawing.rows.map(row => row.id).reverse() }, 'module')).toBeUndefined()
  const routes = inspectProgramStructure(code, 'module')
  expect(routes.lists.find(list => list.drawing)).toEqual(drawing)
  const updated = editProgramStructure(code, { ...target, kind: 'field', key: 'height', value: 4 }, 'module')!
  const changed = inspectProgramStructure(updated, 'module').lists.find(list => list.drawing)!
  expect(changed.rows.map(row => row.fields.find(field => field.key === 'height')!.value)).toEqual([2, 4])
})

it('does not drag a shared coordinate through a single instance', () => {
  const code = 'const common={y:40}, pins=[{id:"a",x:10,...common},{id:"b",x:20,...common}]'
  const [list] = inspectProgramDataRows(code, undefined, 'module')
  expect(applyProgramDataEdit(code, { kind: 'move', group: list.key, id: list.rows[0].id, x: 33, y: 44 }, 'module')).toBeUndefined()
})

const play = (html: string) => Function([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n') + '\nreturn {options,pick}')()

it('reorders literal records before a derived map and writes a typed field without freezing the calculation', () => {
  const html = `<script>
const tracks=[{title:'开放',capacity:12,used:2},{title:'开放',capacity:9,used:6}]
  .map(row=>({...row,remaining:row.capacity-row.used}))
let selected = -1
const options=tracks.map((row,index)=>()=>selected=index)
const pick=()=>tracks[selected].remaining
</script>`
  const [list] = inspectProgramDataRows(html)
  expect(list.orderIssue).toBeUndefined()
  const moved = applyProgramDataEdit(html, { kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse() })!
  const [next] = inspectProgramDataRows(moved)
  const changed = applyProgramDataEdit(moved, { kind: 'field', group: next.key, id: next.rows[0].id, key: 'used', value: 5 })!
  const ui = play(changed)
  ui.options[0]()
  expect(ui.pick()).toBe(4)
  ui.options[1]()
  expect(ui.pick()).toBe(10)
  expect(changed).toContain('remaining:row.capacity-row.used')
})

it('follows a nested list across scripts and keeps other namesakes, immutable keys and field types', () => {
  const html = `<script>const board = {items:[{key:1,name:'甲',on:true},{key:2,name:'乙',on:false}]}</script>
<script>const state={chosen:null},options=[]
board.items.forEach((item,i)=>options.push(()=>state.chosen=i))
function shadow(board){return board.items[0]}
const pick=()=>board.items[state.chosen]
</script>`
  const [list] = inspectProgramDataRows(html)
  expect(list.name).toBe('board.items')
  const proposed = { kind: 'field', group: list.key, id: list.rows[1].id, key: 'name', value: '新</script>' } as const
  expect(applyProgramDataEdit(html, { ...proposed, key: 'key', value: 3 })).toBeUndefined()
  expect(applyProgramDataEdit(html, { ...proposed, key: 'on', value: 'true' })).toBeUndefined()
  const changed = applyProgramDataEdit(html, proposed)!
  expect(changed.match(/<\/script>/g)).toHaveLength(2)
  const moved = applyProgramDataEdit(changed, { kind: 'order', group: list.key, ids: list.rows.map(row => row.id).reverse() })!
  const ui = play(moved)
  ui.options[0]()
  expect(ui.pick()).toEqual({ key: 2, name: proposed.value, on: false })
})

it('does not move a pinned record or guess a duplicate key, but allows independent edits', () => {
  const source = 'const tabs=[{id:"a",label:"第一"},{id:"b",label:"第二"}];tabs.map(t=>t.label);'
  for (const usage of ['tabs[0]', 'const pin=1; tabs[pin]', 'const state={pin:0}; tabs[state.pin]', 'const alias=tabs; alias[1]',
    'function byIndex(i){ return tabs[i] }; byIndex(1)', 'let chosen=-1; if(chosen===1) tabs[chosen]']) {
    const html = '<script>' + source + usage + '</script>'
    const [group] = inspectProgramDataRows(html)
    expect(group.orderIssue, usage).toBeTruthy()
    expect(applyProgramDataEdit(html, { kind: 'order', group: group.key, ids: group.rows.map(row => row.id).reverse() })).toBeUndefined()
    expect(applyProgramDataEdit(html, { kind: 'field', group: group.key, id: group.rows[1].id, key: 'label', value: '另一处' }))
      .toBe(html.replace('第二', '另一处'))
  }
  expect(inspectProgramDataRows('<script>' + source.replace('id:"b"', 'id:"a"') + '</script>')).toEqual([])
  expect(inspectProgramDataRows('<script>' + source + '</script>', 'tabs')).toEqual([])
})

it('keeps a parallel column paired with each row while allowing independent field edits', () => {
  const base = 'const rows=[{name:"One"},{name:"Two"}];const fee=[20,30];'
  for (const read of ['rows.map((row,i)=>row.name+fee[i])', 'rows.forEach((row,i)=>show(row,fee.at(i)))']) {
    const html = '<script>' + base + read + '</script>'
    const [list] = inspectProgramDataRows(html)
    expect(list.orderIssue).toContain('另一组数据')
    expect(applyProgramDataEdit(html, { kind: 'order', group: list.key, ids: list.rows.map(r => r.id).reverse() })).toBeUndefined()
    expect(applyProgramDataEdit(html, { kind: 'field', group: list.key, id: list.rows[1].id, key: 'name', value: 'New' }))
      .toBe(html.replace('Two', 'New'))
  }
  const html = '<script>' + base + 'rows.map((row,i)=>rows[i].name);fee.map((f,i)=>fee[i])</script>'
  expect(inspectProgramDataRows(html)[0].orderIssue).toBeUndefined()
})

it('writes const spread values at their declaration, preserving other readers and local overrides', () => {
  const html = `<script>const extra={room:"hall",fee:8}</script>
<script>const dates=[{name:"A",...extra,fee:2},{name:"B",fee:3,...extra}].map(d=>({...d,total:10+d.fee}))
const options=dates.map(d=>[d.name,d.total]),pick=()=>extra.fee</script>`
  const [list] = inspectProgramDataRows(html)
  const [a, b] = list.rows
  expect(a.fields.find(f => f.key === 'fee')).toEqual({ key: 'fee', value: 2 })
  expect(b.fields.find(f => f.key === 'fee')).toEqual({ key: 'fee', value: 8, source: 'extra.fee' })
  const changed = applyProgramDataEdit(html, { kind: 'field', group: list.key, id: b.id, key: 'fee', value: 12 })!
  expect(changed).toBe(html.replace('fee:8', 'fee:12'))
  const [next] = inspectProgramDataRows(changed)
  const moved = applyProgramDataEdit(changed, { kind: 'order', group: next.key, ids: next.rows.map(row => row.id).reverse() })!
  const ui = play(moved)
  expect(ui.options).toEqual([['B', 22], ['A', 12]])
  expect(ui.pick()).toBe(12)
  expect(moved).toContain('{name:"B",fee:3,...extra}')
})

it('keeps editable local fields around getters and uncertain spreads without writing masked values', () => {
  for (const init of ['const settings={get fee(){throw Error()}}', 'const settings={fee:3}; settings.fee=4',
    'const settings={fee:2}; Object.assign(settings, load())', 'const settings=load()']) {
    const html = '<script>' + init + ';const dates=[{name:"A",fee:8},{fee:1,...settings,name:"B"}];dates.map(s=>s.name)</script>'
    const [list] = inspectProgramDataRows(html)
    expect(list.orderIssue).toBeTruthy()
    expect(list.rows[0].fields.find(f => f.key === 'fee')?.value).toBe(8)
    expect(list.rows[1].fields).toEqual([{ key: 'name', value: 'B' }])
    const field = { kind: 'field', group: list.key, id: list.rows[1].id } as const
    expect(applyProgramDataEdit(html, { ...field, key: 'fee', value: 100 })).toBeUndefined()
    expect(applyProgramDataEdit(html, { ...field, key: 'name', value: 'C' })).toBe(html.replace('"B"', '"C"'))
  }
})
