// @vitest-environment node
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { productionParts } from '../../src/main/workbench/execution/productionWorkflow'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { courseSubmission } from '../../src/main/workbench/execution/coursePage'
import { sharedPageSource } from '../../src/core/v2/sharedPageSource'

const source = '<!doctype html><meta charset="utf-8"><button>预测</button><!--AUTHOR_ONLY-->'
const create = { name: 'produce', input: { action: 'create', to: 'lesson.html', trial: true } }
const tryIt = { name: 'run', input: { detail: 'state', input: [
  { target: '预测' }, { target: '揭晓', expect: '叶片朝光弯曲' },
] } }

function classroom() {
  const actions: string[] = []
  const preview: HostToolServices['htmlActions'] = {
    execute: async (_, { documentId, epoch, revision }, action) => {
      const applied = action.name === 'html.click'
      if (applied) actions.push((action.input as { handle: string }).handle)
      const label = action.name === 'html.reload' ? '重读到已交的观察单' : ['预测', '揭晓', '叶片朝光弯曲'][actions.length]
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision, loadId: 'lesson' },
        viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [], structure: [label!],
        elements: [{ handle: 'step-' + actions.length, tag: 'button', role: 'button', label, text: label,
          interactive: true, editable: false, visible: true }],
        ...(applied && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' } }) }
    },
    readResource: async () => { throw Error('state only') },
  }
  return { actions, preview }
}

const inquiry = { action: 'create', to: 'lesson.html', layout: 'inquiry' } as const
const activity = '<header><h1>向光性</h1></header><main><button id="predict">预测</button></main><aside>揭晓</aside>'
  + '<script>document.querySelector("#predict").onclick = e => e.target.textContent = "叶片朝光弯曲"</script>'

it('offers the inquiry layout and saves the author fragment and script in a standalone lesson', async () => {
  const { preview } = classroom()
  const job = { name: 'produce', input: inquiry }
  const { send, requests, workspaceRoot } = await creationWorkspace(i => [job, activity][i - 1] ?? '已保存。',
    undefined, true, preview, true)
  const run = await send('制作向光性互动课件。')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests[0].tools?.find(t => t.name === 'produce')?.inputSchema).toHaveProperty('properties.layout')
  const author = requests[1].messages.map(m => m.content).join('\n')
  expect(requests[1].tools?.map(t => t.name)).toEqual(['fillInquiry'])
  const schema = requests[1].tools?.[0]?.inputSchema
  expect(schema).not.toHaveProperty('properties.css')
  expect(schema).toHaveProperty('properties.script')
  expect(JSON.stringify(requests[1])).not.toContain('data:image/webp')
  expect(requests[1].messages.find(m => m.role === 'user')?.content).toBe('制作向光性互动课件。')
  expect(author).not.toContain('新建 "lesson.html"')
  const html = await readFile(join(workspaceRoot, inquiry.to), 'utf8')
  expect(html).toMatch(/<!doctype html>/i)
  expect(html).toContain('data-layout="inquiry"')
  expect(html).toContain('data:image/webp;base64,')
  expect(html).toContain(activity)
})

it('leaves complete documents, unstyled fragments and edits under author control', () => {
  const root = resolve('.')
  expect(productionParts(source, inquiry, root)[0]?.body).toBe(source)
  expect(productionParts(activity, { action: 'create', to: inquiry.to }, root)[0]?.body).toBe(activity)
  const edits = [{ old: '预测', text: '先预测' }]
  expect(productionParts(JSON.stringify(edits), { ...inquiry, action: 'edit' }, root)[0]?.body).toEqual(edits)
})

