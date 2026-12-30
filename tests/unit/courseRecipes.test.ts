import { expect, it } from 'vitest'
import { courseSubmission } from '../../src/main/workbench/execution/coursePage'
import { choosePreset, chooseRecipe, coursePresets, pageRecipes, resolveRoute, type Recipe, type Preset } from '../../src/main/workbench/execution/courseRecipes'

function assembled(result:ReturnType<ReturnType<typeof courseSubmission>['body']>) {
  if (typeof result === 'string') throw new Error('Expected a composed course')
  return result.parts
}

it('uses structure and author overrides rather than the subject or words in a title', () => {
  const a = {title:'任务地图 · 实验台',main:'<p>甲</p>'}
  expect(resolveRoute('course',{pages:[a]})).toBe('deck')
  expect(resolveRoute('course',{pages:[a,{chapter:'乙'}]})).toBe('sections')
  expect(resolveRoute('course',{pages:[{...a,paths:{乙:'丙'}}]})).toBe('story')
  const graph = {pages:[{...a,paths:{乙:'丙'}}]}
  expect(resolveRoute('quest',graph)).toBe('story')
  expect(resolveRoute('quest',{...graph,nav:'sections'})).toBe('sections')
  expect(resolveRoute('course',{pages:[a],lab:{}})).toBe('lab')
  expect(resolveRoute('reading',{nav:'linear',pages:[{chapter:'甲'}]})).toBe('linear')
  expect(chooseRecipe({main:'<svg></svg>',aside:'甲'},'story').id).toBe('panorama')
  expect(chooseRecipe({main:'<svg></svg>',frame:'split'},'story').id).toBe('split')
  expect(chooseRecipe({main:'甲',steps:['乙'],choices:[{}]},'sections').stepsWithScene).toBe(true)
})

it('mounts the same measurement surface independently from classroom navigation', () => {
  const lab = {axis:'时刻',values:[0,1],series:[{label:'测量值',values:[2,3]}]}
  const input = {title:'实验',pages:[{title:'观察'},{title:'讨论'}],lab}
  for (const flow of ['sections','linear'] as const) {
    const author = courseSubmission(flow,'index.html')
    const html = assembled(author.body(JSON.stringify(input)))[0]!.body
    expect(html).toContain('data-nav="'+flow+'"')
    expect(html).toContain('data-bench>')
    expect(html).toContain('data-values="2,3"')
    expect(String(html).includes('aria-label="教学板块"')).toBe(flow==='sections')
  }
})

it('keeps the author in control of the lesson and avoids invalid comparisons', () => {
  const tool=courseSubmission('lab','index.html')
  const pages=[{title:'我的任务',main:'<p>比较</p>'}]
  const series=[{label:'甲 / 米',values:[0,1]},{label:'乙 / 米',values:[0,2]}]
  const lab={axis:'时刻',values:[0,3],series}
  const build=(args:object)=>assembled(tool.body(JSON.stringify({title:'课',pages,lab,...args})))[0]!.body
  expect(build({})).toContain('我的任务')
  expect(build({})).not.toContain('截取一段证据')
  expect(build({})).toContain('data-preset="instrument"')
  const custom = build({custom:{theme:'chalk',pages:[{title:'自选',main:'我来示范'}]}})
  expect(custom).toContain('data-preset="instrument"')
  expect(custom).toContain('我来示范')
  expect(custom).toContain('KaiTi')
  expect(custom).not.toContain('我的任务')
  const withStyle = build({pages:undefined, custom:{theme:'studio',css:'.outer{color:blue}'}})
  expect(withStyle).toContain('截取一段证据')
  expect(withStyle).toContain('.outer{color:blue}')
  expect(build({lab:{...lab,series:[series[0],{...series[1],label:'乙 / 秒'}]}})).toContain('class="c-lab"')
  const raw='<!doctype html><h1>自制</h1>'
  expect(tool.body(JSON.stringify({title:'自制',pages:[{title:'一',main:raw}]}))).toBe(raw)
  expect(tool.body(JSON.stringify({title:'自制',lab,custom:{pages:[{title:'一',main:raw}]}}))).toBe(raw)
})

