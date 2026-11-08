/** Install this verified reusable asset through the same service as the product library. */
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const workspace=resolve('docs/creative-production/works/sound-shapes');
const profile='C:/Users/74755/AppData/Roaming/ittoedu-courseware-editor-v8-rebuild';
const packageId='library_38d6d6ee-f23b-43ed-874d-d2e76eb385c4';
const superseded='library_daf9506e-b0c5-4a95-a1f5-483579c35337';
const file=resolve(workspace,'assets/paired-trace/'+packageId+'@1.0.0.h5component');
const out=resolve('output/sound-shapes-20261109');
const env={...process.env,VITE_DEV_SERVER_URL:''};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(process.execPath,['node_modules/tsx/dist/cli.mjs','scripts/launch-mcp-server.ts','--workspace',workspace,'--permission','workspace','--port','45329','--user-data-dir='+profile,'--ready-json'],{cwd:process.cwd(),env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
let client,transport,ready,buffer='';const result={startedAt:new Date().toISOString(),calls:[]};
child.stderr.on('data',x=>appendFileSync(out+'/production-catalog-host.log',x));
try{
 ready=await new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('Ready timeout')),60000);child.stdout.on('data',x=>{buffer+=x;for(;;){const i=buffer.indexOf('\n');if(i<0)break;const line=buffer.slice(0,i);buffer=buffer.slice(i+1);try{const r=JSON.parse(line);if(r.endpoint){clearTimeout(timer);yes(r)}}catch{}}});child.once('exit',code=>{clearTimeout(timer);no(Error('Launcher exited '+code))})});
 result.host={ownership:ready.ownership,profile:ready.profile,workspace:ready.workspace,permission:ready.permission,workspaceMismatch:ready.workspaceMismatch,mode:ready.mode};
 if(ready.workspaceMismatch){const actual=typeof ready.workspace==='string'?ready.workspace:ready.workspace?.root;const rel=actual?relative(actual,file):'..';if(!actual||rel.startsWith('..')||isAbsolute(rel))throw Error('Archive is outside attached host workspace');}
 client=new Client({name:'sound-shapes-verified-asset-install',version:'1'});
 transport=new StreamableHTTPClientTransport(new URL(ready.endpoint));await client.connect(transport);
 async function call(name,args){const r=await client.callTool({name,arguments:args});const value=r.structuredContent?.result??r.content;result.calls.push({name,input:args,result:value,isError:r.isError});if(r.isError||value?.kind==='error')throw Error(name+' failed');return value}
 await call('tools.load',{names:['asset.import','asset.delete']});
 const imported=await call('asset.import',{file});if(imported?.data?.status!=='imported')throw Error('No imported receipt');
 const candidates=await call('asset.search',{query:'同轴双曲线读数器',limit:10});
 const old=(candidates?.data?.candidates||[]).find(x=>x.packageId===superseded&&x.version==='1.0.0');
 if(old)await call('asset.delete',{packageId:old.packageId,version:old.version,sourceId:old.sourceId});
 const found=await call('asset.search',{query:'同轴双曲线读数器',limit:10});
 result.supersededAbsent=!(found?.data?.candidates||[]).some(x=>x.packageId===superseded);
 result.found=(found?.data?.candidates||[]).some(x=>x.packageId===packageId&&x.version==='1.0.0');
 if(!result.found||!result.supersededAbsent)throw Error('Final catalogue is incomplete or retains the superseded candidate');
 result.success=true;
}catch(error){result.error=String(error);process.exitCode=1;}
finally{
 await transport?.terminateSession().catch(()=>{});await client?.close().catch(()=>{});
 if(ready?.ownership==='owned'&&child.connected)child.send({type:'mcp-stop'});
 result.finishedAt=new Date().toISOString();writeFileSync(out+'/production-catalog-install.json',JSON.stringify(result,null,2));
 console.log(JSON.stringify({success:result.success,found:result.found,host:result.host,error:result.error}));
}