it('ships point-and-explain controls only for opt-in objects, without sending the runtime to the author', async () => {
  const pick = '<main><button data-feedback="再看一次">甲</button><button data-correct="true" data-feedback="因为…">乙</button></main><aside>选一个</aside>'
  const { send, requests, workspaceRoot } = await creationWorkspace(i =>
    [{ name: 'produce', input: inquiry }, pick][i - 1] ?? '已保存。', undefined, true, classroom().preview, true)
  const run = await send('创作一个有讲解的点选课件。')
  expect(run.status).toBe('completed')
  const instructions = JSON.stringify(requests[1])
  expect(instructions).toContain('choices')
  expect(instructions).not.toContain('data-inquiry-review')
  const html = await readFile(join(workspaceRoot, inquiry.to), 'utf8')
  expect(html).toContain(pick)
  expect(html).toContain('<div data-inquiry-review')
  expect((html.match(/再看一次/g) ?? [])).toHaveLength(1)
  expect(productionParts(source + pick, inquiry, workspaceRoot)[0]?.body).toBe(source + pick)
  const custom = activity + '<script>const example = \'<button data-correct="true" data-feedback="yes">\'</script>'
  const independent = productionParts(custom, inquiry, workspaceRoot)[0]?.body
  expect(independent).toContain(custom)
  expect(independent).not.toContain('data-inquiry-review')
})

it('assembles the selected lesson from one terminal content response and no runtime prompt', async () => {
  const input = { title: 'A < B', main: '<p>看图</p>', aside: '<h2>哪个更大？</h2>',
    choices: [{ html: '甲', correct: false, feedback: '再看 "A" < B' }, { html: '乙', correct: true, feedback: '对' }] }
  const { send, requests, workspaceRoot } = await creationWorkspace(i =>
    [{ name: 'produce', input: inquiry }, { name: 'fillInquiry', input }][i - 1] ?? '已保存。', undefined, true, classroom().preview, true)
  const run = await send('制作互动课件。')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests.map(r => r.selection.parameters?.tool_choice)).toEqual([undefined, 'required', undefined])
  expect(JSON.stringify(requests[1])).not.toContain('delivery-note')
  const html = await readFile(join(workspaceRoot, inquiry.to), 'utf8')
  expect(html).toContain('<h1>A &lt; B</h1>')
  expect(html).toContain('<main>' + input.main + '</main>')
  expect(html).toContain('data-feedback="再看 &quot;A&quot; &lt; B" data-correct="false">甲</button>')
  expect(html).toContain('data-feedback="对" data-correct="true">乙</button></aside>')
  expect(html).toContain('<div data-inquiry-review')
})

it('applies the inquiry layout only to the declared project entry', () => {
  const manuscript = '<<<file other.html>>>\n' + activity + '\n<<<file lesson.html>>>\n' + activity
  const parts = productionParts(manuscript, { ...inquiry, project: true }, resolve('.'))
  expect(parts[0]).toEqual({ to: 'other.html', body: activity })
  expect(parts[1]?.body).toContain('data-layout="inquiry"')
  expect(parts[1]?.body).toContain(activity)
})

it('assembles an editable multi-page course and exports the same activities with no design round-trip', async () => {
  const job = { name: 'produce', input: {action:'create',to:'source/index.html',project:true,offline:'lesson.html',layout:'explore'} }
  const input = {title:'光影',theme:'studio',pages:[
    {title:'猜一猜',main:'<p>朝哪里移动？</p>',choices:[{html:'左',correct:true,feedback:'看光源'}]},
    {title:'自己试',main:'<input type="range" id="lamp">',steps:['从左起','向右移']},
    {title:'说一说',main:'<textarea></textarea>',pick:'check',choices:[{label:'不变'},{label:'改变',correct:true}]},
  ],script:'document.getElementById("lamp").oninput = e => e.target.title=e.target.value'}
  const {send,requests,workspaceRoot} = await creationWorkspace(i =>
    [job,{name:'composeCourse',input}][i-1] ?? '已交付。', undefined, true, classroom().preview, true)
  const run = await send('制作完整光影互动课，保留分件并另交独立页。')
  expect(run.status,JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools?.map(t=>t.name)).toEqual(['composeCourse'])
  expect(JSON.stringify(requests[1])).not.toContain('data:image')
  expect(JSON.stringify(requests[2].messages)).toContain('第 2 页用“展开下一步”')
  const entry = await readFile(join(workspaceRoot,job.input.to),'utf8')
  expect(sharedPageSource(entry)?.pages.map(p=>p.title)).toEqual(input.pages.map(p=>p.title))
  expect(entry).toContain('data-predict')
  expect(await readFile(join(workspaceRoot,'source/lesson.js'),'utf8')).toContain(input.script)
  const offline = await readFile(join(workspaceRoot,'lesson.html'),'utf8')
  expect(offline).toContain('向右移')
  expect(offline).toContain('data-pick="check"')
  expect(offline).toContain('class="c-submit"')
  expect(offline).not.toContain('src="lesson.js"')
})

