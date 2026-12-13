// Build through Guoling's public authoring tools. Never synthesize a GLX container.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { withOfficialHost } from './gateway.mjs';
import { canvas, files, graphics, projectTitle, scenes } from './deck.mjs';
import { oceanHTML, navigationHTML, coloursHTML, counterlightHTML, pressureHTML, movieHTML, surfaceLightHTML } from './programs.mjs';
import * as diagrams from './diagrams.mjs';

const caseRoot=path.dirname(import.meta.dirname),mediaRoot=path.join(caseRoot,'media');
const workRoot=path.resolve('output/blue-descent-20261119');
await mkdir(workRoot,{recursive:true});
const build=await mkdtemp(path.join(workRoot,'edit-'));
const workspace=path.join(build,'work'),evidence=path.join(build,'evidence'),inputRoot=path.join(workspace,'inputs');
await mkdir(inputRoot,{recursive:true});
console.log('BUILD',build);
const manifest={projectTitle,build,workspace,evidence,glxName:'深蓝之下.glx',htmlName:'深蓝之下.html',pages:[],globals:[],version:1};
const checkpoint=async()=>{await writeFile(path.join(build,'manifest.json'),JSON.stringify(manifest,null,2));await writeFile(path.join(workRoot,'latest.json'),JSON.stringify({build,manifest:path.join(build,'manifest.json')},null,2));};
await checkpoint();
const box=o=>({width:o.width,height:o.height,transform:[1,0,0,1,o.x,o.y]});
const inputs={};
for(const [key,name] of Object.entries(files)){inputs[key]=path.join(inputRoot,name);await copyFile(path.join(mediaRoot,name),inputs[key]);}
for(const [key,svg] of Object.entries(graphics)){inputs[key]=path.join(inputRoot,key+'.png');await sharp(Buffer.from(svg)).png().toFile(inputs[key]);}
for(const file of ['jellyfish-crossota-loop.mp4','jellyfish-crossota-poster.jpg'])await copyFile(path.join(mediaRoot,file),path.join(inputRoot,file));
const fontFace=async(family,weight,file)=>`@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:block;src:url(data:font/ttf;base64,${(await readFile(path.join(mediaRoot,file))).toString('base64')}) format('truetype');}`;
const sansCSS=await fontFace('Noto Sans SC',500,'noto-sans-sc-500.ttf');
const fontCSS=sansCSS+await fontFace('Noto Sans SC',700,'noto-sans-sc-700.ttf')+await fontFace('Noto Serif SC',500,'noto-serif-sc-500.ttf');
await writeFile(path.join(inputRoot,'theme.css'),fontCSS+"\n:root{color-scheme:dark}html,body{background:#04111d}button,a,input{font-family:'Noto Sans SC',sans-serif}a:focus-visible,button:focus-visible{outline:3px solid #efc187;outline-offset:3px}");
const renderers={surface:surfaceLightHTML,route:diagrams.routeHTML,plankton:diagrams.planktonHTML,zones:diagrams.zonesHTML,colour:coloursHTML,counterlight:counterlightHTML,glow:diagrams.glowHTML,pressure:pressureHTML,adaptation:diagrams.adaptationHTML,snow:diagrams.snowHTML,sinking:diagrams.sinkingHTML,movie:movieHTML,floor:diagrams.floorHTML,vent:diagrams.ventHTML,chemistry:diagrams.chemistryHTML,symbiosis:diagrams.symbiosisHTML,routes:diagrams.routesHTML,sources:diagrams.sourcesHTML};

function nativeOperation(o){
 const {x,y,width,height,label}=o;
 if(o.type==='text')return {name:'object.insert',input:{kind:'text',text:o.text,label,x,y,width,height,appearance:o.appearance}};
 if(o.type==='shape')return {name:'object.insert',input:{kind:'shape',shapeType:'rectangle',label:label??'版式分隔线',x,y,width,height,appearance:{fillColor:o.fill,fillOpacity:o.opacity??1,borderWidth:0}}};
 if(o.type==='image'||o.type==='graphic')return {name:'media.insert',input:{source:inputs[o.key],fit:o.fit,frame:box(o)}};
 throw Error('Unknown native object '+o.type);
}

