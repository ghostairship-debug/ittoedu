/** Root-authored creation transport. No model calls. Uses the formal product MCP. */
import { spawn } from 'node:child_process';
import { promises as fs, createWriteStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const root=process.cwd(), out=path.resolve('output/sound-shapes-20261109');
const workspace=path.resolve('docs/creative-production/works/sound-shapes'), profile=path.join(out,'mcp-profile');
await fs.mkdir(workspace,{recursive:true}); await fs.mkdir(out,{recursive:true});
const log=createWriteStream(path.join(out,'host.log'),{flags:'a'});
const child=spawn(process.execPath,['node_modules/tsx/dist/cli.mjs','scripts/launch-mcp-server.ts','--workspace',workspace,'--permission','workspace','--port','45319','--user-data-dir='+profile,'--ready-json'],{cwd:root,stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,VITE_DEV_SERVER_URL:''}});
child.stderr.pipe(log);
const lines=createInterface({input:child.stdout});
const connection=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('MCP startup timeout')),60000);lines.on('line',line=>{try{const v=JSON.parse(line);if(v.endpoint){clearTimeout(timeout);resolve(v)}else log.write(line+'\n')}catch{log.write(line+'\n')}});child.once('exit',code=>{clearTimeout(timeout);reject(Error('MCP exited '+code))})});
await fs.writeFile(path.join(out,'connection.json'),JSON.stringify(connection,null,2));
if(connection.workspaceMismatch||connection.ownership!=='owned')throw Error('Requires isolated owned host');
const client=new Client({name:'guoling-root-sound-shapes',version:'1'},{capabilities:{}});
await client.connect(new StreamableHTTPClientTransport(new URL(connection.endpoint)));
let seq=Math.max(0,...(await fs.readdir(out)).map(n=>Number(/^(\d+)-/.exec(n)?.[1]??0))),queue=Promise.resolve(),stopping=false;
const catalog=await client.listTools();await fs.writeFile(path.join(out,'tools.json'),JSON.stringify(catalog,null,2));
console.log(JSON.stringify({ready:true,workspace,tools:catalog.tools.map(t=>t.name)}));
async function stop(){if(stopping)return;stopping=true;await client.close().catch(()=>{});if(child.connected)child.send({type:'mcp-stop'});setTimeout(()=>process.exit(0),800).unref()}
async function output(v,label){const file=path.join(out,String(++seq).padStart(3,'0')+'-'+label.replace(/[^a-zA-Z0-9.-]/g,'_')+'.json');await fs.writeFile(file,JSON.stringify(v,null,2));const s=JSON.stringify(v);console.log(JSON.stringify({file,bytes:Buffer.byteLength(s),value:s.length<10000?v:'Read recorded JSON'}))}
const input=createInterface({input:process.stdin});input.on('line',line=>{queue=queue.then(async()=>{try{let r=JSON.parse(line);if(r.close){input.close();await stop();return}if(r.schema){await output((await client.listTools()).tools.filter(t=>r.schema.includes(t.name)),'schemas');return}if(r.file)r=JSON.parse(await fs.readFile(path.resolve(r.file),'utf8'));if(r.argumentsFile)r.arguments=JSON.parse(await fs.readFile(path.resolve(r.argumentsFile),'utf8'));const startedAt=new Date().toISOString(),start=performance.now();const result=await client.callTool({name:r.name,arguments:r.arguments??{}},undefined,{timeout:180000});for(const [i,c]of(result.content??[]).entries())if(c.type==='image'){const file=path.join(out,'image-'+String(seq+1).padStart(3,'0')+'-'+i+'.png');await fs.writeFile(file,Buffer.from(c.data,'base64'));c.data='[saved to '+file+']'}await output({tool:r.name,startedAt,elapsedMs:performance.now()-start,result:result.structuredContent?{...result.structuredContent,isError:result.isError,images:result.content?.filter(c=>c.type==='image')}:result},r.name)}catch(e){console.log(JSON.stringify({error:String(e)}))}})});input.on('close',()=>queue.then(stop));process.once('SIGINT',()=>input.close());