it('sends only the selected illustration and keeps an unspecified context neutral', () => {
  const author=courseSubmission('lab','index.html')
  const lab={axis:'时刻 / 时',values:[2,3,5],series:[{label:'甲 / ℃',values:[2,5,1]},{label:'乙 / ℃',values:[1,3,5]}]}
  const page=(args:object)=>assembled(author.body(JSON.stringify({title:'山里的一杯水',lab:{...lab,...args}})))[0]!.body
  expect(page({})).toContain('rc-rule')
  expect(page({})).not.toContain('cv-plate')
  expect(page({scene:'landscape',forecast:true})).toContain('data-guided data-forecast')
  const mixed=assembled(author.body(JSON.stringify({title:'短课',lab:{...lab,forecast:true},custom:{pages:[{title:'先讨论'},{title:'自己取证'}]}})))[0]!.body
  expect(mixed).toContain('先讨论')
  expect(mixed).toContain('aria-label="双轨记录仪" data-forecast')
  expect(mixed).not.toContain('data-guided data-forecast')
  const art=page({scene:['covered','open']})
  expect(art).toContain('cv-plate')
  expect(art).not.toContain('rc-rule')
  expect(page({scene:'unknown'})).toContain('rc-rule')
  const series=lab.series.map((m,i)=>({...m,label:i?'容器（隔热）':'容器（普通）'}))
  const cups=page({series,scene:['covered','open']})
  expect(cups).toContain('cv-plate')
  expect(cups).toContain('<th>容器（隔热） / ℃</th>')
  const twoUnits=page({series,axis:'距离',axisUnit:'米',valueUnit:'克'})
  expect(twoUnits).toContain('<th>距离 / 米</th><th>容器（普通） / 克</th>')
  expect(page({series,axis:'用时',unit:'秒',scene:['open','open']})).toContain('<th>用时 / 秒</th><th>容器（普通） / ℃</th>')
  expect(page({scene:['open','covered'],series:[series[0],{...series[1],label:'乙 / ℉'}]})).toContain('class="c-lab"')
})

it('keeps hundreds of local alternatives out of the author interface and only ships selected styles', () => {
  const tool = () => courseSubmission('sections','index.html')
  const before = tool().tool
  // Synthetic shape combinations, not a claim of 512 distinct published designs.
  const extra:Recipe[] = Array.from({length:512},(_,n) => ({
    id:'variant-'+n,
    when:{nav:'sections',choices:!!(n&1),order:!!(n&2),steps:!!(n&4),picture:!!(n&8),
      compare:!!(n&16),paths:!!(n&32),aside:!!(n&64),quote:!!(n&128),table:!!(n&256)},
    css:'.probe-'+n+'{color:teal}',
  }))
  const page = {title:'甲',chapter:'乙',main:'<table></table>',aside:'丙',steps:['丁'],choices:[{html:'戊'}]}
  const wanted = 256+64+4+1
  const saved = pageRecipes.length
  try {
    pageRecipes.push(...extra)
    expect(tool().tool).toEqual(before)
    expect(chooseRecipe(page,'sections').id).toBe('variant-'+wanted)
    expect(chooseRecipe(page,'sections',[...pageRecipes].reverse()).id).toBe('variant-'+wanted)
    expect(chooseRecipe({...page,frame:'stack'},'sections').id).toBe('stack')
    const html = String(assembled(tool().body(JSON.stringify({title:'测试',pages:[page]})))[0]!.body)
    expect(html.match(/\.probe-\d+/g)).toEqual(['.probe-'+wanted])
    expect(html).toContain('丁')
    expect(html).toContain('戊')
  } finally { pageRecipes.length = saved }
})

