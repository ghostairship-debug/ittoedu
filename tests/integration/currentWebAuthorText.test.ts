// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { inspectCourseTemplateFields, planCourseTemplateFieldEdits } from '../../src/core/course/courseProductivityEdits'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { courseAuthorFieldTarget, readCourseAuthorField } from '../../src/core/tools/ToolTargets'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { creationManuscripts, freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'

function program(html: string) {
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const id = project.rootIds[0]!
  project.instances[id] = { id, definitionId: HTML_PROGRAM_DEFINITION.id, data: { html } }
  project.entry = { rootInstanceId: id }
  return { project, id }
}

it('keeps a conditional caption at its stable owner instead of changing the placeholder or both script uses', () => {
  const html = '<main><div id="red"><strong>未填写</strong></div><div id="blue"><strong>未填写</strong></div>' +
    '<span id="score">0</span></main><script>function show(node,x){node.querySelector("strong").textContent=x?x:"未填写"}' +
    'const result=document.getElementById("score");result.textContent=score</script>'
  const { project, id } = program(html)
  const issues: string[] = []
  const fields = inspectCourseTemplateFields(project, issues)
  const entries = fields.filter(f => f.original === '未填写')
  expect(entries).toHaveLength(2)
  expect(entries[0]!.label).toContain('#red')
  expect(fields.some(f => f.original === '0')).toBe(false)
  expect(issues.join(' ')).toContain('#score')
  const edits = planCourseTemplateFieldEdits(project, new Map([['first', entries[0]!]]), { first: '请补全' })
  const next = applyComponentOperation(project, captureComponentOperation(project, edits))
  const owner = next.instances[id]!
  expect(owner.data).toEqual({ html })
  const records = Object.values(owner.authoring!.records!)
  expect(records).toHaveLength(1)
  expect(records[0]!.binding.path.at(-2)?.attributes?.id).toBe('red')
  expect(records[0]!.binding.baseline).toBe('未填写')
  expect(inspectCourseTemplateFields(next).filter(f => f.property === '网页正文').map(f => f.original)).toEqual(['请补全', '未填写'])
})

it('keeps owned srcdoc edits and flags a missing child without matching equal parent copy', () => {
  const { project, id } = program('<p id="title">题签</p><iframe data-cw-author-key="card" srcdoc="&lt;p id=title&gt;题签&lt;/p&gt;"></iframe>')
  const owner = project.instances[id]!
  owner.authoring = { records: { label: { kind: 'text', scope: { 'document:path': 'key:card' },
    binding: { kind: 'dom', baseline: '题签', path: [{ tag: 'p', index: 0, attributes: { id: 'title' } }] },
    overrides: { text: '子页题签' } } } }
  const labels = inspectCourseTemplateFields(project).filter(f => f.property === '网页正文')
  expect(labels.map(f=>f.original).sort()).toEqual(['子页题签', '题签'])
  const label = labels.find(f => f.original === '子页题签')!
  expect(planCourseTemplateFieldEdits(project, new Map([['a', label]]), { a: '子页新题签' })).toEqual([
    { type: 'authoring.set', instanceId: id, path: ['records', 'label', 'overrides', 'text'], value: '子页新题签' }
  ])
  owner.data = { html: '<p id="title">题签</p>' }
  const issues: string[] = []
  expect(inspectCourseTemplateFields(project, issues).filter(f => f.property === '网页正文').map(f=>f.original)).toEqual(['题签'])
  expect(issues.join(' ')).toContain('子页题签')
})

it('reads the same unsaved script label from a selection, project search, template and frozen work brief, then updates the active choice', async () => {
  const html = '<b id="heading"></b><script>document.getElementById("heading").textContent="夜间"</script>'
  const { project, id } = program(html)
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'current-author-'))
  const host = new DocumentHostService(path.join(directory,'host'))
  const runId = randomUUID()
  try {
    const created = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '当前.glx')
    const { documentId } = created
    const filename = path.join(directory,'当前.glx')
    const saved = await host.saveToPath(documentId,filename)
    const binding = { kind: 'dom' as const, path: [{tag:'b', index:0,attributes:{id:'heading'}}],baseline:'夜间' }
    const edits = captureComponentOperation(project, [{ type:'authoring.set', instanceId:id, path:['records'], value: {
      title:{kind:'text',binding,overrides:{text:'入夜之后'}} } }])
    const op = await host.internalAPI.dispatch({ documentId, epoch:saved.epoch, baseRevision:saved.revision, operationId: randomUUID(),
      actor:'human',mutation:{ type:'command',command:edits } })
    expect(op.status).toBe('applied')
    const snapshot = await host.internalAPI.read(documentId)
    expect(snapshot.dirty).toBe(true)
    const field = courseAuthorFieldTarget(id,{instanceId:id,authorKey:'title',binding,initialValue:'入夜之后',kind:'text',bindingStatus:'bound'})
    expect(readCourseAuthorField(snapshot.model,field).value).toBe('入夜之后')
    const inputs = await freezeTaskInputs([filename],{assertActive(){},isMaterial:()=>false,
      material:async()=>{throw Error('no attachments')},authorize:async s=>s,opened:file=>host.readOpenedTaskInput(file),
      disk:async()=>{throw Error('must use the open document')}})
    expect([...creationManuscripts({},inputs).values()].join('')).toContain('入夜之后')
    await host.tools.beginRun({runId,actor:'agent',documents:[{documentId,writable:[{kind:'document'}]}]})
    const call=(name:string,input:Record<string,unknown>)=>host.tools.execute(runId,randomUUID(),{name,input})
    expect(await call('project.read',{path:'entry.html',query:'入夜之后'})).toMatchObject({kind:'read', data:{
      revision:snapshot.revision,matches:[{excerpt:'入夜之后'}],currentEdits:[{current:'入夜之后',original:'夜间'}] }})
    const target = await host.tools.issueTarget(runId,documentId,{kind:'document'})
    const inspect = await call('surface.remix.inspect',{target,scope:'course'})
    if(inspect.kind!=='read')throw Error(JSON.stringify(inspect))
    const view=inspect.data as {target:string;fields:{id:string;original:string}[]}
    const label=view.fields.find(f=>f.original==='入夜之后')!
    expect(await call('course.productivity',{target:view.target,request:{scope:'course',kind:'fields',replacements:{[label.id]:'夜幕降临'}}}))
      .toMatchObject({kind:'document-operation',result:{status:'applied'}})
    const changed=await host.internalAPI.read(documentId)
    expect(readCourseAuthorField(changed.model,field).value).toBe('夜幕降临')
    expect(await call('project.read',{path:'entry.html'})).toMatchObject({kind:'read',data:{
      content:html,currentEdits:[{current:'夜幕降临'}]}})
  }finally{
    await host.tools.stop(runId)
    await host.settleSaveObservations()
    await fs.rm(directory,{recursive:true,force:true})
  }
},30_000)
