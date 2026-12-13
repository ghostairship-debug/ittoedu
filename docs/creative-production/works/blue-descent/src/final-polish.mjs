import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {withOfficialHost} from './gateway.mjs';
import {scenes} from './deck.mjs';
import {oceanHTML,navigationHTML,coloursHTML,counterlightHTML,pressureHTML,movieHTML,surfaceLightHTML} from './programs.mjs';
import * as diagrams from './diagrams.mjs';
const l=JSON.parse(await readFile('output/blue-descent-20261119/latest.json','utf8')),m=JSON.parse(await readFile(l.manifest,'utf8'));
const media=path.join(path.dirname(import.meta.dirname),'media');
const sans=`@font-face{font-family:'Noto Sans SC';font-weight:500;src:url(data:font/ttf;base64,${(await readFile(path.join(media,'noto-sans-sc-500.ttf'))).toString('base64')}) format('truetype');}`;
const metadata=Object.fromEntries(m.pages.map((p,i)=>[p.surfaceId,{index:i,chapter:scenes[i].chapter,depth:scenes[i].depth,depthLabel:scenes[i].depthLabel,nextLabel:scenes[i].nextLabel}]));
const renderers={surface:surfaceLightHTML,route:diagrams.routeHTML,plankton:diagrams.planktonHTML,zones:diagrams.zonesHTML,colour:coloursHTML,counterlight:counterlightHTML,glow:diagrams.glowHTML,pressure:pressureHTML,adaptation:diagrams.adaptationHTML,snow:diagrams.snowHTML,sinking:diagrams.sinkingHTML,movie:movieHTML,floor:diagrams.floorHTML,vent:diagrams.ventHTML,chemistry:diagrams.chemistryHTML,symbiosis:diagrams.symbiosisHTML,routes:diagrams.routesHTML,sources:diagrams.sourcesHTML};
const changes=[];
for(const g of m.globals){await writeFile(g.from,g.key==='ocean'?oceanHTML(metadata):navigationHTML(metadata,sans));changes.push({path:g.result.path,from:g.from});}
for(const p of m.pages)for(const program of p.programs){await writeFile(program.from,renderers[program.key](p.surfaceId,sans));changes.push({path:program.result.path,from:program.from});}
const evidence=path.join(m.build,'final-polish');await mkdir(evidence,{recursive:true});
await withOfficialHost({workspace:m.workspace,evidence,port:45390},async call=>{
 const opened=(await call('file.open',{path:m.saved.path})).data;await call('tools.load',{names:['project.read','project.apply','text.replace','document.export']});
 const applied=await call('project.apply',{operations:changes},'shared-font-scope-and-final-spacing');
 assert(!JSON.stringify(applied).includes('not_committed'),'Every source adopted');
 const files=JSON.parse(await readFile(path.join(m.build,'polish-evidence','observed-files.json'),'utf8'));
 const p=m.pages.find(p=>p.key==='colour'),o=scenes.find(s=>s.key==='colour').objects.find(o=>o.type==='text'&&o.x===87&&o.y===370),record=p.objects.find(r=>r.source.type==='text'&&r.source.x===87&&r.source.y===370);
 const f=files.find(f=>f.path.startsWith(p.path.replace(/\.json$/,'')+'/')&&f.type==='data'&&f.name===record.source.label);assert(f);
 const current=(await call('project.read',{path:f.path,full:true})).data;await call('text.replace',{target:current.target,content:o.text,format:'text'},'natural-chinese-line-breaks');record.source=o;record.path=f.path;
 m.saved=(await call('file.save',{target:opened.target})).data;assert.equal(m.saved.dirty,false);
 m.htmlName='深蓝之下-r'+m.saved.savedRevision+'.html';m.exported=(await call('document.export',{target:opened.target,format:'html-offline',destination:m.htmlName})).data;
 m.finalPolish={evidence,sourceCount:changes.length,revision:m.saved.savedRevision};await writeFile(l.manifest,JSON.stringify(m,null,2));
});
console.log('FINAL',m.saved.savedRevision,m.exported.path);

