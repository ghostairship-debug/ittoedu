import { describe, expect, it } from 'vitest'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../src/shared/html/programScriptMerge'
import { mergeGlxSource, planGlxSourceMerge } from '../../src/shared/html/v2/mergeGlxSource'
import { planProgramMemberMerge } from '../../src/renderer/documents/programMemberMerge'

const base = `const pins=[{id:"west",name:"门",x:90,y:120},{id:"east",name:"门",x:530,y:120}];
const areas=[{id:"east",x:520,y:110},{id:"west",x:80,y:110}];
const color="#ffce72";`
const move = (text: string) => text.replace('530,y:120', '749,y:171').replace('520,y:110', '739,y:161')
const revise = (text: string) => text.replace(/\[(\{[^}]+\}),(\{[^}]+\})\]/g, '[$2,$1]')
  .replace(/x:(\d+),y:(\d+)/g, 'y:$2,x:$1').replace('#ffce72', '#fa9076')
const local = move(base), remote = revise(base), expected = revise(local)

describe('returning a program copy', () => {
  it.each([
    ['quiz.js', 'const score=-20; const other=10', '-20', '-80', '20'],
    ['index.html', '<script>document.title=-20</script>', '-20', '-80', '20'],
    ['index.html', '<input type="number" value="-20">', '-20', '-80', '20'],
    ['index.html', '<input type="number" value="10">', '10', '-10', '10.5'],
    ['theme.css', '.answer{color:#fababc}', '#fababc', '#00babc', '#faba55'],
    ['theme.css', '.answer{color:rgb(var(--r),30,40)}', 'rgb(var(--r),30,40)', 'rgb(var(--r),31,40)', 'rgb(var(--r),30,42)'],
    ['index.html', '<p style="color:#fababc">Answer</p>', '#fababc', '#00babc', '#faba55'],
    ['index.html', '<style>.answer{color:rgb(22,33,44)}</style>', 'rgb(22,33,44)', 'rgb(11,33,44)', 'rgb(22,33,55)'],
  ])('asks which value to keep instead of synthesizing a third one in %s: %s', (file, original, value, left, right) => {
    const mine = original.replace(value, left), incoming = original.replace(value, right)
    expect(mergeGlxSource(file, original, mine, incoming)).toBeUndefined()
    const plan = planGlxSourceMerge(file, original, mine, incoming)
    expect(plan.conflicts).toMatchObject([{ base: value, local: left, remote: right }])
    expect(mergedDocumentSource(plan)).toBe(mine)
    plan.conflicts[0]!.resolution = right
    expect(mergedDocumentSource(plan)).toBe(incoming)
  })

  it('keeps signed dimensions together in inline style, preserving independent changes', () => {
    const base = '<p style="left:-20px;top:14px">Answer</p>'
    const local = base.replace('-20px', '-80px')
    for (const value of ['20px', '-20%']) {
      const remote = base.replace('-20px', value).replace('14px', '22px')
      const plan = planGlxSourceMerge('index.html', base, local, remote)
      expect(plan.conflicts).toMatchObject([{ base: '-20px', local: '-80px', remote: value }])
      expect(mergedDocumentSource(plan)).toBe(local.replace('14px', '22px'))
      plan.conflicts[0]!.resolution = value
      expect(mergedDocumentSource(plan)).toBe(remote)
    }
  })

  it('keeps edits to separate colors in one gradient and separate operands independent', () => {
    const css = '.answer{background:linear-gradient(#fababc,#abcdef)}'
    expect(mergeGlxSource('theme.css', css, css.replace('#fababc', '#00babc'), css.replace('#abcdef', '#abcd55')))
      .toBe('.answer{background:linear-gradient(#00babc,#abcd55)}')
    expect(mergeGlxSource('quiz.js', 'score=10-20', 'score=11-20', 'score=10-25')).toBe('score=11-25')
  })

  it('combines edits to distinct unchanged source records without requiring IDs', () => {
    const a = '{title:"Slot", dates:["May","June"]}', b = '{title:"Slot", dates:["May","July"]}'
    const source = (x: string, y: string) => 'const events=[' + x + ', /* gap */ ' + y + ']'
    const early = a.replace('June', 'April'), late = b.replace('July', 'September')
    const plan = planProgramScriptMerge(source(a, b), source(early, b), source(a, late).replace('gap', 'break'))
    expect(plan.conflicts).toEqual([])
    expect(mergedDocumentSource(plan)).toBe(source(early, late).replace('gap', 'break'))
    expect(planProgramScriptMerge(source(a, a), source(early, a), source(a, late)).conflicts).toHaveLength(1)
    expect(planProgramScriptMerge(source(a, b), source(early, b), source(a.replace('Slot', 'Other'), b)).conflicts).toHaveLength(1)
  })

  it('keeps an unkeyed reorder together when choosing the incoming list', () => {
    const list = (...values: string[]) => 'const places=[' + values.map(v => '{label:"' + v + '"}').join(',') + ']'
    const mine = list('B', 'A', 'C'), incoming = list('A', 'B2', 'C2')
    const plan = planProgramScriptMerge(list('A', 'B', 'C'), mine, incoming)
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(mine)
    plan.conflicts[0].resolution = plan.conflicts[0].remote
    expect(mergedDocumentSource(plan)).toBe(incoming)
  })

  it('merges independent edits around unchanged local dictionaries in different scopes', () => {
    const shared = 'function draw(){const options={ink:"red"}} function show(){const options={ink:"blue"}}'
    const before = 'const start=1;' + shared + 'const end=8;'
    const mine = before.replace('start=1', 'start=4'), incoming = before.replace('end=8', 'end=9')
    const result = planProgramScriptMerge(before, mine, incoming)
    expect(result.conflicts).toEqual([])
    expect(mergedDocumentSource(result)).toBe('const start=4;' + shared + 'const end=9;')
  })

  it('keeps an independent array edit when another declaration gains a nested list', () => {
    const prior = 'const settings={a:{v:1},b:{v:2}};'
    const next = 'const settings={a:{v:1},b:{v:2,options:[{id:"x",amount:5}]}};'
    const plan = planProgramScriptMerge(prior + base, prior + local, next + remote)
    expect(plan.conflicts).toEqual([])
    expect(mergedDocumentSource(plan)).toBe(next + expected)
    const collision = planProgramScriptMerge(prior + base, prior.replace('v:1', 'v:3') + local, next + remote)
    expect(collision.conflicts.length).toBeGreaterThan(0)
  })


  it('follows keyed rows inside source containers instead of transferring the first position', () => {
    const rows = '[{"code":"a","x":15},{"code":"b","x":15}]'
    const moved = rows.replace('15', '61')
    const swap = (list: string) => list.replace(/\[(\{.*?\}),(\{.*?\})\]/, '[$2,$1]')
    for (const source of [
      (list: string) => '<script>const map = Object.freeze(' + list + ')</script>',
      (list: string) => '<script type="application/json" id="map">{"points":' + list + '}</script>',
    ]) {
      const plan = planProgramScriptMerge(source(rows), source(moved), source(swap(rows)), 'html')
      expect(plan.conflicts).toEqual([])
      expect(mergedDocumentSource(plan)).toBe(source(swap(moved)))
    }
    const raw = (list: string) => 'render(' + list + ', options)'
    expect(planProgramScriptMerge(raw(rows), raw(moved), raw(swap(rows))).conflicts.length).toBeGreaterThan(0)
  })

  it.each(["'", '&quot;'])('keeps raw handler coordinates with %s delimiters', quote => {
    const button = (ink: string) => '<button onclick="paint(' + quote + ink + quote + ')">色</button>'
    const plan = planProgramScriptMerge(button('#42627c'), button('#82627c'), button('#42627d'), 'html')
    expect(plan.conflicts).toHaveLength(1)
  })

  it('merges separate script values without combining characters inside one literal', () => {
    for (const script of ['const ink="#42627c", alt="#ffaacc"', base]) {
      const color = script === base ? '#ffce72' : '#42627c'
      const before = script + ';const title="Morning show"'
      const mine = before.replace(color, '#8' + color.slice(2))
      const theirs = before.replace(color, color.slice(0, -1) + 'd')
      for (const kind of ['module', 'html'] as const) {
        const wrap = (src: string) => kind === 'module' ? src : '<main></main><script>' + src + '</script>'
        const merge = (incoming: string) => planProgramScriptMerge(wrap(before), wrap(mine), wrap(incoming), kind)
        expect(merge(theirs).conflicts).toMatchObject([{ base: JSON.stringify(color) }])
        expect(mergedDocumentSource(merge(before.replace('Morning', 'Evening')))).toBe(wrap(mine.replace('Morning', 'Evening')))
      }
    }
  })
  it.each([
    ['data={rows:[', ']}', 'const alias=data;const get=k=>alias.rows.find(r=>r.id===k)', 'data.rows', 'id'],
    ['rows=[', ']', 'const get=k=>rows.find(({serial})=>serial===k)', 'rows', 'serial'],
  ])('keeps the edited record intact through an opaque reader %s', (prefix, suffix, read, path, key) => {
    const row = (id: string, code: string) => '{' + key + ':"' + id + '",code:"' + code + '",amount:1}'
    const source = (...rows: string[]) => 'const ' + prefix + rows.join(',') + suffix + ';' + read +
      ';const featured=' + path + '.find(r=>r.code==="01")'
    const base = source(row('A', '01'), row('B', '02')), mine = base.replace('amount:1', 'amount:9')
    const exchange = planProgramScriptMerge(base, mine, source(row('A', '02'), row('B', '01')))
    expect(exchange.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(exchange)).toBe(mine)
    const reorder = planProgramScriptMerge(base, mine, source(row('B', '02'), row('A', '01')))
    expect(reorder.conflicts).toHaveLength(0)
    expect(Function(mergedDocumentSource(reorder) + ';return [get("A").amount,get("B").amount]')()).toEqual([9, 1])
  })

  it.each([
    ['active:true', 'active:false', 'id', 'r.active===true'],
    ['code:"01"', 'code:"02"', 'serial', 'r.serial===k'],
    ['category:"01"', 'category:"02"', 'serial', 'r.serial===k'],
  ])('does not substitute a filter for an unrelated record key (%s)', (a, b, key, predicate) => {
    const source = (left: string, right: string) =>
      'const rows=[{' + left + ',' + key + ':"A",amount:1},{' + right + ',' + key + ':"B",amount:1}];' +
      'const pick=k=>rows.find(r=>' + predicate + ')'
    const base = source(a, b), mine = base.replace('amount:1', 'amount:9')
    const plan = planProgramScriptMerge(base, mine, source(b, a))
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(mine)
  })

  it.each(['', 'const find=k=>rows.find(r=>r.id===k);const index=k=>rows.findIndex(r=>r.code===k);'])(
    'leaves opposing keys for local resolution, preserving other changes (%s)', uses => {
      const base = 'const rows=[{code:"01",id:"A",amount:1},{code:"02",id:"B",amount:1},' +
        '{id:"C",code:"03",amount:3}];' + uses + 'const heading="Old";'
      const mine = base.replace('amount:1', 'amount:9')
      const incoming = base.replace('code:"01"', 'code:"tmp"').replace('code:"02"', 'code:"01"')
        .replace('code:"tmp"', 'code:"02"').replace('Old', 'New').replace('amount:3', 'amount:4')
      const plan = planProgramMemberMerge('rows.js', base, mine, incoming)
      expect(plan.conflicts).toMatchObject([{ label: expect.stringContaining('rows'), resolution: null }])
      expect(plan.conflicts[0].local).not.toContain('"C"')
      expect(mergedDocumentSource(plan)).toBe(mine.replace('Old', 'New').replace('amount:3', 'amount:4'))
      plan.conflicts[0].resolution = plan.conflicts[0].remote
      expect(mergedDocumentSource(plan)).toBe(incoming)
    })

  it('can replay on agreeing keys despite row and field reordering, with no lookup', () => {
    const base = 'const rows=[{id:"A",code:"01",amount:1},{id:"B",code:"02",amount:1}]'
    const remote = 'const rows=[{code:"02",id:"B",amount:1},{code:"01",id:"A",amount:1}]'
    const plan = planProgramScriptMerge(base, base.replace('amount:1', 'amount:9'), remote)
    expect(plan.conflicts).toEqual([])
    expect(mergedDocumentSource(plan)).toBe(remote.replace('amount:1}]', 'amount:9}]'))
  })

  it('preserves inserted and removed records when a changed record still has its lookup key', () => {
    const a = '{id:"A",amount:1}', b = '{id:"B",amount:1}', c = '{id:"C",amount:3}'
    const source = (...rows: string[]) => 'const data=[' + rows.join(',') + '];const find=k=>data.find(r=>r.id===k)'
    const base = source(a, b)
    for (const returned of [source(a), source(c, b, a)]) {
      const plan = planProgramScriptMerge(base, base.replace('amount:1', 'amount:9'), returned)
      expect(plan.conflicts).toEqual([])
      expect(mergedDocumentSource(plan)).toBe(returned.replace(a, a.replace(':1', ':9')))
    }
  })

  it('keeps the local variable with its use when an external helper replaces a conditional', () => {
    const original = `const title = '星光工坊'
const limit = 3
function update(n: number) {
  const left = limit - n
  return left < 0 ? '现场候补' : '可以报名'
}
const submit = (n: number) => n <= limit`
    const mine = original.replace('星光工坊', '光学实验室').replace('现场候补', '南门候补')
    const incoming = `const title = '星光工坊'
const limit = 3
function trial(n: number) { return n > limit ? '去北廊' : '可以报名' }
function update(n: number) { return trial(n) }
const submit = (n: number) => trial(n)`
    const plan = planProgramMemberMerge('src/main.ts', original, mine, incoming)
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(mine)
    for (const h of plan.conflicts) h.resolution = h.remote
    expect(mergedDocumentSource(plan)).toBe(incoming.replace('星光工坊', '光学实验室'))
  })

  it.each(['html', 'module'] as const)('follows both lists by key after row and property reordering in %s', kind => {
    const wrap = (text: string) => kind === 'html' ? '<script type="module">' + text + '</script>' : text
    const plan = planProgramScriptMerge(wrap(base), wrap(local), wrap(remote), kind)
    expect(plan.conflicts).toEqual([])
    expect(mergedDocumentSource(plan)).toBe(wrap(expected))
  })

  it('keeps non-overlapping changes when two authors moved the same x coordinate', () => {
    const plan = planProgramScriptMerge(base, local, remote.replace('530', '380'))
    expect(plan.conflicts).toMatchObject([{ label: 'pins · id:"east" · x', base: '530', local: '749', remote: '380' }])
    expect(mergedDocumentSource(plan)).toBe(expected)
    plan.conflicts[0].resolution = '380'
    expect(mergedDocumentSource(plan)).toBe(expected.replace('749', '380'))
  })

  it.each(['html', 'module'] as const)('does not use an identical sibling as the common version in %s', kind => {
    const wrap = (text: string) => kind === 'html'
      ? '<script type="module">' + text + '</script><script type="module">' + base + '</script>'
      : 'function hall(){' + text + '}\nfunction second(){' + base + '}'
    const plan = planProgramScriptMerge(wrap(base), wrap(local), wrap(remote), kind)
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(wrap(local))
    plan.conflicts[0].resolution = plan.conflicts[0].remote
    expect(mergedDocumentSource(plan)).toBe(wrap(remote))
  })

  it('retains the whole ambiguous list for choice and still merges unrelated edits', () => {
    const duplicate = (text: string) => text.replaceAll('"west"', '"east"')
    const plan = planProgramScriptMerge(duplicate(base), duplicate(local), duplicate(remote))
    expect(plan.conflicts).toHaveLength(2)
    expect(mergedDocumentSource(plan)).toBe(duplicate(local).replace('#ffce72', '#fa9076'))
  })
})
