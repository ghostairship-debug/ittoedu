// Targeted revisions of the existing, saved formal project after visual review.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from './gateway.mjs';
import { scenes } from './deck.mjs';
import { oceanHTML, navigationHTML, coloursHTML, counterlightHTML, pressureHTML, movieHTML, surfaceLightHTML } from './programs.mjs';
import * as diagrams from './diagrams.mjs';

const latest=JSON.parse(await readFile('output/blue-descent-20261119/latest.json','utf8'));
const manifest=JSON.parse(await readFile(latest.manifest,'utf8'));
const media=path.join(path.dirname(import.meta.dirname),'media'),inputs=path.join(manifest.workspace,'inputs');
const resuming=process.argv.includes('--resume');
const evidence=path.join(manifest.build,resuming?'polish-evidence-resume':'polish-evidence');await mkdir(evidence,{recursive:true});
const checkpoint=()=>writeFile(latest.manifest,JSON.stringify(manifest,null,2));
const box=o=>({width:o.width,height:o.height,transform:[1,0,0,1,o.x,o.y]});
const face=async(family,weight,file)=>`@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:block;src:url(data:font/ttf;base64,${(await readFile(path.join(media,file))).toString('base64')}) format('truetype');}`;
const sans=await face('Noto Sans SC',500,'noto-sans-sc-500.ttf');
const theme=sans+await face('Noto Sans SC',700,'noto-sans-sc-700.ttf')+await face('Noto Serif SC',500,'noto-serif-sc-500.ttf');
await writeFile(path.join(inputs,'theme.css'),theme+"\n:root{color-scheme:dark}html,body{background:#04111d}button,a,input{font-family:'Noto Sans SC',sans-serif}a:focus-visible,button:focus-visible{outline:3px solid #efc187;outline-offset:3px}");
const renderers={surface:surfaceLightHTML,route:diagrams.routeHTML,plankton:diagrams.planktonHTML,zones:diagrams.zonesHTML,colour:coloursHTML,counterlight:counterlightHTML,glow:diagrams.glowHTML,pressure:pressureHTML,adaptation:diagrams.adaptationHTML,snow:diagrams.snowHTML,sinking:diagrams.sinkingHTML,movie:movieHTML,floor:diagrams.floorHTML,vent:diagrams.ventHTML,chemistry:diagrams.chemistryHTML,symbiosis:diagrams.symbiosisHTML,routes:diagrams.routesHTML,sources:diagrams.sourcesHTML};

