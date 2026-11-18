import { setRootContainers, testContainerInstance } from '../../helpers/glxWorkFixture'
import { app, BrowserWindow, nativeImage } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { registerPrivilegedSchemes } from '../../../src/main/protocols'
import { createBlankCourseProjectV10 } from '../../../src/core/course/createCourseProjectV10'
import { componentEnhancementRuntimeSource, componentEnhancementWrapperSource } from '../../../src/core/components/source/componentEnhancement'
import rainRangeFixture from '../../fixtures/html-range-state-repaint/rainfall.json'
import { HtmlActionService, type PublishedActionObservation } from '../../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationDesktopService } from '../../../src/main/workbench/observation/ViewObservationDesktopService'
import type { ViewObservationSnapshot } from '../../../src/shared/workbench/viewObservation'

const directory = process.env.VIEW_ACTIONS_FIXTURE_DIR!
if (!directory) throw new Error('Missing isolated view-actions fixture directory')
app.setPath('userData', path.join(directory, 'profile'))
app.on('window-all-closed', () => {})
registerPrivilegedSchemes()

Reflect.set(globalThis, 'runPublishedViewActions', async () => {
  await app.whenReady()
  const baselineWindows = BrowserWindow.getAllWindows().length
  const project = createBlankCourseProjectV10('Published action fixture')
  setRootContainers(project, ['first', 'second'].map(id => ({ id, kind: 'slide', title: id, childIds: [], designSize: { width: 800, height: 500 } })))
  testContainerInstance(project, 1).container.designSize = { width: 960, height: 540 }
  project.definitions.lab = { id: 'lab', role: 'content', implementation: { kind: 'source', language: 'javascript', source: `
export default { document: 'web', mount({ root }) {
  root.style.cssText = 'box-sizing:border-box;background:#f0f6ff;padding:32px;color:#132742;font:22px Arial;min-height:300px';
  root.innerHTML = '<h1>Persistent experiment</h1><button aria-label="Add">Add</button><button aria-label="Clear">Clear</button><p><input aria-label="Answer" placeholder="Answer"></p><p><input aria-label="Power" type="range" min="0" max="10" step="1" value="0"></p><output></output><span aria-label="Paint state" style="display:block;width:20px;height:20px"></span>';
  const button=root.querySelector('button'), clearButton=root.querySelector('button[aria-label="Clear"]'), text=root.querySelector('input[aria-label="Answer"]'), range=root.querySelector('input[aria-label="Power"]'), output=root.querySelector('output'), swatch=root.querySelector('span');
  let clicks=0, clickTrusted=false, inputTrusted=false, rangeTrusted=false;
  const paint=()=>{output.textContent='State: clicks='+clicks+'; answer='+text.value+'; power='+range.value+'; trusted='+clickTrusted+'/'+inputTrusted+'/'+rangeTrusted;swatch.style.background=range.value==='7'?'#00ff00':'#ff0000'};
  const click=event=>{clicks++;clickTrusted=event.isTrusted;paint()};
  const input=event=>{inputTrusted=event.isTrusted;paint()};
  const slide=event=>{rangeTrusted=event.isTrusted;paint()};
  const clear=()=>{root.replaceChildren();root.style.background='transparent'};
  button.addEventListener('click',click);clearButton.addEventListener('click',clear);text.addEventListener('input',input);range.addEventListener('input',slide);paint();
  return { update() {}, dispose() { button.removeEventListener('click',click);clearButton.removeEventListener('click',clear);text.removeEventListener('input',input);range.removeEventListener('input',slide);root.replaceChildren(); } };
} };` } }
  project.instances.lab = { id: 'lab', definitionId: 'lab', data: {}, visible: false,
    frame: { width: 730, height: 430, transform: [1, 0, 0, 1, 25, 25] } }
  const firstPage = testContainerInstance(project, 0)
  firstPage.childIds = ['lab']
  firstPage.container.presentation = { initialStateId: 'title', states: [{ id: 'title', title: 'Title', overrides: { lab: { visible: true } } }] }
  project.definitions.secondMarker = { id: 'secondMarker', role: 'content', implementation: { kind: 'source', language: 'javascript', source: `
export default { document: 'web', mount({root}) {
  root.innerHTML='<h1>Second page active</h1><span aria-label="Second page paint" style="display:block;width:64px;height:64px;background:#0000ff"></span>';
  return {update(){},dispose(){root.replaceChildren()}};
}};` } }
  project.instances.secondMarker = { id: 'secondMarker', definitionId: 'secondMarker', data: {}, frame: { width: 360, height: 180, transform: [1, 0, 0, 1, 25, 25] } }
  testContainerInstance(project, 1).childIds = ['secondMarker']
  const snapshot: ViewObservationSnapshot = { documentId: 'fixture', epoch: 'fixture-epoch', revision: 0,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } }, binding: { kind: 'untitled', suggestedName: 'fixture.h5lesson' },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const published = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', snapshot: async () => snapshot })
  const frames = new HtmlActionDesktopPort()
  const trace = (event: unknown) => { void fs.appendFile(path.join(directory, 'progress.jsonl'), JSON.stringify({ time: Date.now(), event }) + '\n') }
  const actions = new HtmlActionService({ preview: { async automationContext() { throw new Error('No HTML preview in fixture') },
    async automationContextForDocument() { throw new Error('No HTML preview in fixture') } },
    published, frames, images: new ObservationImageStore(directory) })
  const target = (locationId = 'first') => ({ snapshot, identity: { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    projectId: project.id, locationId } })
  const state = (observation: PublishedActionObservation) => observation.elements.find(element => element.tag === 'output' && element.text.startsWith('State:'))?.text
  const viewport = async (observation: PublishedActionObservation) => {
    const window = BrowserWindow.getAllWindows().find(value => !value.isDestroyed())!
    return { visible: window.isVisible(), observed: observation.observationScope?.viewport, contentSize: window.getContentSize(),
      actual: await window.webContents.mainFrame.executeJavaScript('({width:innerWidth,height:innerHeight,scale:devicePixelRatio})') }
  }
  const save = async (name: string, observation: PublishedActionObservation) => {
    const filename = path.join(directory, name)
    await fs.writeFile(filename, (await actions.readResource('fixture-run', observation.image.resourceId)).bytes)
    return filename
  }
  const paintedColor = async (observation: PublishedActionObservation, label = 'Paint state') => {
    const painted = nativeImage.createFromBuffer(Buffer.from((await actions.readResource('fixture-run', observation.image.resourceId)).bytes))
    const swatch = observation.elements.find(element => element.tag === 'span' && element.label === label)
    if (!swatch) return []
    const size = painted.getSize(), scale = size.width / observation.observationScope!.viewport!.width
    const pixel = (Math.floor((swatch.rect.y + swatch.rect.height / 2) * scale) * size.width
      + Math.floor((swatch.rect.x + swatch.rect.width / 2) * scale)) * 4
    return [...painted.toBitmap().subarray(pixel, pixel + 4)]
  }
  const green = (color: number[]) => color[0] === 0 && color[1] === 255 && color[2] === 0
  try {
    const first = await actions.observePublished('fixture-run', target())
    const hostBootstrapShortUrl = BrowserWindow.getAllWindows().some(window =>
      window.webContents.mainFrame.framesInSubtree.some(frame => {
        const url = new URL(frame.url)
        return url.pathname.includes('/bootstrap/') && url.search === ''
      }))
    const firstViewport = await viewport(first)
    const beforeImage = await save('before.png', first)
    const add = first.elements.find(element => element.tag === 'button' && element.label === 'Add')!
    const clicked = await actions.clickPublished('fixture-run', { operationId: 'add-once', handle: add.handle })
    const repeat = await actions.clickPublished('fixture-run', { operationId: 'add-once', handle: add.handle })
    const filled = await actions.inputPublished('fixture-run', { operationId: 'answer',
      handle: clicked.elements.find(element => element.tag === 'input' && element.label === 'Answer')!.handle, value: 'actual input' })
    const adjusted = await actions.inputPublished('fixture-run', { operationId: 'power',
      handle: filled.elements.find(element => element.tag === 'input' && element.label === 'Power')!.handle, value: '7' })
    const afterImage = await save('after-input.png', adjusted)
    const color = await paintedColor(adjusted), paintedPower7 = green(color)
    const windowCount = BrowserWindow.getAllWindows().length
    trace({ type: 'observe.second.begin' })
    const second = await actions.observePublished('fixture-run', target('second'))
    trace({ type: 'observe.second.end' })
    const secondViewport = await viewport(second)
    const secondImage = await save('second.png', second)
    const secondMarkerVisible = second.elements.some(element => element.label === 'Second page paint')
    const firstControlsHidden = state(second) === undefined && !second.elements.some(element => ['Add', 'Answer', 'Power'].includes(element.label))
    const secondColor = await paintedColor(second, 'Second page paint')
    const secondPaintedBlue = secondColor[0] === 255 && secondColor[1] === 0 && secondColor[2] === 0 && secondColor[3] === 255
    type SurfaceRect = { display: string; x: number; y: number; width: number; height: number; parentTop: number }
    const surfaceLayout = await BrowserWindow.getAllWindows().find(window => !window.isDestroyed())!.webContents.mainFrame.executeJavaScript(`(() => {
      const read=id=>{const element=document.querySelector('[data-component-surface="'+id+'"]');if(!element)return null;
        const rect=element.getBoundingClientRect();return {display:getComputedStyle(element).display,x:rect.x,y:rect.y,width:rect.width,height:rect.height,parentTop:element.parentElement.getBoundingClientRect().top};};
      return {first:read('first'),second:read('second')};
    })()`) as Record<'first' | 'second', SurfaceRect | null>
    const firstSurfaceOutOfLayout = surfaceLayout.first?.display === 'none' && surfaceLayout.first.width === 0 && surfaceLayout.first.height === 0
    const secondSurfaceInViewport = !!surfaceLayout.second && surfaceLayout.second.display !== 'none' && surfaceLayout.second.width > 0
      && Math.abs(surfaceLayout.second.y - surfaceLayout.second.parentTop) <= 1
    const knownFrameOwners = !second.observationScope?.frames.some(frame => frame.reason === 'owner-unavailable')
    const returned = await actions.observePublished('fixture-run', target())
    trace({ type: 'observe.returned.end' })
    const returnedViewport = await viewport(returned)
    const returnedImage = await save('returned.png', returned)
    const returnedColor = await paintedColor(returned), returnedPaintedPower7 = green(returnedColor)
    const sameWorker = first.identity.viewGeneration === second.identity.viewGeneration && first.identity.viewGeneration === returned.identity.viewGeneration
    const oneWindowForPages = windowCount === BrowserWindow.getAllWindows().length
    const resized = await actions.observePublished('fixture-run', { ...target(), viewport: { width: 600, height: 400 } })
    const resizedAgain = await actions.observePublished('fixture-run', target())
    let staleAfterResize = false, spentAfterResize = false
    try { await actions.clickPublished('fixture-run', { operationId: 'stale-size', handle: returned.elements.find(element => element.label === 'Add')!.handle }) } catch { staleAfterResize = true }
    try { await actions.clickPublished('fixture-run', { operationId: 'add-once', handle: resizedAgain.elements.find(element => element.label === 'Add')!.handle }) } catch { spentAfterResize = true }
    const resizeFacts = { actual: await viewport(resizedAgain), requested: resized.observationScope?.viewport,
      state: state(resizedAgain), sameWorker: resized.identity.viewGeneration === returned.identity.viewGeneration,
      oneWindow: windowCount === BrowserWindow.getAllWindows().length, staleAfterResize, spentAfterResize }
    published.releaseDocument(snapshot.documentId)
    let closedTargetRejected = false
    try { await actions.clickPublished('fixture-run', { operationId: 'closed-target', handle: returned.elements.find(element => element.tag === 'button' && element.label === 'Add')!.handle }) }
    catch { closedTargetRejected = true }
    const reopened = await actions.observePublished('fixture-run', target())
    let spentRejected = false
    try { await actions.clickPublished('fixture-run', { operationId: 'add-once', handle: reopened.elements.find(element => element.tag === 'button' && element.label === 'Add')!.handle }) }
    catch { spentRejected = true }
    const empty = await actions.clickPublished('fixture-run', { operationId: 'clear-empty',
      handle: reopened.elements.find(element => element.tag === 'button' && element.label === 'Clear')!.handle })
    const emptyFrameSkipped = empty.observationScope?.frames.some(frame => frame.status === 'not-visible' && frame.reason === 'empty-paint') === true
    actions.stopRun('fixture-run')
    let stopRejected = false
    try { await actions.observePublished('fixture-run', target()) } catch { stopRejected = true }
    return { source: first.source, first: state(first), clicked: state(clicked), adjusted: state(adjusted), returned: state(returned), reopened: state(reopened),
      initialState: first.identity.stateId, secondLocation: second.identity.locationId, returnedLocation: returned.identity.locationId,
      secondMarkerVisible, firstControlsHidden, secondPaintedBlue, secondColor, surfaceLayout, firstSurfaceOutOfLayout, secondSurfaceInViewport, knownFrameOwners,
      sameWorker, oneWindowForPages, paintedPower7, paintedColor: color, returnedPaintedPower7, returnedColor, resizeFacts,
      firstImage: first.coverage, secondImage: second.coverage, returnedImageSize: returned.coverage,
      viewports: { first: firstViewport, second: secondViewport, returned: returnedViewport },
      repeatedOnlyOnce: repeat.generation === clicked.generation, newWorkerAfterClose: reopened.identity.viewGeneration !== first.identity.viewGeneration,
      nestedFrames: adjusted.observationScope?.frames.filter(frame => frame.status === 'observed').length,
      hostBootstrapShortUrl,
      reportedFrameUrls: [first, clicked, filled, adjusted, second, returned, reopened, empty]
        .flatMap(observation => observation.observationScope?.frames.map(frame => frame.url) ?? []),
      closedTargetRejected, spentRejected, stopRejected, emptyFrameSkipped, windowsRestored: BrowserWindow.getAllWindows().length === baselineWindows,
      document: { revision: snapshot.revision, undoDepth: snapshot.undoDepth, data: snapshot.model.project.instances.lab.data },
      screenshots: { beforeImage, afterImage, secondImage, returnedImage } }
  } catch (error) {
    const windows = await Promise.all(BrowserWindow.getAllWindows().map(async window => {
      const focused = window.webContents.focusedFrame
      return { id: window.id, focusedFrame: focused && { processId: focused.processId, frameToken: focused.frameToken },
        frames: await Promise.all(window.webContents.mainFrame.framesInSubtree.map(async frame => ({ processId: frame.processId,
          frameToken: frame.frameToken, state: await frame.executeJavaScript(`({url:location.origin+location.pathname,hasFocus:document.hasFocus(),
            active:document.activeElement&&{tag:document.activeElement.localName,label:document.activeElement.getAttribute('aria-label')},
            state:document.querySelector('output')?.textContent})`).catch(String) }))) }
    }))
    await fs.writeFile(path.join(directory, 'failure.json'), JSON.stringify({ error: String(error), windows }, null, 2))
    throw error
  } finally { actions.stopRun('fixture-run'); published.dispose() }
})