it('builds a named section course in a single author turn without a catalog lookup', async () => {
  const job = { name:'produce', input:{action:'create',to:'index.html',layout:'sections'} }
  const input = {title:'看与说',pages:[
    {title:'活动一',chapter:'看图',main:'图'},
    {title:'活动二',steps:['比较']},
    {title:'活动三',chapter:'说说看',aside:'试说'},
  ]}
  const {send,requests,workspaceRoot} = await creationWorkspace(i =>
    [job,{name:'composeCourse',input}][i-1] ?? '已交付。', undefined,true,classroom().preview,true)
  expect((await send('做一个可以从两个环节任选开始的互动课堂。')).status).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests.map(r=>r.selection.parameters?.tool_choice)).toEqual([undefined,undefined,undefined])
  const html = await readFile(join(workspaceRoot,'index.html'),'utf8')
  expect(html).toContain('<button data-to="2">说说看</button>')
  expect(html).not.toContain('<dialog class="c-menu"')
  expect(sharedPageSource(html)?.pages.map(p => p.title)).toEqual(input.pages.map(p => p.title))
})

it('accepts a repeated standalone destination without manufacturing a second project', async () => {
  const job = {name:'produce',input:{action:'create',to:'index.html',offline:'index.html',layout:'quest'}}
  const input = {title:'抉择',pages:[{title:'开始',paths:{向前:'结果'}},{title:'结果',paths:{}}]}
  const {send,workspaceRoot,requests} = await creationWorkspace(i=>
    [job,{name:'composeCourse',input}][i-1] ?? '已保存。',undefined,true,classroom().preview,true)
  expect((await send('按自己的决定推进故事，离线看。')).status).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(await readFile(join(workspaceRoot,'index.html'),'utf8')).toContain('data-nav="story"')
})

it('offers measurement directly and assembles an editable experiment from data without authored controls', async () => {
  const job = {name:'produce',input:{action:'create',to:'index.html',layout:'lab'}}
  const input = {title:'河流',lab:{axis:'时刻',values:[0,2,5],series:[
    {label:'左岸 / 米',values:[1,3,4]},{label:'右岸 / 米',values:[2,3,5]},
  ]}}
  const {send,workspaceRoot,requests} = await creationWorkspace(i=>
    [job,{name:'recordExperiment',input}][i-1] ?? '已保存。',undefined,true,classroom().preview,true)
  const run=await send('比较两组实测水位变化并用选定的区间判断。')
  expect(run.status,JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools?.map(t=>t.name)).toEqual(['recordExperiment'])
  expect(requests[1].tools?.[0]?.inputSchema.required).toEqual(['title','lab'])
  expect(requests[1].tools?.[0]?.inputSchema).toHaveProperty('properties.lab.required',['axis','values','series'])
  const html=await readFile(join(workspaceRoot,'index.html'),'utf8')
  expect(html).toContain('data-preset="instrument"')
  expect(html).toContain('<tr><th>5</th><td>4</td><td>5</td></tr>')
  expect(sharedPageSource(html)?.pages).toHaveLength(4)
})

