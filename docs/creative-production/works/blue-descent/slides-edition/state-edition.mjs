import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { withOfficialHost } from '../src/gateway.mjs';
import { buildWidgetEnhancement, buildWidgetHTML } from './instruments.mjs';
import { buildWorldEnhancement } from './world.mjs';

const { values } = parseArgs({ options: { base:{type:'string'}, out:{type:'string'}, port:{type:'string'} } });
const base = path.resolve(values.base ?? 'output/blue-slides-20261121/final-v3/manifest.json');
const previous = JSON.parse(await readFile(base, 'utf8'));
const out = path.resolve(values.out ?? 'output/blue-slides-20261121/state-edition');
const edition = '深蓝之下·潜航讲台·状态版';
await mkdir(out, { recursive:true });
const run = await mkdtemp(path.join(out,'assembly-'));
const workspace = path.join(run,'workspace');
const evidence = path.join(run,'host');
await mkdir(workspace, { recursive:true });
const input = path.join(workspace,edition + '.glx');
await copyFile(previous.artifacts.glx.path,input);

const branches = {
  vent: {
    initial:'seep', y:560,
    states:[
      { key:'seep', title:'下渗', phase:0, text:'冷海水沿岩缝下渗。留意左侧流路如何进入海床。' },
      { key:'reaction', title:'受热反应', phase:1, text:'下渗的水在深处受热，与岩石反应并带走溶解物质。' },
      { key:'mix', title:'涌出混合', phase:2, text:'热液向上涌出，与冷海水混合，析出的矿物形成羽流。' },
    ],
  },
  evidence: {
    initial:'question', y:562,
    states:[
      { key:'question', title:'待取证', text:'先选一种取证方式，再看它能回答问题的哪一部分。' },
      { key:'image', title:'拍更清晰的照片', text:'照片能记录管虫的形态和位置。追溯营养来源还要看样本。' },
      { key:'flow', title:'测量羽流高度', text:'羽流高度能描述喷口活动。要追踪碳源，应取样比对。' },
      { key:'sample', title:'对比采集样本', text:'对比管虫和周围水样，可核查共生微生物、化学物质和碳源。' },
    ],
  },
};

const manifest = { ...previous, edition, baseManifest:base, run, workspace, evidence, exports:{}, artifacts:{} };
const writeManifest = () => writeFile(path.join(run,'manifest.json'), JSON.stringify(manifest,null,2) + '\n');

function feedbackObjects(state, y) {
  return [
    { kind:'shape', shapeType:'rectangle', label:`反馈引线 · ${state.title}`, x:892,y:y+4,width:1.4,height:47,
      appearance:{ fillColor:'#619c92',fillOpacity:1,borderWidth:0 } },
    { kind:'text', label:`状态反馈 · ${state.title}`, text:state.text, x:902,y,width:475,height:58,
      appearance:{ fontFamily:'Blue Descent Sans',fontSize:18,color:'#c6e5e0',lineHeight:1.43 } },
  ];
}

try {
  await withOfficialHost({workspace,evidence,port:Number(values.port ?? 45651)},async call => {
    await call('tools.load',{ names:['project.read','project.apply','presentation.update','batch','object.insert','document.export'] });
    const signed = (await call('file.open',{path:input})).data;
    manifest.documentTarget = signed.target;
    assert.equal(manifest.pages.length,10);

    for (const page of manifest.pages.filter(item => Object.hasOwn(branches,item.key))) {
      const branch = branches[page.key];
      const authorPage = (await call('project.read',{path:page.path,limit:1},`${page.key}-page`)).data;
      page.target = authorPage.target;
      page.states = {};
      for (const spec of branch.states) {
        const named = await call('presentation.update',{target:page.target,action:'add',title:spec.title},`${page.key}-${spec.key}-state`);
        const state = named.states.find(state => state.title === spec.title) ?? named.states[0];
        assert(state?.stateId && state?.target);
        const objects = feedbackObjects(spec,branch.y);
        const inserted = await call('batch',{ target:state.target, operations:objects.map(input => ({name:'object.insert',input})) },`${page.key}-${spec.key}-native-feedback`);
        page.states[spec.key] = { ...state, title:spec.title, ...(spec.phase !== undefined && { phase:spec.phase }),
          objects:objects.map((source,operationIndex) => {
            const product = inserted.products.find(item => item.operationIndex === operationIndex);
            assert(product?.instanceId);
            return { ...product, source };
          }),
        };
      }
      const initial = page.states[branch.initial].stateId;
      for (const action of ['set-initial','set-thumbnail']) await call('presentation.update',{target:page.target,action,state:initial},`${page.key}-${action}`);

      const input = page.programs.find(program => program.key === page.key);
      assert(input?.path && input?.source);
      const choices = Object.fromEntries(Object.entries(page.states).map(([key,state]) => [state.phase ?? key,state.stateId]));
      const markup = buildWidgetHTML(page.key,{formal:true});
      const adopted = (await call('project.apply',{ path:input.path,intent:'content',content:markup },`${page.key}-formal-controls-html`)).data;
      assert.equal(adopted.commit,'committed');
      await call('project.apply',{ path:input.source,intent:'content',content:buildWidgetEnhancement(page.key,{sceneId:page.surfaceId,choices}) },`${page.key}-formal-controls-implementation`);
      const item = manifest.items.find(item => item.id === page.surfaceId);
      item.states = Object.fromEntries(Object.entries(page.states).map(([key,state]) => [key,{id:state.stateId,...(state.phase !== undefined && {phase:state.phase})}]));
      await writeManifest();
    }

    const world = manifest.globals[0];
    await call('project.apply',{ path:world.source,intent:'content',content:buildWorldEnhancement({items:manifest.items,localInputs:true}) },'world-formal-state-projection');
    manifest.saved = (await call('file.save',{target:signed.target})).data;
    assert.equal(manifest.saved.dirty,false);
    for (const [key,format,filename] of [['offline','html-offline',edition+'.html'],['web','web-package',edition+'-网页包.zip']]) {
      const reply = (await call('document.export',{target:signed.target,format,destination:filename})).data;
      assert.equal(reply.status,'written');
      assert.equal(reply.exportedRevision,manifest.saved.savedRevision);
      manifest.exports[key] = reply;
    }
  });
  const delivery = path.join(out,'delivery');
  await mkdir(delivery,{recursive:true});
  for (const [key,result] of Object.entries({glx:manifest.saved,...manifest.exports})) {
    const dest = path.join(delivery,path.basename(result.path));
    await copyFile(result.path,dest);
    manifest.artifacts[key] = {path:dest,bytes:(await stat(dest)).size};
  }
  await copyFile(path.join(path.dirname(previous.artifacts.glx.path),'Noto-OFL.txt'),path.join(delivery,'Noto-OFL.txt'));
  await writeManifest();
  await copyFile(path.join(run,'manifest.json'),path.join(out,'manifest.json'));
  console.log('DELIVERY',path.join(out,'manifest.json'));
} catch (error) {
  manifest.error=String(error);
  await writeManifest();
  throw error;
}