Reflect.set(globalThis, 'runPublishedRainRangeRegression', async () => {
  await app.whenReady()
  // Frozen author HTML/Source, with the current enhancement and sandbox state bridge.
  // The small base only mounts that HTML; no generated project or user file is edited.
  const project = createBlankCourseProjectV10('Rainfall state repaint regression')
  project.definitions.base = { id: 'base', role: 'mixed', implementation: { kind: 'source', language: 'javascript', source: `
export default { document: 'web', mount({root,instance}) {
  root.innerHTML=instance.data.html;
  return {update(){},dispose(){root.replaceChildren()}};
}};` } }
  project.definitions.logic = { id: 'logic', role: 'mixed', implementation: { kind: 'source', language: 'javascript', source: rainRangeFixture.enhancementSource } }
  project.definitions.enhancement = { id: 'enhancement', role: 'mixed', implementation: { kind: 'source', language: 'javascript', source: componentEnhancementRuntimeSource } }
  project.definitions.lab = { id: 'lab', role: 'mixed', implementation: { kind: 'source', language: 'javascript', source: componentEnhancementWrapperSource,
    moduleBindings: { './implementation': 'base', './enhancement': 'logic', './enhancement-runtime': 'enhancement' } } }
  project.instances.lab = { id: 'lab', definitionId: 'lab', data: { html: rainRangeFixture.html }, frame: { width: 1168, height: 425, transform: [1, 0, 0, 1, 56, 177] } }
  const surface = testContainerInstance(project, 0)
  surface.childIds = ['lab']
  const snapshot: ViewObservationSnapshot = { documentId: 'rain-range-fixture', epoch: 'fixture-epoch', revision: project.revision,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } }, binding: { kind: 'untitled', suggestedName: 'fixture.h5lesson' },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const published = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', snapshot: async () => snapshot })
  const actions = new HtmlActionService({ preview: { async automationContext() { throw new Error('No HTML preview in fixture') },
    async automationContextForDocument() { throw new Error('No HTML preview in fixture') } },
    published, frames: new HtmlActionDesktopPort(), images: new ObservationImageStore(directory) })
  const target = { snapshot, identity: { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    projectId: project.id, locationId: surface.id, stateId: null } }
  try {
    const first = await actions.observePublished('rain-range-run', target)
    const window = BrowserWindow.getAllWindows().find(value => !value.isDestroyed())!
    const candidates = await Promise.all(window.webContents.mainFrame.framesInSubtree.map(async frame => ({ frame,
      rainfall: await frame.executeJavaScript('Boolean(document.querySelector("#rain-p"))').catch(() => false) })))
    const frame = candidates.find(value => value.rainfall)?.frame
    if (!frame) throw new Error('Missing actual rainfall input frame')
    await frame.executeJavaScript(`(() => {
      const range=document.querySelector('#rain-p'), descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      document.querySelector('#bar-in').parentElement.setAttribute('aria-label','Water balance paint');
      const trace=window.__rainRangeTrace=[];
      const record=event=>trace.push({time:performance.now(),...event});
      Object.defineProperty(range,'value',{configurable:true,get(){return descriptor.get.call(this)},set(value){
        record({type:'script-value',before:descriptor.get.call(this),value:String(value)});descriptor.set.call(this,value);
      }});
      for(const type of ['keydown','keyup','input','change'])range.addEventListener(type,event=>record({
        type,key:event.key,value:range.value,trusted:event.isTrusted,active:document.activeElement===range
      }),true);
    })()`)
    const attempts: Array<{ error: { message: string; code?: string } | null; value: string; trace: unknown[] }> = []
    let observation = first
    for (let attempt = 0; attempt < 12; attempt++) {
      await frame.executeJavaScript('window.__rainRangeTrace.length=0')
      let error: { message: string; code?: string } | null = null
      try { observation = await actions.inputPublished('rain-range-run', { operationId: 'rain-40-' + attempt,
        handle: observation.elements.find(element => element.tag === 'input' && element.label === '降雨量P毫米')!.handle, value: '40' }) }
      catch (cause) { error = { message: String(cause), code: (cause as { code?: string }).code } }
      const actual = await frame.executeJavaScript(`({value:document.querySelector('#rain-p').value,
        formula:document.querySelector('#formula').textContent,total:document.querySelector('#total').textContent,
        infiltration:document.querySelector('#infil').textContent,runoff:document.querySelector('#runoff').textContent,
        trace:window.__rainRangeTrace})`) as { value: string; formula: string; total: string; infiltration: string; runoff: string; trace: unknown[] }
      attempts.push({ error, ...actual })
      if (error) break
    }
    if (attempts.at(-1)?.error) return { ...attempts.at(-1), attempts, snapshots: [] }
    const setControl = async (label: string, value: string, operationId: string) => {
      observation = await actions.inputPublished('rain-range-run', { operationId,
        handle: observation.elements.find(element => element.tag === 'input' && element.label === label)!.handle, value })
    }
    await setControl('硬化比例百分比', '40', 'hardening-40')
    const snapshots = []
    for (const [index, value] of ['30', '20', '30'].entries()) {
      await setControl('土壤入渗能力I毫米', value, 'infiltration-' + index)
      const png = (await actions.readResource('rain-range-run', observation.image.resourceId)).bytes
      const screenshot = path.join(directory, `snapshot-I${value}-${index}.png`)
      await fs.writeFile(screenshot, png)
      const image = nativeImage.createFromBuffer(Buffer.from(png))
      const bar = observation.elements.find(element => element.label === 'Water balance paint')!
      const size = image.getSize(), scale = size.width / observation.observationScope!.viewport!.width
      // At P40/f40 the green share moves between 30% (I20) and 45% (I30).
      // This pixel is inside the changed region, well away from both edges.
      const pixel = (Math.floor((bar.rect.y + bar.rect.height / 2) * scale) * size.width
        + Math.floor((bar.rect.x + bar.rect.width * .375) * scale)) * 4
      const color = [...image.toBitmap().subarray(pixel, pixel + 4)]
      snapshots.push({ requested: value, actual: observation.elements.find(element => element.tag === 'input' && element.label === '土壤入渗能力I毫米')!.value,
        inputs: observation.elements.filter(element => element.tag === 'input').map(element => ({ label: element.label, value: element.value })),
        values: observation.elements.filter(element => element.tag === 'strong').map(element => element.text), color,
        formula: observation.elements.find(element => element.tag === 'p' && element.text.includes(' × min('))?.text,
        generation: observation.generation, resourceId: observation.image.resourceId, screenshot })
    }
    return { ...attempts.at(-1), attempts, snapshots }
  } finally { actions.stopRun('rain-range-run'); published.dispose() }
})