await withOfficialHost({workspace:manifest.workspace,evidence,port:45385},async call=>{
 await call('tools.load',{names:['file.open','file.read','project.list','project.apply','object.update','object.insert','batch','file.save','document.export','view.observe','view.check']});
 const opened=(await call('file.open',{path:manifest.saved.path})).data;manifest.documentTarget=opened.target;
 await call('tools.load',{names:['project.read','text.replace']});
 let files=[],offset=0;
 do{const r=(await call('project.list',{limit:200,offset})).data;files.push(...r.files);offset=r.nextOffset;}while(offset!==undefined&&offset!==null);
 await writeFile(path.join(evidence,'observed-files.json'),JSON.stringify(files,null,2));
 if(!resuming)await call('project.apply',{path:'theme.css',from:path.join(inputs,'theme.css')},'updated-native-fonts');
 const metadata=Object.fromEntries(manifest.pages.map((p,i)=>[p.surfaceId,{index:i,chapter:scenes[i].chapter,depth:scenes[i].depth,depthLabel:scenes[i].depthLabel,nextLabel:scenes[i].nextLabel}]));
 for(const g of resuming?[]:manifest.globals){const html=g.key==='ocean'?oceanHTML(metadata):navigationHTML(metadata,sans);await writeFile(g.from,html);
  const r=await call('project.apply',{path:g.result.path,from:g.from},'global-'+g.key);g.result=r.data;
  await call('object.update',{path:g.result.path,properties:{label:g.key==='ocean'?'深蓝水体 · 连续环境':'下潜航线 · 唯一全局导航'}});
 }
 const changed=new Set(['opening','return','symbiosis','vents','evidence']);
 try{
  for(const scene of resuming?scenes.slice(17):scenes){const page=manifest.pages.find(p=>p.key===scene.key);const directory=page.path.replace(/\.json$/,'')+'/';
   const pageFile=files.find(f=>f.path===page.path);assert(pageFile?.target);page.target=pageFile.target;
   if(changed.has(scene.key)){
    const updates=[];
    for(const o of scene.objects.filter(o=>o.type==='text')){
     const record=page.objects.find(r=>r.stateKey===null&&r.source.type==='text'&&r.source.text===o.text)
       ??page.objects.find(r=>r.stateKey===null&&r.source.type==='text'&&r.source.x===o.x&&r.source.y===o.y);
     if(record){
      const file=files.find(f=>f.path.startsWith(directory)&&f.type==='data'&&f.name===(record.name??record.source.label));assert(file,'Observed native text '+record.source.label);
      if(file.name!==o.label){const current=(await call('project.read',{path:file.path,full:true})).data;await call('text.replace',{target:current.target,content:o.text,format:'text'},scene.key+'-text');}
      updates.push({name:'object.update',input:{path:file.path,properties:{label:o.label,frame:{x:o.x,y:o.y,width:o.width,height:o.height},appearance:o.appearance}}});record.source=o;record.path=file.path;record.name=o.label;
     }else{
      const r=await call('object.insert',{target:page.target,kind:'text',label:o.label,text:o.text,x:o.x,y:o.y,width:o.width,height:o.height,appearance:o.appearance},scene.key+'-added-context');
      page.objects.push({stateKey:null,source:o,...r.products[0]});
     }
    }
    if(updates.length)await call('batch',{operations:updates},scene.key+'-typography');
   }
   for(const o of scene.objects.filter(o=>o.type==='program')){
    let program=page.programs.find(p=>p.key===o.key);
    const from=path.join(inputs,page.key+'-'+o.key+'.html');await writeFile(from,renderers[o.key](page.surfaceId,sans));
    const r=program?await call('project.apply',{path:program.result.path,from},page.key+'-source'):
      await call('project.apply',{path:page.path,intent:'insert',from,region:box(o)},page.key+'-new-program');
    if(!program){program={key:o.key,id:r.data.insertedIds[0]};page.programs.push(program);}
    program.from=from;program.label=o.label;program.result=r.data;
    await call('object.update',{path:program.result.path,properties:{label:o.label,frame:{x:o.x,y:o.y,width:o.width,height:o.height},...(o.key==='surface'?{style:{pointerEvents:'none'}}:{})}},page.key+'-program-name');
   }
   await checkpoint();
  }
  const saved=await call('file.save',{target:opened.target});assert.equal(saved.data.dirty,false);manifest.saved=saved.data;
  manifest.exported=(await call('document.export',{target:opened.target,format:'html-offline',destination:'深蓝之下-r'+manifest.saved.savedRevision+'.html'})).data;
  delete manifest.polishError;
  manifest.polish={evidence,description:'字体在所属iframe以原字节加载；实验说明留足空间；完整来源索引；补齐热液原料来路及证据示例身份；照片图注对比度；海面光束。'};
  await checkpoint();
  await call('view.check',{path:manifest.pages[0].path,viewport:{width:1440,height:810},purpose:'required',steps:[
   {action:'click',target:{label:'下一幕'},expect:{locationId:manifest.pages[1].surfaceId}},
   {action:'click',target:{label:'下一幕'},expect:{locationId:manifest.pages[2].surfaceId}}
  ]},'formal-forward-route');
 }catch(error){manifest.polishError=String(error);await call('file.save',{target:opened.target}).catch(()=>{});await checkpoint();throw error;}
});
console.log('POLISHED',manifest.saved.path,manifest.saved.savedRevision);