it('edits a custom experiment from its current data, panels and author code without rereading the instrument', async () => {
  const built = courseSubmission('lab','lesson.html').body(JSON.stringify({
    title:'双线记录', lab:{axis:'站点',values:[1,2,3],series:[{label:'北',values:[6,7,3]},{label:'南',values:[9,2,1]}]},
    custom:{pages:[{title:'取样',main:'<output id="mark">原说明</output>'}],
      css:'#mark{color:teal}',script:"document.addEventListener('labchange',e=>document.getElementById('mark').value=e.detail.i)"},
  }))
  if (typeof built === 'string') throw Error('expected assembled course')
  const current = built.parts[0]!.body.replace('原说明','手改说明')
  const edit = {name:'produce',input:{action:'edit',to:'lesson.html'}}
  const patch = JSON.stringify([{old:'手改说明',text:'站点编号'}])
  const {send,requests,workspaceRoot} = await creationWorkspace(i=>[edit,patch][i-1] ?? '已改。',undefined,true,classroom().preview,true)
  await writeFile(join(workspaceRoot,'lesson.html'),current)
  expect((await send('把 lesson.html 中取样的说明改成站点编号。')).status).toBe('completed')
  const source = requests[1].messages.map(m=>m.content).join('\n')
  expect(source).toContain('手改说明')
  expect(source).toContain('#mark{color:teal}')
  expect(source).toContain("document.addEventListener('labchange',e=>")
  expect(source).toContain('<tr><th>2</th><td>7</td><td>2</td></tr>')
  expect(source).not.toContain('function reportReading()')
  expect(await readFile(join(workspaceRoot,'lesson.html'),'utf8')).toBe(current.replace('手改说明','站点编号'))
})

it('retains the chosen course when the source project is named by folder and a separate offline page', async () => {
  const job = {name:'produce',input:{action:'create',to:'源工程',offline:'index.html',layout:'sections'}}
  const input = {title:'实验',pages:[{title:'一',chapter:'观察'},{title:'二',chapter:'验证'}]}
  const {send,workspaceRoot,requests} = await creationWorkspace(i=>
    [job,{name:'composeCourse',input}][i-1] ?? '已保存。',undefined,true,classroom().preview,true)
  const run = await send('课堂板块可以任选，离线看。')
  expect(run.status,JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests[1].tools?.map(t=>t.name)).toEqual(['composeCourse'])
  expect(requests[1].tools?.[0]?.inputSchema.required).toEqual(['title','pages'])
  for (const file of ['源工程/index.html','index.html']) {
    expect(await readFile(join(workspaceRoot,file),'utf8')).toContain('<button data-to="1">验证</button>')
  }
})

it.each([true,false])('keeps a custom project with a preface when the author opts out of assembly (form %s)', async form => {
  const job = {name:'produce',input:{action:'create',to:'index.html',project:true,layout:'course'}}
  const result = '这份课件使用自定场景。\n\n<<<file index.html>>>\n' + source + '\n<<<file data.js>>>\nconst data = [1,2]'
  const {send,workspaceRoot} = await creationWorkspace(i=>[job,form ? {name:'composeCourse',input:{title:'自制',pages:[{title:'折纸',main:result}]}} : result][i-1] ?? '已保存。',undefined,true,classroom().preview,true)
  expect((await send('用自定场景交折纸课。')).status).toBe('completed')
  expect(await readFile(join(workspaceRoot,'index.html'),'utf8')).toBe(source)
  expect(await readFile(join(workspaceRoot,'data.js'),'utf8')).toBe('const data = [1,2]')
})

it('lets authors opt out after selection and bypasses layouts for unselected work', async () => {
  for (const layout of ['course','lab','inquiry',undefined]) {
    const job = {name:'produce',input:{action:'create',to:'index.html',layout}}
    const result = layout === 'inquiry' ? {name:'fillInquiry',input:{fullPage:source}}
      : layout === 'course' ? {name:'composeCourse',input:{title:'自制',pages:[{title:'折纸',main:source}]}} : source
    const {send,requests,workspaceRoot} = await creationWorkspace(i=>[job,result][i-1] ?? '已保存。',undefined,true,classroom().preview,true)
    const run = await send('按我的设计自制一份折纸互动网页。')
    expect(run.status).toBe('completed')
    expect(await readFile(join(workspaceRoot,'index.html'),'utf8')).toBe(source)
    if (layout === 'lab') expect(requests[1].selection.parameters?.tool_choice).toBeUndefined()
    if (!layout) expect(requests[1].tools?.length ?? 0).toBe(0)
  }
})