it('selects a matching whole course without sending the library to the author', () => {
  const examples = Array.from({length:512},(_,i):Preset=>({
    id:'option-'+i,theme:'field',css:'.only-'+i+'{color:blue}',
    when:{nav:i&256?'story':'deck',artwork:!!(i&1),branch:!!(i&2),chapters:!!(i&4),
      assessment:!!(i&8),lab:!!(i&16),single:!!(i&32),long:!!(i&64),custom:!!(i&128)},
  }))
  const data = {pages:[{title:'甲',main:'出发',paths:{走:'乙'}},{title:'乙'}],title:'无图故事'}
  const before = courseSubmission('course','index.html').tool
  expect(choosePreset('course',data).id).toBe('theatre')
  const length = coursePresets.length
  try {
    coursePresets.push(...examples)
    const submit = courseSubmission('course','index.html')
    expect(submit.tool).toEqual(before)
    expect(choosePreset('course',data,[...coursePresets].reverse()).id).toBe('option-258')
    expect(String(assembled(submit.body(JSON.stringify(data)))[0]!.body).match(/\.only-\d+/g)).toEqual(['.only-258'])
    expect(choosePreset('course',{...data,pages:[{...data.pages[0],main:'<img alt="图">'}]}).id).toBe('option-291')
  } finally { coursePresets.length = length }
})

it('keeps custom styling, scripts and nested scene paths when composing a course', () => {
  const args = {title:'风',pages:[{chapter:'开场',title:'一',paths:{'甲':'三','乙':'二'}},
    {title:'二',main:'<canvas id="custom"></canvas>'},{title:'三',paths:{}}],
    nav:'sections',theme:'press',css:'#custom{display:block}',script:'window.author = 1'}
  const author = courseSubmission('reading','src/index.html',true)
  const schema = author.tool.inputSchema
  for (const name of ['paths','chapter']) expect(schema).toHaveProperty('properties.pages.items.properties.'+name)
  expect(schema).toHaveProperty('properties.lab')
  const parts = assembled(author.body(JSON.stringify(args)))
  expect(parts.map(p => p.to)).toEqual(['src/index.html','src/lesson.css','src/lesson.js'])
  expect(parts[0]!.body).toContain('data-to="2">甲')
  expect(parts[0]!.body).toContain('id="custom"')
  expect(parts[1]!.body).toContain(args.css)
  expect(parts[2]!.body).toContain(args.script)
})

it('combines one manuscript with different stages without rewriting its navigation or custom media', () => {
  const pages = [{title:'甲',chapter:'东',order:['a','b']},{title:'乙',chapter:'西'}]
  const render=(args:object)=>String(assembled(courseSubmission('course','index.html').body(JSON.stringify({
    title:'出发',pages,grade:2,setting:'coast',...args,
  })))[0]!.body)
  expect(render({})).toContain('data-look="pop" data-stageview="landmarks"')
  expect(render({nav:'linear',grade:8})).toContain('data-look="paper" data-stageview="panorama"')
  const packs=render({group:{total:11,size:3},script:'window.keep=true'})
  expect(packs).toContain('window.keep=true')
  expect(packs).toContain('data-stageview="manipulate"')
  expect(packs).not.toContain('class="coast"')
  expect(render({setting:undefined,group:{total:11,size:0}})).toContain('data-stageview="plain"')
  for (const override of [{theme:'chalk'},{script:'window.keep=true'},{pages:[{title:'图',main:'<canvas></canvas>'}]}])
    expect(render({setting:undefined,...override})).not.toContain('data-stageview=')
})

it('keeps a single measurement table and defers to explicit forecasting or other scales', () => {
  const data = {axis:'分钟',values:[1,2,3],scene:['covered','open'],
    series:[{label:'甲',values:[15,12,7]},{label:'乙',values:[15,10,6]}]}
  const build=(grade:number,args:object={})=>String(assembled(courseSubmission('lab','index.html').body(
    JSON.stringify({title:'比较',grade,lab:{...data,...args}})))[0]!.body)
  const touch = build(4)
  expect(touch).toContain('data-stageview="touch"')
  expect(touch.match(/<table>/g)).toHaveLength(1)
  for (const other of [build(9),build(4,{forecast:true}),build(4,{valueUnit:'℉'})])
    expect(other).not.toContain('data-stageview="touch"')
})

it('retains an explicit setting together with an existing theme and local controls', () => {
  const build = (setting?:string) => String(assembled(courseSubmission('linear','index.html').body(JSON.stringify({
    title:'朗读',theme:'press',setting,css:'article{color:#182538}',script:'window.note=1',
    pages:[{title:'一',main:'<article>朗读</article>'},{title:'二',main:'<button>改读</button>'}],
  })))[0]!.body)
  const mixed = build('library')
  expect(mixed).toContain('data-look="press" data-stageview="inset"')
  expect(mixed).toContain('class="bookroom"')
  expect(mixed).toContain('window.note=1')
  expect(mixed).toContain('<button>改读</button>')
  expect(build()).not.toContain('data-stageview=')
})

