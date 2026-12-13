// Run from the repository root. AI_SCRATCH owns the transient DocumentHost data.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { DocumentHostService } = require('../../../src/main/workbench/DocumentHostService.ts')
const { CourseV10Driver } = require('../../../src/core/drivers/CourseV10Driver.ts')
const root = path.resolve(__dirname, '../../..')
const original = path.join(root, 'output/q16/runs/cobalt/final.glx')
const file = path.join(__dirname, 'variant.glx')
const driver = new CourseV10Driver()

async function main() {
  const model = driver.load(fs.readFileSync(original))
  const surfaceId = model.project.rootIds[0]
  const byName = name => Object.values(model.project.instances).find(item => item.name === name)
  const background = byName('月下花丛与双蛾')
  const impl = background.implementationOverride
  // Keep the same SVG group beneath the original grain filter, including all transforms.
  const key = 'mothPromptDismissed'
  const source = impl.source.replace('mount({root})', 'mount({root,scope})')
    .replace(';return {update(){},dispose(){root.replaceChildren()}}}', `;
      const cursor = root.querySelector('g[transform="translate(472 502) rotate(-16)"]')
      const paint = dismissed => cursor.style.display = dismissed ? 'none' : ''
      const off = scope.state.subscribe('${key}', paint)
      paint(scope.state.get('${key}'))
      return {update(){},dispose(){off();root.replaceChildren()}}
    }`)
  const host = new DocumentHostService(fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'host-')))
  const { documentId } = await host.internalAPI.create(model, '自然馆.glx')
  const tools = host.tools, runId = randomUUID()
  await tools.beginRun({ runId, actor:'agent', documents:[{ documentId, writable:[{kind:'document'}],
    selection:[{kind:'course-instance', surfaceId, instanceId:'title'}] }],
    fileAccess:{ permission:'workspace', workspaceRoot:__dirname } })
  const target = kind => tools.issueTarget(runId, documentId, kind === 'document' ? {kind} :
    kind === 'page' ? {kind:'course-surface', surfaceId} : {kind:'course-instance', surfaceId, instanceId:byName(kind).id})
  const call = async (name, input) => {
    const result = await tools.execute(runId, randomUUID(), {name, input})
    if (result.kind === 'error') throw Error(JSON.stringify(result).slice(0,1200))
    console.log(name, result.kind)
  }
  try {
    tools.setInitialToolProfile(runId, 'content-edit', {capabilityProfile:'glx'})
    await tools.describeRun(runId)
    await call('course.logic',{target:await target('document'),change:{kind:'course-state.add',
      declaration:{key,valueType:'boolean',defaultValue:false}}})
    await call('object.update',{target:await target(background.name),properties:{implementation:{kind:'source',language:'javascript',source}}})
    await call('interaction.update',{target:await target('page'),change:{kind:'add',rule:{
      enabled:true,conditions:[],trigger:{type:'node.click',nodeId:await target('标题')},actions:[
        {start:'after-previous',delayMs:0,action:{type:'node.exit',nodeId:await target('点击提示'),durationMs:0,effect:'none',easing:'linear'}},
        {start:'with-previous',delayMs:0,action:{type:'course-state.set',key,value:true}}
      ]}}})
    fs.writeFileSync(file, driver.serialize((await host.internalAPI.read(documentId)).model))
  } finally { await tools.stop(runId) }
  execFileSync(process.execPath, ['--import','tsx',path.join(__dirname,'render.ts'),file,__dirname,root,'标题'], {cwd:root,stdio:'inherit'})
}
main().catch(error => {console.error(error); process.exitCode=1})