it('recognizes the authored page or fragment inside a single delivery fence before layout', () => {
  const deliver = (html: string) => productionParts('\n```html\r\n' + html + '\r\n```\n', inquiry, resolve('.'))[0]?.body
  expect(deliver(source)).toBe(source)
  const wrapped = '\n```html\r\n' + source + '\r\n```\n'
  const course = {...inquiry,layout:'reading' as const}
  expect(productionParts(wrapped,course,resolve('.'))[0]?.body).toBe(source)
  const comment = '保留原文' + wrapped
  expect(productionParts(comment,course,resolve('.'))[0]?.body).toBe(comment)
  expect(deliver(activity)).toBe(productionParts(activity, inquiry, resolve('.'))[0]?.body)
})

it('keeps the saved lesson in the short handoff through actual student input', async () => {
  const { actions, preview } = classroom()
  const query = { name: 'run', input: { query: '预测' } }
  const mixed = { name: 'run', input: { ...tryIt.input, query: '预测' } }
  const { send, requests, workspaceRoot } = await creationWorkspace(i => [create, source, mixed, query, tryIt][i - 1] ?? '已看到变化。',
    undefined, true, preview, true)
  const run = await send('制作向光性互动课件，请试一下学生的预测和揭晓。')
  const handoff = requests[2]!
  expect(handoff.tools?.map(t => t.name)).toContain('run')
  expect(handoff.messages.map(m => m.content).join('\n')).toMatch(/课件当前视口控件.*"label":"预测"/)
  expect(JSON.stringify(handoff.tools?.find(t => t.name === 'run'))).not.toMatch(/argv|question|"page"/)
  expect(requests[3]?.tools).toEqual(handoff.tools)
  expect(JSON.stringify(requests[3]?.messages)).toContain('本组输入未发出')
  expect(requests[4]?.tools).toEqual(handoff.tools)
  expect(run.tools.find(t => t.call.name === 'view.observe' && t.origin !== 'host')?.call.input)
    .toMatchObject({ path: join(workspaceRoot, 'lesson.html'), query: '预测', detail: 'state' })
  expect(actions, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result]))).toEqual(['step-0', 'step-1'])
  const response = JSON.stringify(requests[5]?.messages)
  expect(response).toContain('工作流回执')
  expect(response).toContain('叶片朝光弯曲')
  expect(response).toContain('matched')
  expect(response).not.toContain('AUTHOR_ONLY')
  expect(run.status).toBe('completed')
})