Reflect.set(globalThis, 'runPublishedContentsFrameRegression', async () => {
  await app.whenReady()
  const lifecycle: unknown[] = []
  const onCreated = (_event: Electron.Event, contents: Electron.WebContents) => {
    contents.on('console-message', event => { if (['warning', 'error'].includes(event.level)) lifecycle.push({ type: 'console', level: event.level, message: event.message }) })
    contents.on('did-fail-load', (_event, code, description, url) => lifecycle.push({ type: 'load-failed', code, description, url }))
    contents.on('did-finish-load', () => lifecycle.push({ type: 'load-finished', url: contents.getURL() }))
  }
  app.on('web-contents-created', onCreated)
  const project = createBlankCourseProjectV10('Display contents frame regression')
  const surface = testContainerInstance(project, 0)
  project.definitions.lab = { id: 'lab', role: 'content', implementation: { kind: 'source', language: 'javascript', source: `
export default { document: 'web', mount({root}) {
  root.style.cssText='position:relative;width:700px;height:350px;background:white';
  const contents=document.createElement('div');contents.style.cssText='display:contents;overflow:hidden';
  const make=(label,x)=>{const frame=document.createElement('iframe');frame.style.cssText='position:absolute;left:'+x+'px;top:40px;width:150px;height:80px;border:0';
    frame.srcdoc='<button aria-label="'+label+'">'+label+'</button>';return frame};
  contents.append(make('contents-visible',20));root.append(contents);
  const hidden=document.createElement('div');hidden.dataset.testHidden='';hidden.append(make('hidden-frame',190));root.append(hidden);
  const clip=document.createElement('div');clip.dataset.testClip='';clip.style.cssText='position:absolute;left:360px;top:40px;width:150px;height:80px;overflow:hidden';
  const clipped=make('clipped-frame',0);clipped.style.top='0';clip.append(clipped);root.append(clip);
  const covered=make('covered-frame',530);root.append(covered);
  return {update(){},dispose(){root.replaceChildren()}};
}};` } }
  project.instances.lab = { id: 'lab', definitionId: 'lab', data: {}, frame: { width: 700, height: 350, transform: [1, 0, 0, 1, 25, 25] } }
  surface.childIds = ['lab']
  const snapshot: ViewObservationSnapshot = { documentId: 'contents-frame-fixture', epoch: 'fixture-epoch', revision: project.revision,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } }, binding: { kind: 'untitled', suggestedName: 'fixture.h5lesson' },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const published = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', snapshot: async () => snapshot })
  const actions = new HtmlActionService({ preview: { async automationContext() { throw new Error('No HTML preview in fixture') },
    async automationContextForDocument() { throw new Error('No HTML preview in fixture') } },
    published, frames: new HtmlActionDesktopPort(), images: new ObservationImageStore(directory) })
  const target = { snapshot, identity: { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    projectId: project.id, locationId: surface.id, stateId: null } }
  let stage = 'first-observation'
  const preTimeout = async (seconds: number) => {
    const readFrame = async (frame: Electron.WebFrameMain) => {
      const query = Promise.resolve().then(() => frame.executeJavaScript(`(() => ({url:location.href,readyState:document.readyState,
        visibility:document.visibilityState,fonts:document.fonts?.status,player:typeof window.coursePlayer,ready:typeof window.coursePlayerReady,
        frames:Array.from(document.querySelectorAll('iframe')).map(node=>{const r=node.getBoundingClientRect(),s=getComputedStyle(node);
          return {src:node.getAttribute('src'),srcdoc:node.hasAttribute('srcdoc'),x:r.x,y:r.y,width:r.width,height:r.height,display:s.display,visibility:s.visibility}})}))()`))
      return Promise.race([query.catch(cause => ({ error: String(cause) })), new Promise(resolve => setTimeout(() => resolve({ error: 'diagnostic-timeout' }), 2000))])
    }
    const windows = await Promise.all(BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(async window => ({
      url: window.webContents.getURL(), frames: await Promise.all(window.webContents.mainFrame.framesInSubtree.map(async frame => ({
        frameId: frame.frameTreeNodeId, url: frame.url, parentId: frame.parent?.frameTreeNodeId, detail: await readFrame(frame) }))) }))).catch(cause => [{ error: String(cause) }])
    await fs.writeFile(path.join(directory, `contents-frame-pre-timeout-${seconds}.json`), JSON.stringify({ stage, lifecycle, windows }, null, 2)).catch(() => {})
  }
  const captures: Promise<void>[] = []
  const timers = [8, 14].map(seconds => setTimeout(() => { captures.push(preTimeout(seconds)) }, seconds * 1000))
  try {
    const first = await actions.observePublished('contents-frame-run', target)
    stage = 'inspect-frames'
    const labels = first.elements.map(element => element.label)
    const window = BrowserWindow.getAllWindows().find(value => !value.isDestroyed())!
    const frames = await Promise.all(window.webContents.mainFrame.framesInSubtree.map(async frame => ({ frame,
      label: await frame.executeJavaScript('document.querySelector("button")?.getAttribute("aria-label") ?? null').catch(() => null) })))
    const scopeFor = (observation: PublishedActionObservation, label: string) => {
      const found = frames.find(value => value.label === label)?.frame
      return observation.observationScope?.frames.find(item => item.frameId === found?.frameTreeNodeId)
    }
    const visible = frames.find(value => value.label === 'contents-visible')?.frame
    if (!visible) throw new Error('Visible srcdoc frame missing')
    const actualGeometry = await visible.parent!.executeJavaScript(`(() => {
      const owner=Array.from(document.querySelectorAll('iframe')).find(frame=>frame.srcdoc.includes('contents-visible'));
      const wrapper=owner?.parentElement, rect=wrapper?.getBoundingClientRect();
      return {display:wrapper&&getComputedStyle(wrapper).display,overflow:wrapper&&getComputedStyle(wrapper).overflowX,width:rect?.width,height:rect?.height};
    })()`)
    await visible.executeJavaScript(`window.__trusted=false;document.querySelector('button').addEventListener('click',event=>{window.__trusted=event.isTrusted})`)
    const button = first.elements.find(element => element.label === 'contents-visible')
    if (!button) return { labels, actualGeometry, visibleFrameObserved: false }
    stage = 'visible-click'
    await actions.clickPublished('contents-frame-run', { operationId: 'visible-click', handle: button.handle })
    const trusted = await visible.executeJavaScript('window.__trusted')
    const fixtureFrame = visible.parent!
    await fixtureFrame.executeJavaScript(`(() => {
      const hidden=document.querySelector('[data-test-hidden]'),clip=document.querySelector('[data-test-clip]');
      if(!hidden||!clip)throw new Error('Visibility fixtures missing');
      hidden.style.display='none';clip.style.width='0';clip.style.height='0';
    })()`)
    stage = 'covered-observation'
    const again = await actions.observePublished('contents-frame-run', target)
    const finalLabels = again.elements.map(element => element.label)
    const covered = again.elements.find(element => element.label === 'covered-frame')
    const coveredFrame = frames.find(value => value.label === 'covered-frame')?.frame
    if (!coveredFrame?.parent) throw new Error('Covered-test frame missing')
    // Add the blocker only after paint/observation, so the fixture does not
    // require a fully occluded iframe to produce animation frames for capture.
    await coveredFrame.parent.executeJavaScript(`(() => {
      const owner=Array.from(document.querySelectorAll('iframe')).find(frame=>frame.srcdoc.includes('covered-frame'));
      if(!owner)throw new Error('Covered-test owner missing');
      const overlay=document.createElement('div');overlay.style.cssText='position:absolute;left:530px;top:40px;width:150px;height:80px;background:black';owner.parentElement.append(overlay);
    })()`)
    let coveredError: { message: string; dispatch?: string; application?: string } | undefined
    if (covered) {
      stage = 'covered-click'
      try { await actions.clickPublished('contents-frame-run', { operationId: 'covered-click', handle: covered.handle }) }
      catch (error) {
        const receipt = (error as { actionReceipt?: { dispatch?: string; application?: string } }).actionReceipt
        coveredError = { message: error instanceof Error ? error.message : String(error), dispatch: receipt?.dispatch, application: receipt?.application }
      }
    }
    return { labels: finalLabels, actualGeometry, visibleFrameObserved: true, trusted, coveredObserved: Boolean(covered), coveredError,
      hiddenScope: scopeFor(again, 'hidden-frame'), clippedScope: scopeFor(again, 'clipped-frame') }
  } catch (error) {
    const diagnostic = async (frame: Electron.WebFrameMain) => {
      const details = Promise.resolve().then(() => frame.executeJavaScript(`(() => ({url:location.href,readyState:document.readyState,visibility:document.visibilityState,
        fonts:document.fonts?.status,player:typeof window.coursePlayer,ready:typeof window.coursePlayerReady,
        frames:Array.from(document.querySelectorAll('iframe')).map(node=>{const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
          return {src:node.getAttribute('src'),srcdoc:node.hasAttribute('srcdoc'),width:rect.width,height:rect.height,display:style.display,visibility:style.visibility}})}))()`))
      return Promise.race([details.catch(cause => ({ error: String(cause) })), new Promise(resolve => setTimeout(() => resolve({ error: 'frame-diagnostic-timeout' }), 2000))])
    }
    const windows = await Promise.all(BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(async window => ({
      url: window.webContents.getURL(), frames: await Promise.all(window.webContents.mainFrame.framesInSubtree.map(async frame => ({
        frameId: frame.frameTreeNodeId, url: frame.url, parentId: frame.parent?.frameTreeNodeId, detail: await diagnostic(frame) }))) }))).catch(cause => [{ diagnosticError: String(cause) }])
    await fs.writeFile(path.join(directory, 'contents-frame-failure.json'), JSON.stringify({ stage, error: String(error),
      stack: error instanceof Error ? error.stack : undefined, cause: error instanceof Error ? String(error.cause ?? '') : '', lifecycle, windows }, null, 2)).catch(() => {})
    throw error
  } finally {
    for (const timer of timers) clearTimeout(timer)
    await Promise.allSettled(captures)
    app.off('web-contents-created', onCreated); actions.stopRun('contents-frame-run'); published.dispose()
  }
})
