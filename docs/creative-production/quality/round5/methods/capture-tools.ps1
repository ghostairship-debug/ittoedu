$scratchTool=Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
$code=@'
globalThis.requests={};const {randomUUID}=require('node:crypto')
const {createBlankCourseProjectV10}=require('./src/core/course/createCourseProjectV10.ts')
const {createTextComponentData}=require('./src/components/text/data.ts')
const {testContainerInstance}=require('./tests/helpers/glxWorkFixture.ts')
const {DocumentRegistry}=require('./src/core/documents/DocumentRegistry.ts')
const {CourseV10Driver}=require('./src/core/drivers/CourseV10Driver.ts')
const {DocumentToolGateway}=require('./src/core/tools/DocumentToolGateway.ts')
const {captureCourseInstanceRange,captureSelection,selectionReference}=require('./src/renderer/workbench/SelectionContextController.ts')
const {executionContextToolProfile}=require('./src/main/workbench/execution/ExecutionContextProjection.ts')
const {BundledSkillService}=require('./src/main/workbench/skills/BundledSkillService.ts')
const skills=new BundledSkillService(require('./src/shared/generated/bundledSkills.json'))
const {DocumentHostService}=require('./src/main/workbench/DocumentHostService.ts')
const {ExecutionEngine}=require('./src/main/workbench/execution/ExecutionEngine.ts')
const {ExecutionRunStore}=require('./src/main/workbench/execution/ExecutionRunStore.ts')
const {ExecutionEventStore}=require('./src/main/workbench/execution/ExecutionEventStore.ts')
const fs=require('node:fs/promises'),path=require('node:path')
async function run(mode,explicit){
 const project=createBlankCourseProjectV10('focus')
 project.definitions.text={id:'text',role:'content',implementation:{kind:'builtin',key:'guoling.text'}}
 project.instances.text={id:'text',definitionId:'text',data:createTextComponentData({inlines:[{type:'text',text:'旧标题'}]}),frame:{width:320,height:80,transform:[1,0,0,1,40,60]}}
 const page=testContainerInstance(project,0)
 page.childIds=['text']

 const dir=await fs.mkdtemp(path.join(process.env.AI_SCRATCH,'request-'))
 const host=new DocumentHostService(path.join(dir,'documents'))
 host.tools.configureHostServices({skills})
 const initial=await host.internalAPI.create({kind:'course-v10',project,resources:{assets:{},components:{}}},'test.glx')
 const t={kind:'course-instance',surfaceId:page.id,instanceId:'text',stateId:null}
 const c=mode==='range'?captureCourseInstanceRange(initial,page.id,'text',['content'],0,3):captureSelection(initial,[t],'selected')
 const docs=[selectionReference(c,true)]
 let tools=[],calls=0
 const provider={async *stream(request){
 if(!calls) { tools=request.tools;const m=request.messages; globalThis.requests[mode+explicit]={len:m.length,bytes:Buffer.byteLength(JSON.stringify(m)),msgs:m.map(z=>[z.role,Buffer.byteLength(JSON.stringify(z))])}}
 const prefix='本次固定文档与权限（切换界面不改变它们）：'
 const selection=JSON.parse(request.messages.find(m=>m.role==='system'&&typeof m.content==='string'&&m.content.startsWith(prefix)).content.slice(prefix.length))[0].selection[0]
 const tc=calls++===0?[{id:'example',name:'text.replace',argumentsText:JSON.stringify({target:selection.writableTarget,content:'新标题'})}]:[]
 yield {type:'response.completed',requestId:request.requestId, sequence:1,actualModel:'stub',responseId:'id'+calls,nativeResponse:{},finishReason:tc.length?'tool_calls':'stop',toolCalls:tc,assistant:{role:'assistant',content:tc.length?'':'已处理',...(tc.length?{tool_calls:tc.map(v=>({id:v.id,type:'function',function:{name:v.name,arguments:v.argumentsText}}))}:{})}}
 }}
 const model={model:'fixture',connection:{id:'fixture',revision:1,provider:'fixture',protocol:'openai-chat',baseURL:'http://127.0.0.1:1/v1',accountId:'fixture',auth:{kind:'api-key',credentialRef:'fixture'},billing:{kind:'unknown'},capabilities:{tools:'supported',stream:'supported',vision:'unsupported',reasoning:'unknown'}}}
 const engine=new ExecutionEngine({registry:host.registry,gateway:host.tools,provider,files:host.agentFiles,runs:new ExecutionRunStore(path.join(dir,'runs')),events:new ExecutionEventStore({directory:path.join(dir,'events')})})
 const started=await engine.start({conversationId:'focused',taskId:'focused',instruction:'把标题改成新标题',selection:model,documents:docs,workspaceRoot:dir,permission:'workspace',...(explicit?{skills:['edit-content']}:{})})
 const result=await engine.wait(started.runId)
 const snap=await host.internalAPI.read(initial.documentId)
 const bytes=v=>Buffer.byteLength(JSON.stringify(v))
 const sizes=Object.fromEntries(tools.map(v=>[v.name,bytes(v)]))
 const subset=keys=>bytes(tools.filter(x=>keys.includes(x.name)))
 const basic=['text.replace','text.format','read','tools.load','ask_user']
 console.log(JSON.stringify({mode,explicit,status:result.status,tools:tools.length,bytes:bytes(tools),sizes,subset:subset(basic),editOnly:subset(['text.replace','tools.load']),kept:tools.map(t=>t.name).filter(n=>basic.includes(n)),first:globalThis.requests[mode+explicit]}))
}
Promise.all([run('range',false),run('object',false),run('range',true)]).catch(e=>{console.error(e);process.exitCode=1})
'@
python -I $scratchTool run review node --import tsx -e $code