it('allows a trial before repair and keeps the old observation distinct in the saved handoff', async () => {
  const { actions, preview } = classroom()
  const reference = { name: 'run', input: { page: 'reference.html', size: [390, 844], detail: 'state' } }
  const first = { name: 'run', input: { page: 'lesson.html', detail: 'state', input: [{ target: '预测' }] } }
  const job = { name: 'produce', input: { action: 'repair', to: 'lesson.html', lesson: true } }
  const patch = JSON.stringify([{ old: 'AUTHOR_ONLY', text: '改好' }])
  const next = { name: 'run', input: { detail: 'state', input: [{ target: '揭晓' }] } }
  const reload = { name: 'run', input: { page: 'lesson.html', reload: true, detail: 'state' } }
  const load = { name: 'tools.load', input: { names: ['run'] } }
  const { send, requests, workspaceRoot } = await creationWorkspace(i => [load, reference, first, next, reload, job, patch][i - 1] ?? '已改。',
    undefined, true, preview, true)
  await writeFile(join(workspaceRoot, 'reference.html'), '<p>参考稿</p>')
  await writeFile(join(workspaceRoot, 'lesson.html'), source)
  const run = await send('先看参考稿，再在 lesson.html 点预测、揭晓并刷新检查读档，最后修正说明。')
  expect(JSON.stringify(requests[1]?.tools?.find(t => t.name === 'run'))).toContain('page')
  const viewed = run.tools.find(t => t.call.name === 'view.observe' && !t.origin)
  expect(viewed?.call.input).toMatchObject({ path: 'reference.html', viewport: { width: 390, height: 844 } })
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  expect(checks[0]?.call.input).toMatchObject({ viewport: { width: 1280, height: 800 } })
  expect(checks[1]?.call.input).not.toHaveProperty('viewport')
  expect(actions).toEqual(['step-0', 'step-1'])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const handoff = requests.at(-1)!.messages.map(m => m.content).join('\n')
  expect(handoff).toMatch(/历史观察.*"visible":"叶片朝光弯曲"/)
  expect(handoff).toMatch(/历史观察.*"reload":\{"visible":"重读到已交的观察单"/)
  expect(handoff).toContain(encodeURIComponent(checks[2]!.callId))
  expect(handoff).not.toContain('AUTHOR_ONLY')
  expect(await readFile(join(workspaceRoot, 'lesson.html'), 'utf8')).toBe(source.replace('AUTHOR_ONLY', '改好'))
})

it('uses the existing page directly before a local change and keeps the new controls available', async () => {
  const { actions, preview } = classroom()
  const first = { name: 'run', input: { page: 'lesson.html', detail: 'state', input: [{ target: '预测' }] } }
  const patch = { name: 'write', input: { to: 'lesson.html', body: [{ old: 'AUTHOR_ONLY', text: '改好' }] } }
  const second = { name: 'run', input: { page: 'lesson.html', detail: 'state', input: [{ target: '揭晓' }] } }
  const { send, requests, workspaceRoot } = await creationWorkspace(i => [first, patch, second][i - 1] ?? '已试。',
    undefined, true, preview, true)
  await writeFile(join(workspaceRoot, 'lesson.html'), source)
  const run = await send('先试 lesson.html，再修正说明并揭晓。')
  expect(requests[0].tools?.map(t => t.name)).toContain('run')
  expect(actions).toEqual(['step-0', 'step-1'])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(join(workspaceRoot, 'lesson.html'), 'utf8')).toBe(source.replace('AUTHOR_ONLY', '改好'))
})

it('does not rehearse a lesson or request a second review without an action', async () => {
  const { actions, preview } = classroom()
  const { send, requests } = await creationWorkspace(i => [create, source][i - 1] ?? '已保存。', undefined, true, preview, true)
  const run = await send('制作向光性互动课件。')
  expect(run.status).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[1]?.tools ?? []).toEqual([])
  expect(actions).toEqual([])
})

it('reloads only the rehearsed lesson on request and passes back the newly observed state', async () => {
  const { actions, preview } = classroom()
  const request = { name: 'run', input: { reload: true, detail: 'state' } }
  const lookup = { name: 'tools.load', input: { names: ['local.run'] } }
  const { send, requests, workspaceRoot } = await creationWorkspace(i => [create, source, tryIt, lookup, request][i - 1]
    ?? '读回了观察单。', undefined, true, preview, true, undefined, async () => { throw Error('discovery only') })
  const run = await send('做一份互动课件，试完刷新预览，看是否读回观察单。')
  expect(run.tools.filter(t => t.call.name === 'view.check').map(t => t.call.input))
    .toMatchObject([{ steps: [{ action: 'click' }, { action: 'click' }] },
      { path: join(workspaceRoot, 'lesson.html'), reload: true, detail: 'state' }])
  expect(actions).toEqual(['step-0', 'step-1'])
  expect(requests[4]?.tools?.map(t => t.name)).toEqual(expect.arrayContaining(['run', 'local.run']))
  expect(run.tools.some(t => t.call.name === 'local.run')).toBe(false)
  expect(JSON.stringify(requests[5]?.messages)).toContain('重读到已交的观察单')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
})

