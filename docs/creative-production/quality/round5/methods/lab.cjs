const path=require('node:path'),fs=require('node:fs'), fsp=fs.promises
const root=path.resolve(__dirname,'../..'), {randomUUID}=require('node:crypto')
const argv=process.argv.slice(2), [code,stage,...args]=argv
if(!/^(oak|shale|bay|flint|dry|newdry|bridge|repair)$/.test(code)) throw Error('author?')
const base=['oak','shale','dry'].includes(code)?path.join(__dirname,'base'):root
const dir=path.join(__dirname,'runs',code),load=rel=>require(path.join(base,'src',rel))
const {DocumentHostService}=load('main/workbench/DocumentHostService.ts')
const {CourseV10Driver}=load('core/drivers/CourseV10Driver.ts')
const {createBlankCourseProjectV10}=load('core/course/createCourseProjectV10.ts')
const {createTextComponentData}=load('components/text/data.ts')
const {TEXT_DEFINITION}=load('components/text/adapters.ts')
const {describeTools}=load('core/tools/ToolCatalog.ts')
const driver=new CourseV10Driver()
const log=data=>fs.appendFileSync(path.join(dir,'calls.jsonl'),JSON.stringify(data)+'\n')
function seed(){
 const p=createBlankCourseProjectV10('自然馆'), page=p.instances[p.rootIds[0]]
 p.definitions[TEXT_DEFINITION.id]=structuredClone(TEXT_DEFINITION)
 const add=(id,name,text,x,y,width,height,size)=>{
 const data=createTextComponentData(text)
 Object.assign(data.appearance,{fontSize:size,align:'center',verticalAlign:'middle',padding:0,bold:id==='title'})
 p.instances[id]={id,definitionId:TEXT_DEFINITION.id,name,frame:{width,height,transform:[1,0,0,1,x,y]},data}
 page.childIds.push(id)}
 add('title','标题','夜间开放',290,230,700,170,112)
 add('stamp','馆签','城市自然馆  /  03',992,636,240,52,20)
 return {kind:'course-v10',project:p,resources:{assets:{},components:{}}}
}
async function main(){
 fs.mkdirSync(dir,{recursive:true})
 const start=Date.now()
 const seedPath=path.join(__dirname,'seed.glx')
 if(!fs.existsSync(seedPath)&&code==='dry')fs.writeFileSync(seedPath,driver.serialize(seed()))
 const q=driver.load(fs.readFileSync(seedPath))
 const tmp=await fsp.mkdtemp(path.join(process.env.AI_SCRATCH,'host-'))
 const host=new DocumentHostService(tmp), gateway=host.tools
 const initial=await host.internalAPI.create(q,'自然馆.glx')
 const rid=randomUUID(),id=initial.documentId,pageId=q.project.rootIds[0]
 const docs=[{documentId:id,writable:[{kind:'document'}],selection:[{kind:'course-instance',surfaceId:pageId,instanceId:'title'}]}]
 await gateway.beginRun({runId:rid,actor:'agent',documents:docs,fileAccess:{permission:'workspace',workspaceRoot:dir}})
 gateway.setInitialToolProfile(rid,'content-edit',{capabilityProfile:'glx'})
 const cat=await gateway.describeRun(rid)
 if(stage==='tools'){
 const rows=args.length?describeTools(args):cat
 for(const t of rows){console.log(t.name,t.description);if(args.length)console.log(JSON.stringify(t.schema))}
 await gateway.stop(rid);return
 }
 if(!['first','final','check'].includes(stage))throw Error('first | final | tools [name...]')
 const src=path.join(dir,stage+'.cjs'),srcBody=fs.readFileSync(src,'utf8')
 let v=1;while(fs.existsSync(path.join(dir,stage+'-'+v+'.txt')))v++
 fs.writeFileSync(path.join(dir,stage+'-'+v+'.txt'),srcBody)
 const file=path.join(dir,stage+'.glx')
 const old=path.join(dir,stage), archive=path.join(dir,'attempts',stage+'-'+(v-1))
 if(fs.existsSync(file)||fs.existsSync(old)){
   fs.mkdirSync(archive,{recursive:true})
   if(fs.existsSync(file))fs.renameSync(file,path.join(archive,'original.glx'))
   if(fs.existsSync(old))fs.renameSync(old,path.join(archive,'render'))
 }
 const snap=()=>host.internalAPI.read(id)
 const ref=async alias=>{
 const p=(await snap()).model.project
 const n=Object.values(p.instances).find(x=>x.id===alias||x.name===alias)
 if(!n&&alias!=='page'&&alias!=='document')throw Error('没有这个对象 '+alias)
 return gateway.issueTarget(rid,id,alias==='page'?{kind:'course-surface',surfaceId:pageId}:alias==='document'?{kind:'document'}:{kind:'course-instance',surfaceId:pageId,instanceId:n.id})}
 const call=async(name,input)=>{
 const before=Date.now()
 const result=await gateway.execute(rid,randomUUID(),{name,input})
 log({stage,v,name,at:new Date(before).toISOString(),ms:Date.now()-before,input,result})
 if(result.kind==='error')throw Error(JSON.stringify(result).slice(0,1700))
 return result}
 const inspect=async()=>{const p=(await snap()).model.project;return p.instances[pageId].childIds.map(k=>{const x=p.instances[k];return{id:k,name:x.name,frame:x.frame,type:x.definitionId}})}
 try{
 await require(src)({ref,call,inspect})
 const s=await snap()
 if(!s.revision)throw Error('没有写入')
 fs.writeFileSync(file,driver.serialize(s.model))
 console.log(JSON.stringify({ok:true,stage,revision:s.revision,objects:(await inspect()).map(o=>[o.name,o.frame?.transform?.slice(4),o.frame?.width,o.frame?.height])}))
 }finally{await gateway.stop(rid)}
 const end=Date.now()
 log({stage,v,name:'saved',at:new Date(start).toISOString(),ms:end-start})
 if(stage==='check')return
 const res=require('node:child_process').spawnSync(process.execPath,['--import','tsx',path.join(__dirname,'render/run.ts'),file,path.join(dir,stage),base,'标题'],{cwd:root,encoding:'utf8',timeout:90000})
 log({stage,v,name:'render',at:new Date(end).toISOString(),ms:Date.now()-end,ok:res.status===0})
 console.log((res.stdout||'').slice(-740))
 const fact=path.join(dir,stage,'report.json')
 if(fs.existsSync(fact)){
   const data=JSON.parse(fs.readFileSync(fact))
   if(data.warnings?.length) console.log(data.warnings.slice(0,2).join(' ').slice(0,300))
   if(data.review?.length) console.log(JSON.stringify(data.review).slice(0,500))
 }
 if(res.status!==0){console.error((res.stderr||res.error?.message||'render failed').slice(-1200));process.exitCode=2}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1})

