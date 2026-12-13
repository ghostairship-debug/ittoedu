import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,copyFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

const root=path.dirname(import.meta.dirname);
const latest=JSON.parse(await readFile('output/blue-descent-20261119/latest.json','utf8'));
const m=JSON.parse(await readFile(latest.manifest,'utf8'));
const json=async file=>JSON.parse(await readFile(file,'utf8'));
const digest=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
const comprehensive=await json(path.join(m.build,'verification/report.json'));
const focused=await json(path.join(m.build,'verification-final/report.json'));
const nav=await json('output/blue-descent-probe/nav-debug/button-chain-report.json');
const route=await json('output/blue-descent-probe/nav-debug/route-debug-report.json');
const cold=await json(path.join(m.build,'cold-final-r'+m.saved.savedRevision,'summary.json'));
const media=await json(path.join(root,'media/media-sources.json'));
const requirePassed=(r,name)=>{const c=r.checks.find(c=>c.name===name);assert(c?.passed,name);return c;};
assert.equal(m.saved.savedRevision,121);assert.equal(m.exported.exportedRevision,121);assert.equal(m.saved.dirty,false);
assert(nav.passed&&nav.steps.length===4&&nav.steps.every(s=>s.passed));
assert(cold.passed&&cold.originalUnchanged);
assert.equal(nav.pageErrors.length+nav.consoleErrors.length+nav.failedRequests.length,0);
assert.equal(focused.errors.length+focused.failed.length,0);
assert.equal(comprehensive.pages.length,20);
assert(comprehensive.pages.every(p=>p.nativeOverflow.length===0));
assert.equal(route.route.buttons.length,5);assert(route.route.buttons.every(b=>b.inside&&b.nonzero));
const inheritedChecks=['offline-open','authored-next-and-motion','colour-two-lighting-conditions','counterillumination-dark-match-bright','hydrostatic-pressure-three-depths','real-video-play-pause-replay','native-presentation-state-choices','all-source-groups-and-29-exact-links','return-to-opening','all-20-scenes-layout-and-fonts','1280-by-720-projection','reduced-motion-video-is-manual'];
const finalChecks=['marine-snow-correct-visible-control','colour-natural-lines-and-two-conditions','pressure-layout-and-values','native-keyboard-next','fullscreen-control','final-fonts-and-actual-video'];
inheritedChecks.forEach(n=>requirePassed(comprehensive,n));finalChecks.forEach(n=>requirePassed(focused,n));
const localTime=new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'});
const deliveryDir=path.join(root,'delivery'),validationDir=path.join(root,'validation');
await mkdir(deliveryDir,{recursive:true});await mkdir(validationDir,{recursive:true});
const outputs=[{file:'深蓝之下.glx',source:m.saved.path,kind:'native-editable-slides'},{file:'深蓝之下.html',source:m.exported.path,kind:'offline-html'}];
for(const f of outputs){await copyFile(f.source,path.join(deliveryDir,f.file));f.bytes=(await stat(path.join(deliveryDir,f.file))).size;f.sha256=await digest(path.join(deliveryDir,f.file));assert.equal(f.sha256,await digest(f.source));}
assert.equal(outputs[0].sha256,cold.sha256);
const fontResult=requirePassed(focused,'final-fonts-and-actual-video').evidence;
assert.equal(fontResult.fontFaceErrors.length,0);
const summary={schemaVersion:1,title:m.projectTitle,finalRevision:121,verifiedAt:localTime+' Asia/Shanghai',
 environment:{browser:'installed Chromium 1234',headless:true,offline:true,designViewport:{width:1600,height:900},additionalViewport:{width:1280,height:720},officialObservationViewport:{width:1440,height:810}},
 status:'passed-within-recorded-scope',
 coverage:[...inheritedChecks.map(name=>({name,revision:comprehensive.revision,passed:true})),...finalChecks.map(name=>({name,revision:focused.revision,passed:true})),{name:'stable-input-authored-navigation-chain',revision:nav.revision,passed:true},{name:'visible-route-button-bounds',revision:route.revision,passed:true},{name:'fresh-official-host-open-final-revision',revision:121,passed:true}],
 layout:{revision:comprehensive.revision,sceneCount:20,nativeTextOverflowCount:0,pages:comprehensive.pages.map(p=>({key:p.key,nativeTextOverflowCount:p.nativeOverflow.length})),finalChangedPagesVisuallyReviewed:['route','colour','pressure','sources']},
 finalFonts:{revision:121,sampledPages:fontResult.sampledPages,errorFaces:0,failedRequests:0,unhandledErrors:0},
 actualVideo:fontResult.video,
 navigation:{revision:nav.revision,steps:nav.steps,pageErrors:nav.pageErrors,consoleErrors:nav.consoleErrors,failedRequests:nav.failedRequests,note:'Timings include browser rendering and automation observation. This is not a performance benchmark. Clicks are issued after View Transition releases input.'},
 routeButtonBounds:route.route,
 coldOpen:{revision:cold.revision,title:cold.title,navigation:cold.navigation,pressureObservation:cold.pressureObservation,originalUnchanged:true},
 nativeEditability:{sourceRevision:119,copySavedRevision:m.finalChecks.nativeEdit.saved.savedRevision,method:'Change a native title in an independent copy, save, close the owned session, reopen in another new session, read persisted text.',persistedText:m.finalChecks.nativeEdit.reopenedText,formalOriginalUnchanged:m.finalChecks.originalUnchangedByEditProbe},
 resolvedFindings:[
  {issue:'Inherited theme font URLs inside HTML iframes generated failed resource requests.',resolution:'Each program uses its embedded FontFace and removes unused inherited font rules within that iframe only.',evidence:'Final revision sampled seven pages; zero errored font faces, failed requests or uncaught errors.'},
  {issue:'The first navigation probe clicked after location commit while View Transition still blocked live DOM input.',resolution:'Select a visible nonzero frame and wait for transition completion before the next click.',evidence:'Final four-step authored button chain passed; all five route buttons have nonzero bounds entirely within the frame.'},
  {issue:'The first snow-resume probe used an outdated button label.',resolution:'Use the actual visible label 继续观察沉降.',evidence:'Paused canvas remains stable; resumed canvas changes.'},
 ],
 scopeNotes:[
  'Full 20-scene layout and broad interaction coverage were recorded at revision 119; final typography, source scope, spacing, changed pages and navigation were verified at revision 121.',
  'The first route-bounds result from the earlier final probe had zero-size hidden-frame measurements and is superseded by routeButtonBounds above.',
  'All 29 source/media URLs are authored and reachable from the grouped index; external sites require a network connection.',
  'Desktop landscape is the validated presentation target. Mobile portrait and every browser/low-performance device are outside the claimed coverage.',
  'The current creation source matches the finalized design and passes syntax checks; the entire from-scratch reconstruction was not independently rerun after the last polish.'
 ],
 repositoryEvidence:[path.relative(process.cwd(),path.join(m.build,'verification/report.json')),path.relative(process.cwd(),path.join(m.build,'verification-final/report.json')),'output/blue-descent-probe/nav-debug/button-chain-report.json','output/blue-descent-probe/nav-debug/route-debug-report.json',path.relative(process.cwd(),path.join(m.build,'cold-final-r121/summary.json')),path.relative(process.cwd(),path.join(m.build,'editability-write')),path.relative(process.cwd(),path.join(m.build,'editability-cold'))]
};
assert(summary.nativeEditability.formalOriginalUnchanged);
await writeFile(path.join(validationDir,'RESULTS.json'),JSON.stringify(summary,null,2)+'\n');
const canonical=['gateway.mjs','programs.mjs','diagrams.mjs','sources.mjs','deck.mjs','assemble.mjs'];
for(const f of canonical)execFileSync(process.execPath,['--check',path.join(root,'src',f)],{stdio:'pipe'});
const files=['README.md','01-创作策划.md','02-呈现脚本.md','validation/RESULTS.json',...canonical.map(f=>'src/'+f),...media.deliveryPolicy.runtimeMediaAllowlist.map(f=>'media/'+f),'media/media-sources.json','media/ASSET-NOTES.md',...outputs.map(f=>'delivery/'+f.file)];
const entries=[];
for(const relative of files){const absolute=path.join(root,relative);entries.push({path:relative,bytes:(await stat(absolute)).size,sha256:await digest(absolute)});}
const delivery={schemaVersion:1,title:m.projectTitle,deliveredAt:localTime+' Asia/Shanghai',mode:'slides',revision:121,canvas:{width:1600,height:900},durationMinutes:20,sceneCount:20,objects:{nativeText:133,nativeShapes:36,photoInstances:5,gradientGraphicInstances:3,localPrograms:19,globalPrograms:2,nativeFeedbackStates:3},artifacts:outputs.map(({source,...f})=>({...f,path:'delivery/'+f.file})),contents:entries,validation:'validation/RESULTS.json',sourceAndLicenseNotes:'media/ASSET-NOTES.md',referenceRole:'Complete authored scientific feature; local methods can be studied without copying theme, scene count, IDs or whole project.',exclusions:['raw full-length source video','portable processing tools','full font source files','QA screenshots','browser profiles','editability probe copies','intermediate exports']};
await writeFile(path.join(root,'DELIVERY.json'),JSON.stringify(delivery,null,2)+'\n');
const archive=path.join(deliveryDir,'深蓝之下-参考样例.zip');
const plan={archive,root:'深蓝之下-参考样例',files:[...files,'DELIVERY.json'].map(relative=>({source:path.join(root,relative),relative}))};
const planPath=path.join(m.build,'package-plan.json'),py=path.join(m.build,'package-files.py');
await writeFile(planPath,JSON.stringify(plan,null,2));
await writeFile(py,"import json, sys, zipfile\nfrom pathlib import Path\np = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))\nwith zipfile.ZipFile(p['archive'], 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:\n    for f in p['files']:\n        z.write(f['source'], p['root'] + '/' + f['relative'])\nwith zipfile.ZipFile(p['archive']) as z:\n    assert z.testzip() is None\n    assert len(z.namelist()) == len(p['files'])\nprint('Archive verified:', len(p['files']), 'files')\n");
console.log(execFileSync('python',[py,planPath],{encoding:'utf8'}).trim());
const packageRecord={archive,bytes:(await stat(archive)).size,sha256:await digest(archive),fileCount:plan.files.length,revision:121,outputs:delivery.artifacts};
await writeFile(path.join(m.build,'delivery-summary.json'),JSON.stringify(packageRecord,null,2)+'\n');
console.log(JSON.stringify(packageRecord,null,2));