await withOfficialHost({workspace,evidence,port:45384},async(call)=>{
 await call('tools.load',{names:['project.list','project.apply','batch','object.update','object.insert','media.insert','presentation.update','interaction.update','course.configure','surface.configure','document.export','view.observe','view.check']});
 const created=(await call('file.create',{name:manifest.glxName,kind:'course-v10'})).data;
 manifest.documentTarget=created.target;manifest.created=created;await checkpoint();
 const first=(await call('project.apply',{path:created.course.surfaces[0].path,intent:'surface.title',title:scenes[0].name})).data.targets[0];
 const more=(await call('project.apply',{path:'pages',intent:'surface.add',pages:scenes.slice(1).map(s=>({kind:'slide',title:s.name}))})).data.targets;
 assert.equal(more.length,19);
 manifest.pages=[first,...more].map((p,index)=>({...p,key:scenes[index].key,name:scenes[index].name,index,objects:[],states:{},programs:[]}));
 const pageMap=new Map(manifest.pages.map(p=>[p.key,p]));
 await checkpoint();
 await call('course.configure',{target:created.target,settings:{title:projectTitle,background:{color:'#04111d'},
  playback:{controls:'none',keyboardNavigation:true,hostNavigation:'intentionally-hidden'},
  designTokens:{fonts:[{id:'body',label:'正文与图注',fontFamily:'Noto Sans SC'},{id:'display',label:'开场与返航标题',fontFamily:'Noto Serif SC'}],colors:[{id:'ink',label:'深海',color:'#04111d'},{id:'paper',label:'正文',color:'#f2eee4'},{id:'water',label:'联系与交互',color:'#8bd9d1'},{id:'energy',label:'能量',color:'#efc187'}]}}});
 await call('surface.configure',{target:first.target,settings:{resize:{designSize:canvas,mode:'preserve',surfaceIds:manifest.pages.map(p=>p.surfaceId),includeGlobal:true}}});
 await call('batch',{operations:manifest.pages.map(p=>({name:'surface.configure',input:{target:p.target,settings:{background:{mode:'inherit'}}}}))},'transparent-pages');
 const listed=await call('project.list',{limit:200});
 for(const required of ['theme.css','global/underlay.json','global/overlay.json'])assert(JSON.stringify(listed).includes(required),'Observed path '+required);
 await call('project.apply',{path:'theme.css',from:path.join(inputRoot,'theme.css')},'offline-type-system');
 const metadata=Object.fromEntries(manifest.pages.map((p,index)=>[p.surfaceId,{index,chapter:scenes[index].chapter,depth:scenes[index].depth,depthLabel:scenes[index].depthLabel,nextLabel:scenes[index].nextLabel}]));
 for(const [key,layer,html,region] of [
  ['ocean','global/underlay.json',oceanHTML(metadata),{x:0,y:0,width:1600,height:900}],
  ['navigation','global/overlay.json',navigationHTML(metadata,sansCSS),{x:0,y:812,width:1600,height:88}],
 ]){const from=path.join(inputRoot,key+'.html');await writeFile(from,html);const r=await call('project.apply',{path:layer,intent:'insert',from,region:box(region)},key);
  await call('object.update',{path:r.data.path,properties:{label:key==='ocean'?'深蓝水体 · 连续环境':'下潜航线 · 唯一全局导航'}},key+'-name');
  manifest.globals.push({key,layer,from,result:r.data});}
 const links=[],entrances=[];
 async function paint(page,target,objects,stateKey=null){
  let pending=[];
  const flush=async()=>{if(!pending.length)return;
   const result=await call('batch',{target,operations:pending.map(nativeOperation)},page.key+(stateKey?'-'+stateKey:'')+'-objects');
   for(let i=0;i<pending.length;i++){
    const o=pending[i],product=result.products?.find(p=>p.operationIndex===i)??result.products?.[i];
    assert(product?.instanceId,'Native product identity');
    page.objects.push({stateKey,source:o,...product});
    if(o.to)links.push({page,key:o.to,nodeId:product.instanceId,label:o.label});
    if(o.entrance)entrances.push({page,stateKey,nodeId:product.instanceId});
   }pending=[];
  };
  for(const o of objects){if(o.type!=='program'){pending.push(o);continue;}await flush();
   const from=path.join(inputRoot,page.key+'-'+o.key+'.html');
   await writeFile(from,renderers[o.key](page.surfaceId,sansCSS));
   const r=await call('project.apply',{path:page.path,intent:'insert',from,region:box(o)},page.key+'-'+o.key);
   assert.equal(r.data.insertedIds.length,1);page.programs.push({key:o.key,label:o.label,id:r.data.insertedIds[0],from,result:r.data});
   await call('object.update',{path:r.data.path,properties:{label:o.label,...(o.key==='surface'?{style:{pointerEvents:'none'}}:{})}},page.key+'-'+o.key+'-name');
  }await flush();
 }
 try{
  for(const scene of scenes){const page=pageMap.get(scene.key);await paint(page,page.target,scene.objects);
   // All states first share exactly the same common objects, then receive scoped feedback.
   for(const state of scene.states??[]){const r=await call('presentation.update',{target:page.target,action:'add',title:state.name},page.key+'-'+state.key);page.states[state.key]=r.states[0];}
   for(const state of scene.states??[])await paint(page,page.states[state.key].target,state.objects,state.key);
   if(scene.initial){const state=page.states[scene.initial].stateId;await call('presentation.update',{target:page.target,action:'set-initial',state});await call('presentation.update',{target:page.target,action:'set-thumbnail',state});}
   await checkpoint();console.log('PAINTED',scene.name);
  }
  const rules=[];
  for(const link of links){const key=link.key.slice(1),state=link.page.states[key];assert(state);rules.push({name:'interaction.update',input:{target:link.page.target,change:{kind:'add',rule:{name:link.label,enabled:true,trigger:{type:'node.click',nodeId:link.nodeId},conditions:[],actions:[{start:'after-previous',delayMs:0,action:{type:'presentation.set',stateId:state.stateId,transition:{duration:360,ease:'ease-out'}}}]}}}});}
  for(const {page,stateKey,nodeId} of entrances)rules.push({name:'interaction.update',input:{target:page.target,change:{kind:'add',rule:{name:'标题轻入场',enabled:true,trigger:stateKey?{type:'presentation.enter',stateId:page.states[stateKey].stateId}:{type:'scene.enter'},conditions:[],actions:[{start:'after-previous',delayMs:60,action:{type:'node.enter',nodeId,effect:'fade',durationMs:650,easing:'ease-out'}}]}}}});
  await call('batch',{operations:rules},'native-motion-and-choices');
  manifest.projectList=await call('project.list',{limit:200});
  const saved=await call('file.save',{target:created.target});assert.equal(saved.data.dirty,false);manifest.saved=saved.data;await checkpoint();
  manifest.exported=(await call('document.export',{target:created.target,format:'html-offline',destination:manifest.htmlName})).data;await checkpoint();
  manifest.initialObservation=await call('view.observe',{target:first.target,viewport:{width:1440,height:810},purpose:'required'},'opening-observe');await checkpoint();
 }catch(error){manifest.error=String(error);await call('file.save',{target:created.target}).catch(()=>{});await checkpoint();throw error;}
});
console.log('COMPLETE',build);

