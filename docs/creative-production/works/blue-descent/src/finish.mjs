import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withOfficialHost } from './gateway.mjs';
const latest=JSON.parse(await readFile('output/blue-descent-20261119/latest.json','utf8'));
const m=JSON.parse(await readFile(latest.manifest,'utf8'));
const persist=()=>writeFile(latest.manifest,JSON.stringify(m,null,2));
await withOfficialHost({workspace:m.workspace,evidence:path.join(m.build,'final-official'),port:45387},async call=>{
 const opened=(await call('file.open',{path:m.saved.path})).data;
 await call('tools.load',{names:['project.read','view.observe','view.check','document.export']});
 const saved=await call('file.save',{target:opened.target});assert.equal(saved.data.dirty,false);m.saved=saved.data;
 m.htmlName='深蓝之下-r'+m.saved.savedRevision+'.html';
 m.exported=(await call('document.export',{target:opened.target,format:'html-offline',destination:m.htmlName})).data;
 delete m.polishError;
 m.finalChecks={coldOpen:true,evidence:path.join(m.build,'final-official')};await persist();
 m.finalChecks.forward=await call('view.check',{path:m.pages[0].path,viewport:{width:1440,height:810},purpose:'required',steps:[
  {action:'click',target:{label:'下一幕'},expect:{locationId:m.pages[1].surfaceId}},
  {action:'click',target:{label:'下一幕'},expect:{locationId:m.pages[2].surfaceId}},
 ]},'cold-forward');
 m.finalChecks.pressure=await call('view.check',{path:m.pages[7].path,viewport:{width:1440,height:810},purpose:'required',steps:[
  {action:'click',target:{label:'海面'},expect:{text:'0.10'}},
  {action:'click',target:{label:'1000 m'},expect:{text:'10.2'}},
  {action:'click',target:{label:'4000 m'},expect:{text:'40.3'}},
 ]},'cold-pressure');
 await persist();
});
console.log('EXPORTED',m.exported.path);
const originalHash=createHash('sha256').update(await readFile(m.saved.path)).digest('hex');
const copy=path.join(m.workspace,'编辑验证副本.glx');await copyFile(m.saved.path,copy);
const titlePath='pages/01-01 · 深蓝之下/06-文字.data.json';
await withOfficialHost({workspace:m.workspace,evidence:path.join(m.build,'editability-write'),port:45388},async call=>{
 const opened=(await call('file.open',{path:copy})).data;await call('tools.load',{names:['project.read','text.replace']});
 const text=(await call('project.read',{path:titlePath,full:true})).data;assert(text.content.includes('深蓝之下'));
 await call('text.replace',{target:text.target,content:'深蓝之上',format:'text'});
 const saved=(await call('file.save',{target:opened.target})).data;assert.equal(saved.dirty,false);m.finalChecks.nativeEdit={copy,saved,sourcePath:titlePath};await persist();
});
await withOfficialHost({workspace:m.workspace,evidence:path.join(m.build,'editability-cold'),port:45389},async call=>{
 await call('file.open',{path:copy});await call('tools.load',{names:['project.read','view.observe']});
 const text=(await call('project.read',{path:titlePath,full:true})).data;assert(text.content.includes('深蓝之上'));
 await call('view.observe',{path:m.pages[0].path,viewport:{width:1440,height:810},purpose:'required'},'editable-title-cold');
 m.finalChecks.nativeEdit.reopenedText='深蓝之上';
});
assert.equal(createHash('sha256').update(await readFile(m.saved.path)).digest('hex'),originalHash);
m.finalChecks.originalUnchangedByEditProbe=true;await persist();
console.log('NATIVE_EDITABILITY_CONFIRMED');

