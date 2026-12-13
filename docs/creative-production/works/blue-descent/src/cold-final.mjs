import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withOfficialHost } from './gateway.mjs';
const latest = JSON.parse(await readFile('output/blue-descent-20261119/latest.json','utf8'));
const manifest = JSON.parse(await readFile(latest.manifest,'utf8'));
const evidence = path.join(manifest.build,'cold-final-r'+manifest.saved.savedRevision);
await mkdir(evidence,{recursive:true});
const hash = async () => createHash('sha256').update(await readFile(manifest.saved.path)).digest('hex');
const before = await hash();
const summary = { revision:manifest.saved.savedRevision, path:manifest.saved.path, sha256:before, evidence };
await withOfficialHost({workspace:manifest.workspace,evidence,port:45392},async call=>{
  const opened = (await call('file.open',{path:manifest.saved.path})).data;
  await call('tools.load',{names:['project.read','view.observe','view.check']});
  const title = (await call('project.read',{path:'pages/01-01 · 深蓝之下/06-文字.data.json',full:true})).data;
  assert(title.content.includes('深蓝之下'));
  summary.title = '深蓝之下';
  summary.openedDocumentId = opened.documentId;
  const forward = await call('view.check',{path:manifest.pages[0].path,viewport:{width:1440,height:810},purpose:'required',steps:[
    {action:'click',target:{label:'下一幕'},expect:{locationId:manifest.pages[1].surfaceId}},
    {action:'click',target:{label:'下一幕'},expect:{locationId:manifest.pages[2].surfaceId}},
  ]},'final-cold-forward');
  assert.equal(forward.data.check.status,'passed');
  summary.navigation = {status:forward.data.check.status,steps:forward.data.check.steps.map(s=>({index:s.index,expectation:s.expectation.status}))};
  const observed = await call('view.observe',{path:manifest.pages[7].path,viewport:{width:1440,height:810},purpose:'required'},'final-cold-pressure');
  assert.equal(observed.data.quickFacts.render,'captured');
  assert.equal(observed.data.errors.length,0);
  summary.pressureObservation = {render:observed.data.quickFacts.render,errors:observed.data.errors,locationId:observed.data.source?.locationId};
});
assert.equal(await hash(),before);
summary.originalUnchanged = true;
summary.passed = true;
summary.completedAt = new Date().toISOString();
await writeFile(path.join(evidence,'summary.json'),JSON.stringify(summary,null,2));
manifest.finalColdCheck = summary;
await writeFile(latest.manifest,JSON.stringify(manifest,null,2));
console.log(JSON.stringify(summary,null,2));