it.each(['new', 'existing', 'source'] as const)('updates a live script and rehearses the requested lesson (%s)', async mode => {
  const { preview, actions } = classroom()
  const existing = mode === 'existing'
  const offline = mode !== 'source'
  const job = { name: 'produce', input: {
    action: 'edit', project: true, lesson: true, to: '源工程/index.html', ...offline && { offline: 'index.html' },
  } }
  const patch = '<<<patch 源工程/pages.js>>>\n[{"old":"先揭晓","text":"先预测"}]'
  const turns = [job, patch, ...existing ? [{ name: 'exportCopy', input: {} }] : [], tryIt]
  const { host, requests, send, workspaceRoot } = await creationWorkspace(i => turns[i - 1] ?? '已交付。',
    undefined, true, preview, true)
  const dir = join(workspaceRoot, '源工程')
  await mkdir(dir)
  await writeFile(join(dir, 'index.html'), '<!doctype html><button>预测</button><script src="./pages.js"></script>')
  const file = join(dir, 'pages.js')
  const original = join(workspaceRoot, 'index.html')
  if (existing) await writeFile(original, '<p>老师另改的读者版</p>')
  const script = 'document.title = "实验课 · 先揭晓"'
  await writeFile(file, script)
  await writeFile(join(dir, 'notes.txt'), '无需读取此文件')
  const { documentId, epoch, revision } = await host.open(file)
  const current = script.replace('实验课', '八（2）班')
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const run = await send('改为先预测，保留刚改的班级，更新源工程' + (offline ? '并导出独立页，冲突可另存' : '') + '。试一下预测和揭晓。', [], [
    { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] },
  ])
  expect(requests[0].tools?.map(t => t.name)).toContain('produce')
  const author = requests[1].messages.map(m => m.content).join('\n')
  expect(author).toContain('notes.txt')
  expect(author).not.toContain('无需读取此文件')
  expect(author).toContain(current)
  // A successful copy and rehearsal do not resolve the original destination.
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe(existing ? 'partial' : 'completed')
  if (existing) expect(run.remainingGoal).toEqual(['局改后尚未确认完成导出 index.html。'])
  expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(existing ? 2 : offline ? 1 : 0)
  expect(run.tools.find(t => t.origin === 'host' && t.call.name === 'view.observe')?.call.input)
    .toMatchObject({ detail: 'state', viewport: { width: 1280, height: 800 } })
  expect(await readFile(file, 'utf8')).toBe(current.replace('先揭晓', '先预测'))
  expect(host.registry.findOpenFile(file)?.readIdentity().dirty).toBe(false)
  const reader = existing ? join(workspaceRoot, '交付副本', 'index.html') : offline ? original : join(dir, 'index.html')
  if (existing) expect(await readFile(original, 'utf8')).toContain('老师另改的读者版')
  if (offline) expect(await readFile(reader, 'utf8')).toContain('八（2）班 · 先预测')
  expect(requests[turns.length - 1].tools?.map(t => t.name)).toContain('run')
  const trial = run.tools.find(t => t.call.name === 'view.check')?.call.input as { path: string }
  expect(resolve(workspaceRoot, trial.path)).toBe(reader)
  expect(actions).toEqual(['step-0', 'step-1'])
})

it('uses an assigned renderer without a controller layout decision or another design turn', async () => {
  vi.stubEnv('GUOLING_DUET','meta-2')
  vi.resetModules()
  try {
    const {creationWorkspace} = await import('../fixtures/ordinaryCreation')
    const input = {title:'观点', pages:[{title:'比较',main:'第一段',compare:'第二段'},{title:'表达'}]}
    const {send,workspaceRoot,requests} = await creationWorkspace(i=>[
      {name:'produce',input:{action:'create',to:'index.html'}},{name:'composeCourse',input},
    ][i-1] ?? '已交付。',undefined,true,classroom().preview,true)
    const result=await send('请完成一节双观点对读课。')
    expect(result.status).toBe('completed')
    expect(requests).toHaveLength(3)
    expect(requests[0].tools?.find(t=>t.name==='produce')?.inputSchema).not.toHaveProperty('properties.layout')
    expect(requests[1].tools?.map(t=>t.name)).toEqual(['composeCourse'])
    expect(requests[1].selection.parameters?.tool_choice).toBe('required')
    expect(await readFile(join(workspaceRoot,'index.html'),'utf8')).toContain('data-edition="second"')
  } finally {
    vi.unstubAllEnvs()
    vi.resetModules()
  }
})
