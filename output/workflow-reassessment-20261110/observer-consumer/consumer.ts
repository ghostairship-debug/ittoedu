import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, type Page } from '@playwright/test'
import { HtmlActionService, type HtmlActionObservation } from '../../../src/main/workbench/observation/HtmlActionService'
import type { HtmlPreviewAutomationContext } from '../../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { HtmlActionFramePort } from '../../../src/main/workbench/observation/HtmlActionDesktopPort'
import type { HtmlPageState, HtmlPageActionResult } from '../../../src/main/workbench/observation/HtmlActionPageScript'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'

const directory = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(directory, '../../..')
const identity = JSON.parse(await readFile(path.join(directory, 'scripts.identity.json'), 'utf8'))
const artifactPath = path.join(root, identity.artifact.path), artifactUrl = pathToFileURL(artifactPath).href
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const bytes = await readFile(artifactPath)
assert.equal(hash(bytes), identity.artifact.sha256, 'Use the exact original artifact')
const payload = /<script id="course-data" type="application\/json">([\s\S]*?)<\/script>/.exec(bytes.toString('utf8'))?.[1]
assert.ok(payload, 'Original compiled course payload')
const project = JSON.parse(payload).course
const rootIds: string[] = project.rootIds
assert.equal(rootIds.length, 3)
const labels = ['01 · 情境', '02 · 比较', '03 · 建议']
const expectedPath = [0, 1, 2, 0], viewport = { width: 1280, height: 720 }
const imageDirectory = path.join(directory, 'image-cache')
await mkdir(imageDirectory, { recursive: true })
const facts: any = {
  status: 'running', startedAt: new Date().toISOString(), artifact: identity.artifact, scripts: identity,
  modelCalls: 0, productionSourceChanged: false, productionDistChanged: false,
  authoredDomChangedByHarness: false, nativeCaptureHandlerRewritten: false, navigationApiCallsByHarness: 0,
  fixtureBoundary: {
    real: ['Chrome', 'original offline HTML', 'old/new htmlActionPageOperation', 'HtmlActionService handles/receipts',
      'ObservationImageStore', 'Playwright mouse.click browser input'],
    fixture: ['HTML preview context/lease identity', 'frame transport over Playwright rather than Electron IPC',
      'one main frame; no general nested-frame adapter'],
    notClaimed: ['full Electron IPC end-to-end', 'complete model task acceptance', 'quality of all authored content'],
  },
  rootIds, expectedPath, variants: [], pageErrors: [], externalRequests: [],
}
const persist = () => writeFile(path.join(directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n')
await persist()
const browser = await chromium.launch({ headless: true, executablePath: identity.chromeExecutable })
facts.browserVersion = browser.version()

// Readiness and this passive input observer never modify author nodes or the
// existing native capture handler. No navigation action is issued by the harness.
const readyScript = [
  '(async()=>{',
  'const player=window.coursePlayerReady ? await window.coursePlayerReady : window.coursePlayer;',
  'if(player?.waitForCaptureReady) await player.waitForCaptureReady();',
  'await document.fonts?.ready;',
  'await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));',
  '})()',
].join('\n')
const readLocationScript = '(()=>{const state=window.coursePlayer.navigation.read();return {locationId:state.locationId,scenes:state.scenes.map(scene=>scene.id)};})()'
const installEventObserverScript = [
  '(()=>{window.__observerConsumerTrustedEvents=[];window.__observerConsumerLateEvents=[];',
  'const record=(events,event,phase)=>{',
  "const target=event.composedPath().find(node=>node instanceof Element&&node.hasAttribute('data-guoling-node-click'));",
  'events.push({phase,isTrusted:event.isTrusted,clientX:event.clientX,clientY:event.clientY,',
  "nativeTarget:!!target,label:target?(target.textContent||'').replace(/\\s+/g,' ').trim():null});",
  '};',
  "window.addEventListener('click',event=>record(window.__observerConsumerTrustedEvents,event,'window-before-native-document-handler'),{capture:true,passive:true});",
  "document.addEventListener('click',event=>record(window.__observerConsumerLateEvents,event,'document-after-native-handler'),{capture:true,passive:true});})()",
].join('\n')
function compatibleEvaluation(script: string): string {
  // tsx/esbuild attaches __name calls to nested functions. Supply this local
  // serialization helper only; observer logic and author DOM remain untouched.
  return script.includes('__name(')
    ? '(()=>{const __name=(value,name)=>Object.defineProperty(value,"name",{value:name,configurable:true});return ' + script + '})()'
    : script
}
async function waitReady(page: Page) { await page.evaluate(readyScript) }
const concise = (observation: HtmlActionObservation) => ({
  generation: observation.generation, pageIndex: observation.pageIndex, pageCount: observation.pageCount,
  elements: observation.elements.map(element => ({ tag: element.tag, label: element.label, text: element.text, handle: element.handle, rect: element.rect })),
  diagnostics: observation.diagnostics, errors: observation.errors, actionReceipt: observation.actionReceipt,
})

async function variant(name: 'old' | 'current') {
  const sourceIdentity = name === 'old' ? identity.old : identity.current
  const observeScript = await readFile(path.join(directory, sourceIdentity.observePath), 'utf8')
  const operationSource = await readFile(path.join(directory, sourceIdentity.operationPath), 'utf8')
  assert.equal(hash(observeScript), sourceIdentity.observeSha256)
  assert.equal(hash(operationSource), sourceIdentity.operationSha256)
  const context = await browser.newContext({ viewport, offline: true })
  await context.route(/^https?:/, route => route.abort())
  const page = await context.newPage()
  page.on('pageerror', error => facts.pageErrors.push({ variant: name, message: error.message }))
  page.on('request', request => { if (/^https?:/.test(request.url())) facts.externalRequests.push({ variant: name, url: request.url() }) })
  const runId = 'observer-consumer-' + name + '-' + randomUUID(), fixedFrame = 'chrome-main-frame-fixture-' + name
  const previewContext: HtmlPreviewAutomationContext = {
    webContentsId: name === 'old' ? 1001 : 1002, tabId: 'fixture-' + name, bindingPath: artifactPath,
    lease: { leaseId: 'fixture-lease-' + name, loadId: 'fixture-load-' + name, documentId: 'fixture-exported-html',
      epoch: 'fixture-epoch', revision: 1, bindingVersion: 1, url: artifactUrl },
  }
  const record: any = { variant: name, status: 'running', sourceIdentity, queries: [], observations: [], actions: [], trustedEvents: [] }
  facts.variants.push(record)
  let service: HtmlActionService | undefined
  const images = new ObservationImageStore(imageDirectory)
  const assertFrame = () => { assert.equal(page.isClosed(), false); assert.equal(page.url(), artifactUrl) }
  const sample = async () => {
    assertFrame(); await waitReady(page)
    return await page.evaluate(compatibleEvaluation(observeScript)) as HtmlPageState
  }
  const capture = async () => ({ png: Uint8Array.from(await page.screenshot()), ...viewport })
  const frames: HtmlActionFramePort = {
    async frameToken() { assertFrame(); return fixedFrame },
    async observe() { return sample() },
    async observeAndCapture() { const state = await sample(); return { state, capture: await capture() } },
    async capture() { assertFrame(); await waitReady(page); return capture() },
    async act(_context, token, input, isCurrent) {
      assertFrame(); assert.equal(token, fixedFrame); assert.equal(isCurrent?.() ?? true, true)
      assert.equal(input.type, 'click', 'This fixture dispatches clicks only')
      const beforeCount = await page.evaluate('window.__observerConsumerTrustedEvents.length') as number
      const rawScript = '(' + operationSource + ')(' + JSON.stringify(input) + ')'
      const prepared = await page.evaluate(compatibleEvaluation(rawScript)) as HtmlPageActionResult
      assert.equal(await page.evaluate('window.__observerConsumerTrustedEvents.length'), beforeCount,
        'Page operation prepares only; no synthetic dispatch')
      assert.equal(prepared.applied, true)
      assert.ok(prepared.point); assert.ok(prepared.rect)
      assert.equal(isCurrent?.() ?? true, true)
      record.actions.push({ operation: input, prepared, preparedScriptSha256: hash(rawScript),
        dispatch: 'Playwright.mouse.click', trustedEventsBefore: beforeCount })
      await page.mouse.click(prepared.point.x, prepared.point.y)
      await waitReady(page)
      const events = await page.evaluate('window.__observerConsumerTrustedEvents') as any[]
      const lateEvents = await page.evaluate('window.__observerConsumerLateEvents') as any[]
      // Save raw facts before assertions: the native document-capture handler can
      // synchronously navigate and retire the old node's derived click marker.
      record.trustedEvents = events; record.lateDocumentEvents = lateEvents
      record.actions.at(-1).event = events.at(-1)
      record.actions.at(-1).lateDocumentEvent = lateEvents.at(-1)
      record.actions.at(-1).locationAfterDispatch = await page.evaluate(readLocationScript)
      assert.equal(events.length, beforeCount + 1)
      assert.equal(events.at(-1)?.isTrusted, true); assert.equal(events.at(-1)?.nativeTarget, true)
      return prepared
    },
    async navigate() { throw new Error('Direct navigation is forbidden in this consumer') },
    onDiagnostic() { return () => {} },
  }
  async function saveObservation(observation: HtmlActionObservation, label: string) {
    const image = await service!.readResource(runId, observation.image.resourceId), filename = name + '-' + label + '.png'
    await writeFile(path.join(directory, filename), image.bytes)
    record.observations.push({ ...concise(observation), screenshot: filename, location: await page.evaluate(readLocationScript) })
    await persist()
  }
  try {
    await page.goto(artifactUrl); await waitReady(page); await page.evaluate(installEventObserverScript)
    service = new HtmlActionService({ images, frames, observationTimeoutMs: 30_000, preview: {
      async automationContext() { assertFrame(); return previewContext },
      async automationContextForDocument() { assertFrame(); return previewContext },
    } })
    await service.beginDocumentRun(runId, { documentId: previewContext.lease.documentId,
      epoch: previewContext.lease.epoch, revision: previewContext.lease.revision, viewport })
    const initial = await service.observe(runId, { detail: 'full' })
    assert.equal(initial.pageIndex, 0); assert.equal(initial.pageCount, 3)
    await saveObservation(initial, 'entry')
    const nativeHandles = initial.elements.filter(element => labels.includes(element.label))
    record.separateNativeEntryHandles = nativeHandles.map(element => ({ label: element.label, handle: element.handle, rect: element.rect }))
    if (name === 'old') assert.equal(nativeHandles.length, 0)
    else {
      assert.equal(nativeHandles.length, 3); assert.equal(new Set(nativeHandles.map(element => element.handle)).size, 3)
      for (const element of nativeHandles) {
        assert.ok(element.rect.width < viewport.width); assert.ok(element.rect.height < viewport.height)
      }
    }
    for (const label of labels) {
      const queried = await service.observe(runId, { query: label, detail: 'full' })
      record.queries.push({ query: label, ...concise(queried) })
      assert.equal(queried.elements.length, 1)
      assert.equal(queried.elements[0]!.label, name === 'old' ? '演示播放视口' : label)
      if (name === 'current') assert.ok(queried.elements[0]!.rect.width < viewport.width)
    }
    if (name === 'current') {
      let current = await service.observe(runId, { detail: 'full' })
      const visited = [current.pageIndex]
      for (const [index, destination] of expectedPath.slice(1).entries()) {
        const label = labels[destination]!, target = current.elements.filter(element => element.label === label)
        assert.equal(target.length, 1, 'One service-owned native target handle: ' + label)
        const result = await service.click(runId, { operationId: 'native-author-tab-' + index, handle: target[0]!.handle })
        assert.equal(result.actionReceipt?.dispatch, 'dispatched'); assert.equal(result.actionReceipt?.application, 'applied')
        record.actions.at(-1).serviceReceipt = result.actionReceipt
        record.actions.at(-1).immediatePageIndex = result.pageIndex
        // Only read the authored handler's result; never issue a navigation API action.
        await page.waitForFunction('window.coursePlayer.navigation.read().locationId === ' + JSON.stringify(rootIds[destination]),
          undefined, { timeout: 10_000 })
        current = await service.observe(runId, { detail: 'full' })
        assert.equal(current.pageIndex, destination)
        assert.equal((await page.evaluate(readLocationScript) as { locationId: string }).locationId, rootIds[destination])
        visited.push(current.pageIndex); await saveObservation(current, 'step-' + (index + 1) + '-page-' + destination)
      }
      record.visitedPageIndexes = visited; assert.deepEqual(visited, expectedPath)
    } else assert.equal(record.actions.length, 0)
    record.trustedEvents = await page.evaluate('window.__observerConsumerTrustedEvents')
    record.lateDocumentEvents = await page.evaluate('window.__observerConsumerLateEvents'); record.status = 'passed'
  } catch (error) {
    record.status = 'failed'; record.failure = String(error)
    record.trustedEvents = await page.evaluate('window.__observerConsumerTrustedEvents').catch(() => [])
    record.lateDocumentEvents = await page.evaluate('window.__observerConsumerLateEvents').catch(() => [])
    record.locationAtFailure = await page.evaluate(readLocationScript).catch(() => undefined)
    throw error
  }
  finally { service?.dispose(); await images.clearRun(runId); await context.close(); await persist() }
}
try {
  await variant('old'); await variant('current')
  assert.deepEqual(facts.pageErrors, []); assert.deepEqual(facts.externalRequests, [])
  facts.status = 'passed'
} catch (error) { facts.status = 'failed'; facts.failure = String(error); facts.stack = (error as Error)?.stack; process.exitCode = 1 }
finally {
  facts.artifactSha256After = hash(await readFile(artifactPath))
  if (facts.artifactSha256After !== identity.artifact.sha256) { facts.status = 'failed'; facts.artifactChanged = true; process.exitCode = 1 }
  facts.finishedAt = new Date().toISOString(); await browser.close(); await persist()
  console.log(JSON.stringify({ status: facts.status, artifactHashUnchanged: facts.artifactSha256After === identity.artifact.sha256,
    variants: facts.variants.map((value: any) => ({ variant: value.variant, status: value.status,
      separateHandles: value.separateNativeEntryHandles?.length, path: value.visitedPageIndexes, failure: value.failure })), failure: facts.failure }))
}