it('shows complete text comparisons and ships the image slider only for artwork or explicit swipe', () => {
  const render = (main:string,compare:string,frame?:string) => String(assembled(courseSubmission('reading','index.html').body(
    JSON.stringify({title:'比较',pages:[{title:'同读',main,compare,frame}]})))[0]!.body)
  const pair = render('<p>甲</p>','<blockquote>乙</blockquote>')
  expect(pair).toContain('class="c-parallel"')
  expect(pair).not.toContain('function split(value)')
  expect(pair).not.toContain('const progress = activity')
  expect(render('<svg></svg>','<svg></svg>')).toContain('class="c-divider"')
  expect(render('甲','乙','swipe')).toContain('function split(value)')
})

it('keeps art direction optional and assembles only the requested activities', () => {
  const tool = courseSubmission('practice','index.html')
  const form = tool.tool.inputSchema
  expect(form.required).toEqual(['title','pages'])
  expect(form).not.toHaveProperty('properties.theme')
  expect(form).toHaveProperty('properties.custom.properties.script')
  const build = (pages:object[],custom?:object) => String(assembled(tool.body(JSON.stringify({title:'课程',grade:2,pages,custom})))[0]!.body)
  const choices = [{label:'甲',correct:true},{label:'乙'},{label:'丙',correct:true}]
  const auto = build([{title:'选',choices}],{css:'.mark{color:red}'})
  expect(auto).toContain('data-look="pop"')
  expect(auto).toContain('data-pick="multi"')
  expect(auto).not.toContain('function refreshOrder')
  expect(build([{title:'圈',choices,pick:'inline',minCorrect:1}])).toContain('data-min-correct="1"')
  expect(build([{title:'选',choices,minCorrect:4}])).not.toContain('data-min-correct=')
  const manual = build([{title:'圈',main:'甲乙丙',choices,pick:'inline'},{title:'排',order:['甲','乙']}],
    {nav:'linear',script:'window.mine = 1',theme:'studio'})
  expect(manual).toContain('data-pick="inline"')
  expect(manual).toContain('data-nav="linear"')
  expect(manual).toContain('window.mine = 1')
  expect(manual).toContain('function refreshOrder')
  expect(manual).not.toContain('function split(value)')
  const simple = build([{title:'读',main:'<div>读一读</div>'}])
  expect(simple).not.toContain('function circleWords')
  for (const html of [simple,manual,auto]) for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
    expect(() => new Function(script[1]!)).not.toThrow()
})

it('changes only the renderer for a manually assigned course and keeps the authored page exit', () => {
  const args = JSON.stringify({title:'材料', pages:[
    {title:'读数', chart:{xLabel:'时刻', x:[1,3], series:[{label:'测量值', values:[2,8]}]}},
    {title:'问题', main:'甲乙', pick:'inline', choices:[{label:'甲',correct:true},{label:'乙'}]},
  ]})
  const free = '<!doctype html><title>我的课堂</title><canvas></canvas>'
  const form = courseSubmission('course','index.html',false,'fixed-1').tool
  for (const edition of ['fixed-1','fixed-2','fixed-3','meta-1','meta-2','meta-3'] as const) {
    const author = courseSubmission('course','index.html',false,edition)
    expect(author.tool).toEqual(form)
    expect(form.inputSchema.required).toEqual(['title','pages'])
    expect(form.inputSchema).not.toHaveProperty('properties.fullPage')
    expect(author.body(JSON.stringify({title:'课堂',pages:[{title:'全课',main:free}]}))).toBe(free)
    expect(author.body(JSON.stringify({fullPage:free}))).toBe(free)
    const html=String(assembled(author.body(args))[0]!.body)
    expect(html).toContain('data-edition=')
    expect(html).toContain('class="c-chart"')
    expect(html).toContain('data-pick="inline"')
    for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(()=>new Function(script[1]!)).not.toThrow()
  }
})
