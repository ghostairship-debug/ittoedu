// @vitest-environment node
import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { ImageGenerationError, ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ImageProviderPort } from '../../src/main/workbench/images/ImageProviderPort'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { frozenImageRoles } from '../../src/main/workbench/images/frozenImageRoles'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { pageDeliveryTimingBreakdown } from '../../src/main/workbench/execution/effectivePageDraft'
import { createAndReviewPage, pageEntry, pageSubmission, reviewMessages } from '../../src/main/workbench/execution/htmlCreation'
import { assemblePageAssets, recoverPageAssetJobs, unfinishedPageAssetTools, type PageAssetOptions, type PageAssetSlot } from '../../src/main/workbench/execution/pageAssetAssembly'
import { pageVerdict } from '../../src/main/workbench/execution/pageDelivery'
import type { ModelToolCall, ToolResult } from '../../src/shared/workbench/tools'
import type { ModelConnectionSnapshot } from '../../src/shared/workbench/modelProvider'

// Solid local RGB PNGs (4x2 and 2x4). The offline Chromium probe also checks their rendered pixels.
const red = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AARwjWfwYGAG+qB/l/O6VpAAAAAElFTkSuQmCC'
const blue = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWNgYPgPRlgoAGe0B/lW3DQVAAAAAElFTkSuQmCC'
const content = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>img{display:block;width:200px;margin:10px}#character{width:60px}button{padding:16px}</style>
<img id="background" src="cw-result:background"><img id="character" src="cw-result:character">
<button id="toggle" onclick="document.querySelector('#state').textContent='done'">切换</button><output id="state">ready</output>`
const background = { id: 'background', role: 'background', prompt: 'red' } as const
const character = { id: 'character', role: 'character', prompt: 'blue' } as const
const dependent = [background, { ...character, referenceSlots: ['background'] }]
const identity = { documentId: 'scene', epoch: 'open', revision: 1 }
const read = (data: object): ToolResult => ({ kind: 'read', data })
const ready = (htmlSource: string, job: string, resource?: string, operationId?: string) =>
  read({ job, operationId, status: 'ready', resources: [{ htmlSource, resource }] })
const failed = read({ status: 'failed', failure: { message: 'no image' } })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function review(image: (call: ModelToolCall) => ToolResult | Promise<ToolResult>, input: {
  content?: string; assets?: PageAssetSlot[]; illustration?: string; canGenerate?: boolean; signal?: AbortSignal
  assetOptions?: PageAssetOptions
} = {}) {
  const calls: ModelToolCall[] = [], stages: string[] = []
  let written: string | undefined
  const create = pageSubmission.parse({ content: input.content ?? content, assets: input.assets ?? [background, character],
    illustration: input.illustration, steps: [{ action: 'click', target: { label: '切换' }, expect: { text: 'done' } }] })
  const outcome = createAndReviewPage(async (step, call) => {
    if (call.name.startsWith('image.')) {
      calls.push(call)
      return { call, callId: step, result: await image(call) }
    }
    stages.push(step)
    if (step === 'write') written = (call.input as { content: string }).content
    const frame = { identity, readyState: 'complete', errors: [] }
    return { call, callId: step, result: read(step === 'write' ? { path: create.path, saved: true, identity }
      : { ...frame, ...(step === 'check' && { check: { status: 'passed', initial: read(frame),
        steps: [{ index: 0, before: identity, result: read(frame) }] } }) }) }
  }, input.signal, { create, canGenerate: input.canGenerate ?? true, assetOptions: input.assetOptions })
  return { calls, stages, outcome, get written() { return written } }
}

async function assertPartial(run: ReturnType<typeof review>, ref = 'cw-result:character') {
  const page = await run.outcome
  expect(run.stages).toEqual(['write', 'desktop', 'mobile', 'check'])
  expect(page.result).toMatchObject({ data: { savedPage: 'index.html' } })
  expect(page.effectiveDraft?.missing).toContain(ref)
  expect(page.inspection?.missing).toContain(ref)
  expect(pageVerdict(page.inspection!).status).not.toBe('passed')
  expect(page.timing.firstPassedAt).toBeUndefined()
  return page
}

it('admits both independent slots before either returns, and binds reversed receipts by ref', async () => {
  const first = deferred<ToolResult>(), second = deferred<ToolResult>()
  const settled: string[] = []
  const run = review(call => (call.input as { prompt: string }).prompt === 'red' ? first.promise : second.promise,
    { assetOptions: { onSlotState: slot => { if (slot.status === 'ready') settled.push(slot.id) } } })
  await vi.waitFor(() => expect(run.calls.map(c => c.input)).toEqual([{ prompt: 'red' }, { prompt: 'blue' }]))
  second.resolve(ready(blue, 'job-blue', undefined, 'op-blue'))
  await vi.waitFor(() => expect(settled).toEqual(['character']))
  expect(run.written).toBeUndefined()
  first.resolve(ready(red, 'job-red', undefined, 'op-red'))
  const page = await run.outcome
  expect(run.written).toBe(content.replace('cw-result:background', red).replace('cw-result:character', blue))
  expect(page.result).toMatchObject({ data: { assets: [
    { id: 'background', jobId: 'job-red', operationId: expect.any(String), status: 'ready', inlined: true },
    { id: 'character', jobId: 'job-blue', operationId: expect.any(String), status: 'ready', inlined: true },
  ] } })
  expect(pageVerdict(page.inspection!).status).toBe('passed')
  const messages = reviewMessages([], [], { path: 'index.html', callId: 'create', start: 0,
    result: page.result, draft: { source: page.inspection!.source } })
  for (const png of [red, blue]) expect(JSON.stringify([page.result, messages])).not.toContain(png.split(',')[1])
  if (process.env.CW025_HTML) await writeFile(process.env.CW025_HTML, run.written!)
})

it('waits for the actual parent handle before editing and respects a serial limit without dependencies', async () => {
  for (const dependencies of [true, false]) {
    const first = deferred<ToolResult>()
    const run = review(call => (call.input as { prompt: string }).prompt === 'red' ? first.promise : ready(blue, 'char'),
      dependencies ? { assets: dependent } : { assetOptions: { maxConcurrency: 1 } })
    await vi.waitFor(() => expect(run.calls).toHaveLength(1))
    first.resolve(ready(red, 'bg', 'parent-handle'))
    await run.outcome
    expect(run.calls).toEqual([{ name: 'image.generate', input: { prompt: 'red' } }, dependencies
      ? { name: 'image.edit', input: { prompt: 'blue', references: ['parent-handle'] } }
      : { name: 'image.generate', input: { prompt: 'blue' } }])
    expect(run.written).toContain(blue)
  }
})

it('blocks rather than sending an edit without its failed parent', async () => {
  const run = review(() => failed, { assets: dependent })
  const page = await assertPartial(run)
  expect(run.calls.map(c => c.name)).toEqual(['image.generate'])
  expect(page.result).toMatchObject({ data: { assets: [
    { status: 'failed', error: 'no image' }, { status: 'blocked', blockedBy: ['background'] },
  ] } })
})

it('reopens the ready original and queries only the unknown job without reissuing either operation', async () => {
  const run = review(() => read({ job: 'job-2', status: 'running' }), { assetOptions: { existingJobs: {
    background: { jobId: 'job-1', operationId: 'op-1', status: 'ready', htmlSource: red },
    character: { jobId: 'job-2', operationId: 'op-2', status: 'unknown' },
  } } })
  const page = await assertPartial(run)
  expect(run.calls).toEqual([{ name: 'image.status', input: { job: 'job-2' } }])
  expect(run.written).toContain(red)
  expect(page.result).toMatchObject({ data: { assets: [
    { status: 'ready', operationId: 'op-1', jobId: 'job-1' },
    { status: 'unknown', operationId: 'op-2', jobId: 'job-2' },
  ] } })
})

it('uses a recovered ready status even without authority to generate', async () => {
  const run = review(() => ready(blue, 'job-2'), { canGenerate: false, assets: [
    { ...background, source: red }, { id: 'character', role: 'character', jobId: 'job-2' },
  ], assetOptions: { authorizedSources: new Set([red]) } })
  const page = await run.outcome
  expect(run.calls).toEqual([{ name: 'image.status', input: { job: 'job-2' } }])
  expect(run.written).toContain(blue)
  expect(page.effectiveDraft?.missing).toEqual([])
})

it('queries the original operation and drops mismatched job receipts without sending a new prompt', async () => {
  const run = review(() => ready(blue, 'other-job'), { assets: [{ ...character, operationId: 'tool:abc' }],
    content: '<img src="cw-result:character">' })
  const page = await assertPartial(run)
  expect(run.calls).toEqual([{ name: 'image.status', input: { job: 'image-tool:abc' } }])
  expect(run.written).not.toContain(blue)
  expect(page.result).toMatchObject({ data: { assets: [{ operationId: 'tool:abc', status: 'unknown' }] } })
})

it('validates the concurrency limit before submitting a billable operation', async () => {
  const runTool = vi.fn(async () => ({ result: failed }))
  await expect(assemblePageAssets({ content, slots: [background], canGenerate: true, maxConcurrency: 0, runTool }))
    .rejects.toThrow(RangeError)
  expect(runTool).not.toHaveBeenCalled()
})

it.each(['abort', 'revoked', 'revision'])('drops a late receipt after %s and never writes', async cause => {
  const controller = new AbortController(), first = deferred<ToolResult>()
  let authorized = true, revision = 1
  const run = review(() => first.promise, { signal: controller.signal, assetOptions: { maxConcurrency: 1,
    initialRevision: revision, checkCurrent: initial => initial === revision, isAuthorized: () => authorized } })
  await vi.waitFor(() => expect(run.calls).toHaveLength(1))
  if (cause === 'abort') controller.abort()
  if (cause === 'revoked') authorized = false
  if (cause === 'revision') revision++
  first.resolve(ready(red, 'late'))
  const page = await run.outcome
  expect(run.calls).toHaveLength(1)
  expect(run.stages).toEqual([])
  expect(page.result).toMatchObject({ data: { savedPage: null, assets: expect.arrayContaining([
    expect.objectContaining({ id: 'background', jobId: 'late', status: 'stale-dropped', applied: false }),
  ]) } })
  expect(JSON.stringify(page.result)).not.toContain(red)
})

it.each(['not-started', 'stopped', 'user-denied'])('stops interrupted submissions and legacy denial before writing on %s', async cause => {
  for (const assets of cause === 'user-denied' ? [[]] : [[], [{ ...background, ref: 'cw-result:artwork' }]]) {
    const run = review(() => cause === 'user-denied' ? { kind: 'error', code: cause, message: 'declined' }
      : read({ status: cause }), { content: '<img src="cw-result:artwork">', assets, illustration: 'red' })
    expect((await run.outcome).result).toMatchObject({ data: { savedPage: null } })
    expect(run.stages).toEqual([])
  }
})

it('keeps the good image and reviews both sizes and interaction on a failed second image', async () => {
  const run = review(call => (call.input as { prompt: string }).prompt === 'red' ? ready(red, 'bg') : failed)
  const page = await assertPartial(run)
  expect(run.written).toContain(red)
  expect(page.result).toMatchObject({ data: { assets: [{ status: 'ready' }, { status: 'failed', error: 'no image' }] } })
})

it('degrades only to an explicitly authorized existing image and omits inline pixels from facts', async () => {
  for (const fallback of [blue, red, 'https://outside.invalid/img.png', '']) {
    const run = review(() => failed, { assets: [{ ...character, fallback }], content: '<img src="cw-result:character">',
      assetOptions: { authorizedSources: new Set([blue, 'https://outside.invalid/img.png', '']) } })
    if (fallback !== blue) {
      await assertPartial(run)
      expect(run.written).not.toContain('data:image')
      continue
    }
    const page = await run.outcome
    expect(run.written).toContain(blue)
    expect(page.result).toMatchObject({ data: { assets: [{ status: 'degraded', degraded: true,
      degradedFrom: 'failed', source: expect.any(String) }], missing: [] } })
    expect(JSON.stringify(page.result)).not.toContain(blue.split(',')[1])
  }
})

it('preserves legacy failure, merges artwork once, and ignores text mentions and self-drawn SVG', async () => {
  const legacy = { content: '<img src="cw-result:artwork">', illustration: 'red' }
  const noImage = review(() => failed, { ...legacy, assets: [], canGenerate: false })
  expect((await noImage.outcome).result).toMatchObject({ data: { savedPage: null } })
  expect(noImage.calls).toEqual([])
  const merged = review(() => ready(red, 'bg'), { ...legacy, assets: [{ ...background, ref: 'cw-result:artwork' }] })
  await merged.outcome
  expect(merged.calls).toHaveLength(1)
  expect(merged.written).toContain(red)
  const alias = review(() => ready(red, 'bg'), { ...legacy, content: legacy.content + '<img src="cw-result:background">',
    assets: [{ ...background, id: 'artwork', ref: 'cw-result:background' }] })
  const page = await alias.outcome
  expect(alias.calls).toHaveLength(1)
  expect(alias.written).toBe(`<img src="${red}"><img src="${red}">`)
  expect(page.inspection?.missing).toEqual([])
  const separate = review(() => ready(blue, 'art'), { ...legacy, content: legacy.content + '<img src="cw-result:character">',
    assets: [character] })
  await separate.outcome
  expect(separate.calls).toHaveLength(2)
  const text = review(() => failed, { content: '<p>cw-result:background</p><svg></svg>' })
  await text.outcome
  expect(text.calls).toEqual([])
  expect(text.written).toBe('<p>cw-result:background</p><svg></svg>')
})

it('admits existing sources but never requests a new image without capability', async () => {
  const run = review(() => failed, { canGenerate: false, assets: [
    { id: 'background', role: 'background', source: red }, character,
  ], assetOptions: { authorizedSources: source => source === red } })
  const page = await assertPartial(run)
  expect(run.calls).toEqual([])
  expect(run.written).toContain(red)
  expect(page.result).toMatchObject({ data: { assets: [{ status: 'ready' }, { status: 'unauthorized' }] } })
})

it('diagnoses cycles and unknown references without issuing work', async () => {
  for (const parent of ['character', 'absent']) {
    const run = review(() => failed, { assets: [{ ...background, referenceSlots: [parent] }, dependent[1]] })
    const page = await assertPartial(run)
    expect(run.calls).toEqual([])
    expect(page.result).toMatchObject({ data: { assets: [
      { status: 'failed', error: expect.stringMatching(parent === 'character' ? /循环|cycle/i : /absent/) },
      { status: parent === 'character' ? 'failed' : 'blocked' },
    ] } })
  }
})

it('publishes assets and rejects ambiguous identities, traversal, whitespace and empty jobs', () => {
  expect(pageEntry({ name: 'view.check', description: '', inputSchema: {} }, true)[0].inputSchema.properties)
    .toMatchObject({ assets: { type: 'array' }, illustration: { type: 'string' } })
  for (const slot of [{ ...background, id: '../bg' }, { ...background, id: 'b g' },
    { ...background, ref: 'https://outside.invalid/a' }, { ...background, prompt: ' ' }])
    expect(pageSubmission.safeParse({ content, assets: [slot] }).success).toBe(false)
})

it.each([true, false])('keeps explicit refs when artwork is another slot ID, background first %s', async bgFirst => {
  const bg = deferred<ToolResult>(), hero = deferred<ToolResult>()
  const settled: string[] = []
  const run = review(c => (c.input as { prompt: string }).prompt === 'red' ? bg.promise : hero.promise, {
    illustration: 'legacy', content: '<img src="cw-result:artwork"><img src="cw-result:hero">',
    assets: [{ ...background, id: 'bg', ref: 'cw-result:artwork' }, { ...character, id: 'artwork', ref: 'cw-result:hero' }],
    assetOptions: { onSlotState: s => settled.push(s.id) },
  })
  await vi.waitFor(() => expect(run.calls).toHaveLength(2))
  const giveBg = () => bg.resolve(ready(red, 'image-red')), giveHero = () => hero.resolve(ready(blue, 'image-blue'))
  if (bgFirst) giveBg()
  else giveHero()
  await vi.waitFor(() => expect(settled).toEqual([bgFirst ? 'bg' : 'artwork']))
  if (bgFirst) giveHero()
  else giveBg()
  const page = await run.outcome
  expect(run.written).toBe('<img src="' + red + '"><img src="' + blue + '">')
  expect(page.result).toMatchObject({ data: { assets: [
    { id: 'bg', status: 'ready', operationId: 'red' }, { id: 'artwork', status: 'ready', operationId: 'blue' },
  ] } })
})

it('honors an explicit artwork owner even when the implicit slot is listed first', async () => {
  const run = review(() => ready(red, 'image-red'), { content: '<img src="cw-result:artwork">', illustration: 'legacy',
    assets: [{ ...character, id: 'artwork' }, { ...background, ref: 'cw-result:artwork' }] })
  await run.outcome
  expect(run.calls).toEqual([{ name: 'image.generate', input: { prompt: 'red' } }])
  expect(run.written).toBe('<img src="' + red + '">')
})

it('keeps an explicit artwork slot in assets mode on denial even with illustration', async () => {
  const run = review(() => ({ kind: 'error', code: 'user-denied', message: 'declined' }), {
    content: '<img src="cw-result:artwork">', illustration: 'legacy', assets: [{ ...background, ref: 'cw-result:artwork' }],
  })
  await assertPartial(run, 'cw-result:artwork')
  expect(run.calls).toHaveLength(1)
})

it.each(['red', 'blue'])('reviews the remaining draft when only %s is denied', async denied => {
  const run = review(c => {
    const { prompt } = c.input as { prompt: string }
    return prompt === denied ? { kind: 'error', code: 'user-denied', message: 'declined' }
      : ready(prompt === 'red' ? red : blue, 'image-' + prompt)
  }, { assetOptions: { maxConcurrency: 1 } })
  const missing = denied === 'red' ? background : character
  const page = await assertPartial(run, 'cw-result:' + missing.id)
  expect(run.calls).toHaveLength(2)
  expect(run.written).toContain(denied === 'red' ? blue : red)
  expect(page.result).toMatchObject({ data: { assets: expect.arrayContaining([
    expect.objectContaining({ id: missing.id, status: 'unauthorized', applied: false }),
    expect.objectContaining({ status: 'ready', applied: true }),
  ]) } })
})

it('accepts just the operation ID and refuses unrelated job IDs without looking them up', async () => {
  const slot = { id: 'character', role: 'character', operationId: 'abc' } as const
  const html = '<img src="cw-result:character">'
  const run = review(() => ready(blue, 'image-abc'), { content: html, assets: [slot], canGenerate: false })
  await run.outcome
  expect(run.calls).toEqual([{ name: 'image.status', input: { job: 'image-abc' } }])
  expect(run.written).toContain(blue)
  const mismatch = review(() => ready(blue, 'image-other'), { content: html, assets: [{ ...slot, jobId: 'image-other' }] })
  const page = await assertPartial(mismatch)
  expect(mismatch.calls).toEqual([])
  expect(page.result).toMatchObject({ data: { assets: [{ status: 'unknown', error: '操作号与原作业号不符' }] } })
})

it('never presents a lost receipt call ID or step as an operation ID', async () => {
  const run = await assemblePageAssets({ content, slots: [character], canGenerate: true,
    runTool: async () => ({ callId: 'id-of-call', result: { kind: 'error', code: 'tool-outcome-unknown', message: 'lost' } }) })
  expect(run.assets[0].status).toBe('unknown')
  expect(run.assets[0].operationId).toBeUndefined()
  expect(run.assets[0].jobId).toBeUndefined()
  const jobs = recoverPageAssetJobs([{ origin: 'host', callId: 'page:art:character', providerCallId: 'call', requestId: 'req',
    state: 'returned', call: { name: 'image.generate', input: { prompt: 'blue' } },
    result: { kind: 'error', code: 'tool-outcome-unknown', message: 'lost' } }], 'page')
  const resumed = review(() => failed, { assets: [character], assetOptions: { existingJobs: jobs } })
  await assertPartial(resumed)
  expect(resumed.calls).toEqual([])
})

it('filters script text and logs but still binds URLs in the same script', async () => {
  const ref = 'cw-result:background'
  const labels = [
    'document.body.textContent="cw-result:background"', 'el.innerText=`cw-result:background`',
    'n.nodeValue="cw-result:background"', 'console.warn("label", "cw-result:background")', 'alert("cw-result:background")',
    ...['aria-label', 'title', 'alt', 'data-note'].map(name => 'el.setAttribute("' + name + '","' + ref + '")'),
  ].join(';') + ';'
  const text = review(() => failed, { content: '<script>' + labels + '</script>' })
  const page = await text.outcome
  expect(text.calls).toEqual([])
  expect(text.written).toBe('<script>' + labels + '</script>')
  expect(page.inspection?.missing).toEqual([])
  const urls = ['img.src', 'video.poster', 'link.href', 'const src'].map(lhs => lhs + '="' + ref + '";').join('')
    + 'el.setAttribute("src","' + ref + '");const o={url:"' + ref + '"};el.style.backgroundImage="url(' + ref + ')"'
  const mixed = review(() => ready(red, 'image-bg'), { content: '<script>' + labels + urls + '</script>' })
  await mixed.outcome
  expect(mixed.calls).toHaveLength(1)
  expect(mixed.written).toBe('<script>' + labels + urls.replaceAll(ref, red) + '</script>')
})

it.each([
  'el["textContent"] = "cw-result:bg"',
  'el.innerText += "cw-result:bg"',
  'el.textContent = ok ? "cw-result:bg" : "no"',
  'console.log(ok ? "cw-result:bg" : "no")',
  'console.log(`debug ${"cw-result:bg"}`)',
  'alert((ok, ok && "cw-result:bg"))',
  'el.setAttribute("data-note", ok || "cw-result:bg")',
])('leaves a nested script text sink untouched: %s', async expression => {
  const html = '<script>' + expression + '</script>'
  const run = review(() => ready(red, 'image-red'), { content: html, assets: [{ ...background, id: 'bg' }] })
  const page = await run.outcome
  expect(run.calls).toEqual([])
  expect(run.written).toBe(html)
  expect(page.inspection?.missing).toEqual([])
})

it('keeps the image consumer on either side of a nested text assignment', async () => {
  const html = '<script>img.src = el.textContent = "cw-result:bg";console.log(img["src"] = "cw-result:bg")</script>'
  const run = review(() => ready(red, 'image-red'), { content: html, assets: [{ ...background, id: 'bg' }] })
  await run.outcome
  expect(run.calls).toEqual([{ name: 'image.generate', input: { prompt: 'red' } }])
  expect(run.written).toBe(html.replaceAll('cw-result:bg', red))
})

it('counts parallel intervals only once before deducting overlapping approvals', () => {
  const stages = [{ stage: 'artwork' as const, startedAt: 0, endedAt: 100 },
    { stage: 'artwork' as const, startedAt: 20, endedAt: 120 }]
  expect(pageDeliveryTimingBreakdown({ stages }).assetDurationMs).toBe(120)
  expect(pageDeliveryTimingBreakdown({ stages, authorizations: [{ startedAt: 40, endedAt: 60 }] }).assetDurationMs).toBe(100)
})

it('rejects encoded traversal for both source and fallback and permits authorized spaces', async () => {
  for (const path of ['%2e%2e/out.png', 'a%2f..%5cout.png', 'https%3A%2F%2Fexample.invalid/a.png',
    '%252e%252e/out.png', '%255cfoo.png', 'x%23/../a.png', 'x%3f/../a.png', '%252fabsolute.png', 'C%253A/a.png',
    'javascript%253Aalert%281%29']) {
    const run = review(() => failed, { assets: [{ ...background, source: path }, { ...character, fallback: path }],
      assetOptions: { authorizedSources: new Set([path]) } })
    const page = await assertPartial(run)
    expect(run.written).toBe(content)
    expect(page.result).toMatchObject({ data: { assets: [{ status: 'unauthorized' }, { status: 'failed' }] } })
  }
  const local = '插画/小 猫.png'
  const run = review(() => failed, { assets: [{ ...background, source: local }],
    assetOptions: { authorizedSources: new Set([local]) } })
  await run.outcome
  expect(run.written).toContain('src="' + local + '"')
  expect(run.calls).toEqual([])
})

const selection = { model: 'fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'https://fixture.invalid/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' },
} } as const

function configureImages(host: DocumentHostService, images: ImageGenerationService,
  connection: ModelConnectionSnapshot = { ...selection.connection, imageProtocol: 'openai-images' }) {
  const roles = frozenImageRoles(async role => ({ role, profileRevision: 1, profileUpdatedAt: '', connection, model: 'offline' }))
  host.tools.configureHostServices({ beginRun: grant => roles.beginRun(grant.runId), jobs: new HostJobService({ images }), htmlActions: {
    execute: async (_, identity) => ({ source: 'isolated-html-preview', identity, detail: 'state', readyState: 'complete', errors: [], elements: [] }),
    readResource: async () => { throw new Error('State checks need no screenshot') },
  }, images: {
    selection: (runId, _, operation) => roles.selection(runId, operation), describe: roles.describe, usesGenerationPlan: roles.usesGenerationPlan,
    run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
    readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images),
  } })
}

function memoryImages(generate: ImageProviderPort['generate'], beforeRunning?: (prompt: string) => Promise<void>) {
  const images = new ImageGenerationService({ directory: join(tmpdir(), 'cw025-memory'), provider: { generate } })
  type Stored = NonNullable<Awaited<ReturnType<ImageGenerationService['load']>>>
  const jobs = new Map<string, Stored>()
  const storage = images as unknown as { load: ImageGenerationService['load']; atomic: ImageGenerationService['atomic'] }
  vi.spyOn(storage, 'load').mockImplementation(async key => structuredClone(jobs.get(key)))
  vi.spyOn(storage, 'atomic').mockImplementation(async (key, value, assertActive) => {
    const job = value as Stored
    if (job.status === 'running') await beforeRunning?.(job.request.prompt)
    assertActive?.()
    jobs.set(key, structuredClone(job))
  })
  return images
}

const png = (url: string) => ({ bytes: Buffer.from(url.split(',')[1], 'base64'), mimeType: 'image/png', filename: 'scene.png' })

type PriorPage = { root: string; workspaceRoot: string; runId: string }
async function createPages(inputs: object[], denied?: string, options: { previous?: PriorPage; steerBeforeWrite?: boolean
  connection?: ModelConnectionSnapshot; permission?: 'full' | 'workspace' | 'ask' } = {}) {
  const { previous } = options
  const root = previous?.root ?? await mkdtemp(join(tmpdir(), 'cw025-pages-'))
  const workspaceRoot = previous?.workspaceRoot ?? await mkdtemp(join(root, 'pages-'))
  const host = new DocumentHostService(join(root, 'journal'))
  const provider = vi.fn<ImageProviderPort['generate']>(async request => request.prompt === 'lost-response'
    ? { status: 'failed', failure: { kind: 'transport', outcome: 'unknown', code: 'lost', message: 'lost' }, provenance: imageProvenance(request) }
    : request.prompt === 'reject-edit'
      ? { status: 'failed', failure: { kind: 'server', outcome: 'rejected', code: 'rejected', message: 'edit rejected' }, provenance: imageProvenance(request) }
      : { status: 'completed', images: [png(request.prompt === 'red' ? red : blue)], provenance: imageProvenance(request) })
  const images = new ImageGenerationService({ directory: join(root, 'jobs'), provider: { generate: provider } })
  const oldImage = vi.spyOn(images, 'readWorkspaceResource')
  if (denied) oldImage.mockResolvedValue(png(blue))
  vi.doMock('../../src/main/workbench/workbenchToolServices.js', () => ({ workbenchImageService: () => images }))
  configureImages(host, images, options.connection)
  let requests = 0
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(request) {
      const calls = (requests++ ? [] : inputs).map((input, index) => ({
        id: 'call-' + index, name: 'html.create', argumentsText: JSON.stringify(input),
      }))
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'offline-' + requests,
        actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: calls.length ? '' : 'Offline', ...(calls.length ? { tool_calls: calls.map(c => ({
          id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })) } : {}) } }
    } } })
  onTestFinished(async () => {
    vi.doUnmock('../../src/main/workbench/workbenchToolServices.js')
    await engine.shutdown()
    if (!previous) await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const approvals: string[] = []
  engine.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    const slot = event.itemId.split(':').at(-1)!
    approvals.push(slot)
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: slot === denied ? 'deny' : 'allow' })
  })
  if (options.steerBeforeWrite) {
    const preflight = host.agentFiles.preflightMutation.bind(host.agentFiles)
    vi.spyOn(host.agentFiles, 'preflightMutation').mockImplementationOnce(async (...args) => {
      const scope = await preflight(...args)
      await engine.steer(args[0].runId, 'change', '背景改为蓝色')
      return scope
    })
  }
  const start = { conversationId: 'offline', taskId: 'task', instruction: '离线制作', selection,
    inputContext: { id: 'new', capturedAt: Date.now(), instruction: '离线制作', context: [], attachments: [] },
    documents: [], workspaceRoot, permission: options.permission ?? 'workspace' as const }
  const { runId } = previous ? await engine.resume(previous.runId, start) : await engine.start(start)
  const record = (await engine.wait(runId))!
  return { record, approvals, oldImage, previous: { root, workspaceRoot, runId }, prompts: provider.mock.calls.map(([request]) => request.prompt),
    disk: (path: string) => readFile(join(workspaceRoot, path), 'utf8') }
}

const plan: ModelConnectionSnapshot = { ...selection.connection, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'subscription' } }

it.each(['full', 'workspace'] as const)('generates both plan images under %s without approval', async permission => {
  const { approvals, prompts, disk } = await createPages([{ content, assets: [background, character] }], undefined,
    { permission, connection: plan })
  expect(approvals).toEqual([])
  expect(prompts.sort()).toEqual(['blue', 'red'])
  expect(await disk('index.html')).toBe(content.replace('cw-result:background', red).replace('cw-result:character', blue))
})

it('can use the preceding generated result on the same plan without another approval', async () => {
  const next = await createPages([{ content, assets: dependent }], undefined, { connection: plan })
  expect(next.approvals).toEqual([])
  expect(next.prompts).toEqual(['red', 'blue'])
})

it('still asks before uploading an existing image or generating under explicit ask permission', async () => {
  const assets = [{ ...background, source: 'cw-result:workspace-image%3Aold' }, dependent[1]]
  const edit = await createPages([{ content, assets }], 'character', { connection: plan })
  expect(edit.approvals).toEqual(['character'])
  expect(edit.prompts).toEqual([])
  const ask = await createPages([{ content, assets: [background] }], 'background', { permission: 'ask', connection: plan })
  expect(ask.approvals).toContain('background')
  expect(ask.prompts).toEqual([])
})

it('does not inline an older readable workspace image after rejecting a new character', async () => {
  const old = 'workspace-image:old'
  const ref = 'cw-result:' + encodeURIComponent(old)
  const html = content.replace('cw-result:character', ref) + '<img src="workspace-image:other">'
  const { record, approvals, oldImage, prompts, disk } = await createPages([
    { content: html, assets: [background, { ...character, ref }] },
  ], 'character')
  expect(approvals).toEqual(['background', 'character'])
  expect(prompts).toEqual(['red'])
  expect(oldImage.mock.calls.map(([, resource]) => resource)).toEqual(['workspace-image:other'])
  expect(await disk('index.html')).toBe(html.replace('cw-result:background', red).replace('workspace-image:other', blue))
  const result = record.tools.find(t => t.call.name === 'html.create')!.result
  expect(result).toMatchObject({ kind: 'read', data: { assets: [{ status: 'ready' }, { status: 'unauthorized', ref }],
    missing: [ref], effectiveDraft: { missing: [ref] } } })
  expect((result?.kind === 'read' && (result.data as { timing: object }).timing)).not.toHaveProperty('firstPassedAt')
  expect(record.tools.filter(t => t.call.name === 'view.observe')).toHaveLength(2)
  const run = review(call => (call.input as { prompt: string }).prompt === 'red' ? ready(red, 'image-red')
    : { kind: 'error', code: 'user-denied', message: 'declined' },
  { content: content.replace('cw-result:character', ref), assets: [background, { ...character, ref }] })
  await assertPartial(run, ref)
})

it('creates two pages in one model turn with independent bg jobs and explicit cross-page reuse only', async () => {
  const page = (path: string, prompt: string) => ({ path, content: '<img src="cw-result:bg">',
    assets: [{ ...background, id: 'bg', prompt }] })
  const { record, prompts, disk } = await createPages([page('a.html', 'red'), page('b.html', 'blue')])
  const parents = record.tools.filter(t => t.call.name === 'html.create')
  expect(parents).toHaveLength(2)
  expect(parents[0].requestId).toBe(parents[1].requestId)
  expect(prompts).toEqual(['red', 'blue'])
  expect(await disk('a.html')).toBe('<img src="' + red + '">')
  expect(await disk('b.html')).toBe('<img src="' + blue + '">')
  const jobs = recoverPageAssetJobs(record.tools, 'other')
  const result = parents[0].result
  if (result?.kind !== 'read') throw new Error('No page receipt')
  const [{ jobId, operationId }] = (result.data as { assets: { jobId: string; operationId: string }[] }).assets
  expect(jobs.get('bg')).toBeUndefined()
  const runTool = vi.fn(async () => ({ result: failed }))
  for (const key of [{ jobId }, { operationId }]) {
    const reuse = await assemblePageAssets({ content, slots: [{ ...background, ...key }], canGenerate: true, existingJobs: jobs, runTool })
    expect(reuse.assets[0]).toMatchObject({ jobId, operationId, status: 'ready' })
  }
  expect(runTool).not.toHaveBeenCalled()
})

/** Hold the author at a local stream boundary so the actual host, approvals,
 * steering journal and file preflight can be interleaved without sleeps. */
async function hostRun(images?: ImageGenerationService, now?: () => number) {
  const root = await mkdtemp(join(tmpdir(), 'cw025-'))
  const host = new DocumentHostService(join(root, 'journal'))
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const entered = deferred<void>(), release = deferred<void>()
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs, now, events: new ExecutionEventStore({ directory: join(root, 'events') }),
    programmatic: new ProgrammaticToolRunner({ async execute({ call }) {
      return { status: 'completed', value: await call('file.write', { mode: 'create', path: 'old.html', content: '<p>old</p>' }) }
    } }),
    provider: { async *stream() { entered.resolve(); await release.promise } } })
  if (images) configureImages(host, images)
  const send = vi.spyOn(host.tools, 'executeOrdinaryExternal')
  if (!images) send.mockResolvedValue(failed)
  const approvals: string[] = []
  engine.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval') approvals.push(event.itemId)
  })
  const { runId } = await engine.start({ conversationId: 'offline', taskId: 'task', instruction: '本机测试',
    documents: [], workspaceRoot: root, permission: 'workspace', selection })
  onTestFinished(async () => {
    const stop = engine.stop(runId)
    release.resolve()
    await stop
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  await entered.promise
  const active = engine['active'].get(runId)!
  const invoke = (id: string, call: ModelToolCall) => engine['executeHost'](active, id, 'request', call, 0)
  const generate = (id: string) => invoke('page:art:' + id, { name: 'image.generate', input: { prompt: id } })
  const decide = async (id: string, decision: 'allow' | 'deny') => {
    const callId = 'page:art:' + id
    await vi.waitFor(() => expect(approvals).toContain(callId))
    await engine.decide({ runId, callId, decision })
  }
  return { engine, host, root, runs, runId, send, approvals, invoke, generate, decide }
}

it('retains a ready job when the gateway cannot read its resource and recovers by status alone', async () => {
  const provider = vi.fn<ImageProviderPort['generate']>(async request => ({
    status: 'completed', images: [png(blue)], provenance: imageProvenance(request),
  }))
  const images = memoryImages(provider)
  const resourceId = 'image_' + 'a'.repeat(64)
  vi.spyOn(images as unknown as { storeImage: ImageGenerationService['storeImage'] }, 'storeImage')
    .mockResolvedValue({ resourceId, digest: 'a'.repeat(64), mimeType: 'image/png', width: 2, height: 4, byteLength: png(blue).bytes.length })
  const issue = vi.spyOn(images, 'readReadyResourceFromJob').mockRejectedValueOnce(
    new ImageGenerationError('image-continuation-resource-missing', 'missing')).mockResolvedValue(png(blue))
  const { host, runId, runs, generate, decide, invoke, approvals } = await hostRun(images)
  const first = generate('character')
  await decide('character', 'allow')
  const operationId = host.tools.operationIdentity(runId, 'page:art:character'), job = 'image-' + operationId
  expect((await first).result).toMatchObject({ kind: 'error', code: 'image-continuation-resource-missing',
    data: { job, operationId, status: 'ready', stopped: false, resources: [] } })
  const tools = (await runs.read(runId))!.tools
  const inherited = unfinishedPageAssetTools([{ ...tools[0], callId: 'page',
    call: { name: 'html.create', input: { assets: [character] } }, result: read({ savedPage: 'a.html', missing: ['cw-result:character'] }) }, ...tools])
  const existingJobs = recoverPageAssetJobs([], 'resumed', inherited)
  expect(existingJobs.get('character')).toMatchObject({ jobId: job, operationId, status: 'ready' })
  const runTool = vi.fn(async (step: string, call: ModelToolCall) => {
    expect(call.name).toBe('image.status')
    return invoke('resumed:' + step, call)
  })
  const result = await assemblePageAssets({ content, slots: [character], existingJobs, canGenerate: true, runTool })
  expect(runTool.mock.calls).toEqual([['art:character', { name: 'image.status', input: { job } }]])
  expect(result.assets[0]).toMatchObject({ jobId: job, operationId, status: 'ready', applied: true })
  expect(approvals).toEqual(['page:art:character'])
  expect(provider).toHaveBeenCalledOnce()
  expect(issue).toHaveBeenCalledTimes(2)
})

it.each(['failed', 'stopped'] as const)('reads a %s ancestor without adopting the job or its cancellation rights', async status => {
  const images = memoryImages(async request => ({ status: 'failed', provenance: imageProvenance(request),
    failure: { kind: 'quota', outcome: 'rejected', code: 'image-http-429', message: 'quota' } }))
  const readOriginal = images.read.bind(images)
  const readJob = vi.spyOn(images, 'read'), stop = vi.spyOn(images, 'stop')
  const { host, root, runId, invoke, generate, decide } = await hostRun(images)
  const job = 'image-ancestor'
  const original = await images.run({ jobId: job, runId: 'parent', operation: 'generate', prompt: 'old',
    documentId: 'workspace:' + documentDigest({ root }),
    selection: { imageModel: 'offline', connection: { ...selection.connection, imageProtocol: 'openai-images' } } })
  readJob.mockImplementation(async id => id === job ? { ...original, status, stopped: status === 'stopped' } : readOriginal(id))
  host.tools.authorizeContinuationReads(runId, ['parent'])
  const coordinator = host.tools['hostTools']
  expect((await invoke('poll', { name: 'image.status', input: { job } })).result).toMatchObject({
    kind: 'read', data: { job, status, stopped: status === 'stopped', resources: [] },
  })
  expect(coordinator['jobs'].has(job)).toBe(false)
  await expect(coordinator.jobCancel(runId, { kind: 'image', jobId: job })).rejects.toThrow('图片作业不属于当前任务工作空间的已完成成果')
  expect(stop).not.toHaveBeenCalled()
  const fresh = generate('fresh')
  await decide('fresh', 'deny')
  expect((await fresh).result).toMatchObject({ code: 'user-denied' })
})

it.each(['steering', 'direct 429', 'status 429'])('blocks the provider after approval when %s arrives during running persistence', async cause => {
  const saving = deferred<void>(), release = deferred<void>()
  const provider = vi.fn<ImageProviderPort['generate']>(async request => {
    // A quota rejection is a terminal HTTP 429, without a retry timer.
    if (request.prompt === 'background') await saving.promise
    return { status: 'failed', provenance: imageProvenance(request), failure: {
      outcome: 'rejected', kind: 'quota', httpStatus: 429, code: 'image-http-429', message: 'quota', retryAfterMs: 60_000,
    } }
  })
  const images = memoryImages(provider, async prompt => {
    if (prompt === 'character') { saving.resolve(); await release.promise }
  })
  const backgroundLaunch = cause === 'status 429'
  if (backgroundLaunch) vi.spyOn(images, 'run').mockImplementation(images.start.bind(images))
  const { host, engine, runId, generate, decide, invoke } = await hostRun(images)
  const first = cause === 'steering' ? undefined : generate('background')
  if (first) {
    await decide('background', 'allow')
    await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce())
  }
  const second = generate('character')
  try {
    await decide('character', 'allow')
    if (backgroundLaunch) {
      expect((await second).result).toMatchObject({ kind: 'read', data: { status: 'preparing' } })
      await saving.promise
    } else await Promise.race([saving.promise, second.then(tool => { throw new Error(JSON.stringify(tool.result)) })])
    if (first) {
      let receipt = await first
      if (backgroundLaunch) {
        const job = 'image-' + host.tools.operationIdentity(runId, 'page:art:background')
        expect(receipt.result).toMatchObject({ kind: 'read', data: { job, status: 'preparing' } })
        await images.wait(runId, job, 1000)
        receipt = await invoke('poll', { name: 'image.status', input: { job } })
      }
      expect(receipt.result).toMatchObject({ kind: 'read', data: {
        status: 'failed', failure: { code: 'image-http-429', outcome: 'rejected' },
      } })
    } else await engine.steer(runId, 'change', '取消旧图')
  } finally { release.resolve() }
  const operationId = host.tools.operationIdentity(runId, 'page:art:character')
  const job = 'image-' + operationId
  const code = first ? 'image-rate-limited-for-run' : 'steering'
  const failure = { code, outcome: 'not-sent' }
  if (backgroundLaunch) await images.wait(runId, job, 1000)
  else expect((await second).result).toMatchObject({ kind: 'error', code, data: { job, operationId, failure } })
  expect(provider.mock.calls.map(([request]) => request.prompt)).toEqual(first ? ['background'] : [])
  expect(await images.read(job)).toMatchObject({ status: first ? 'failed' : 'stopped', failure })
})

it('rechecks steering before retrying an edit in the same image job', async () => {
  const provider = vi.fn<ImageProviderPort['generate']>(async request => ({
    status: 'failed', provenance: imageProvenance(request),
    failure: { kind: 'rate-limit', outcome: 'rejected', code: 'image-http-429', message: 'retry' },
  }))
  const images = memoryImages(provider)
  const beforeDispatch = vi.fn().mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Object.assign(new Error('cancel retry'), { code: 'steering' }))
  const result = await images.run({ jobId: 'image-retry', documentId: 'document', runId: 'run', operation: 'edit',
    referenceIds: ['parent'], prompt: 'edit',
    selection: { imageModel: 'offline', connection: { ...selection.connection, imageProtocol: 'openai-images' } } },
  { beforeDispatch, admittedReferences: [{ referenceId: 'parent', ...png(red) }] })
  expect(beforeDispatch).toHaveBeenCalledTimes(2)
  expect(provider).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ status: 'stopped', failure: { outcome: 'not-sent', code: 'steering' },
    attempts: [{ failure: { code: 'image-http-429' } }] })
  expect(result.retryAt).toBeUndefined()
})

it.each(['file.save', 'programmatic.execute'])('retains the original steering generation across the %s checkpoint', async name => {
  const { host, engine, runId, runs, invoke } = await hostRun()
  const saving = deferred<void>(), release = deferred<void>()
  const save = runs.save.bind(runs)
  const gateway = vi.spyOn(host.tools, 'executeOrdinary')
  const writer = vi.spyOn(host.agentFiles, 'execute')
  vi.spyOn(runs, 'save').mockImplementation(async (record, options) => {
    const executing = !record.steering?.length && record.tools.some(tool => tool.callId === 'old' && tool.state === 'executing')
    await save(record, options)
    if (executing) { saving.resolve(); await release.promise }
  })
  const operation = invoke('old', { name, input: name === 'file.save' ? {} : { code: 'await call("file.write", {})' } })
  try {
    await Promise.race([saving.promise, operation.then(tool => { throw new Error(JSON.stringify(tool.result)) })])
    await engine.steer(runId, 'change', '保留当前版本')
  } finally { release.resolve() }
  const parent = await operation
  const child = name === 'file.save' ? parent : (await runs.read(runId))!.tools.find(t => t.callId === 'old:ptc:1')
  expect(child).toMatchObject({ notInvokedReason: 'steering', result: { data: { status: 'not-started' } } })
  expect(gateway).not.toHaveBeenCalled()
  expect(writer).not.toHaveBeenCalled()
})

it('checks for steering after EPERM before the real exclusive creation falls back to copyFile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cw025-exclusive-'))
  const files = new WorkspaceFiles()
  const { workspaceId, rootEntryId } = await files.registerRoot(root)
  let changed = false
  const link = vi.spyOn(fs, 'link').mockImplementationOnce(async () => {
    changed = true
    throw Object.assign(new Error('Hard links unavailable'), { code: 'EPERM' })
  })
  const copy = vi.spyOn(fs, 'copyFile')
  try {
    const result = await files.createFile({ operationId: 'exclusive', workspaceId, targetDirectoryId: rootEntryId,
      name: 'old.html', format: 'file', exclusive: true, bytes: Buffer.from('old') },
    () => { if (changed) throw new Error('steering') })
    expect(link).toHaveBeenCalledOnce()
    expect(result.status).toBe('failed')
    expect(copy).not.toHaveBeenCalled()
    expect(await fs.readdir(root)).toEqual([])
  } finally {
    link.mockRestore()
    copy.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

it('queues two actual host approvals and sends only the separately approved second request', async () => {
  const { engine, send, approvals, generate, decide } = await hostRun()
  const queue = vi.spyOn(engine as unknown as { waitForApproval: ExecutionEngine['waitForApproval'] }, 'waitForApproval')
  const first = generate('background')
  await vi.waitFor(() => expect(approvals).toEqual(['page:art:background']))
  const second = generate('character')
  await vi.waitFor(() => expect(queue).toHaveBeenCalledTimes(2))
  expect(approvals).toHaveLength(1)
  await decide('background', 'deny')
  expect((await first).result).toMatchObject({ code: 'user-denied' })
  await decide('character', 'allow')
  await second
  expect(send.mock.calls.map(args => args[1])).toEqual(['page:art:character'])
})

it('recovers the original host tool records and updates an unknown slot from a status receipt', async () => {
  const { send, generate, decide, runId, runs } = await hostRun()
  send.mockResolvedValueOnce(ready(red, 'image-one', 'original-resource'))
    .mockResolvedValueOnce(read({ job: 'image-two', status: 'unknown' }))
  for (const slot of [background, character]) {
    const tool = generate(slot.id)
    await decide(slot.id, 'allow')
    await tool
  }
  const tools = (await runs.read(runId))!.tools
  const jobs = recoverPageAssetJobs(tools, 'page')
  expect(jobs.get('one')).toMatchObject({ status: 'ready', resources: [{ htmlSource: red, resource: 'original-resource' }] })
  expect(jobs.get('image-two')).toBe(jobs.get('character'))
  const run = review(() => read({ job: 'image-two', status: 'running' }), { assetOptions: { existingJobs: jobs } })
  await assertPartial(run)
  expect(run.written).toContain(red)
  expect(run.calls).toEqual([{ name: 'image.status', input: { job: 'image-two' } }])
  const updated = recoverPageAssetJobs([{ ...tools[1], callId: 'poll', call: run.calls[0],
    result: read({ job: 'image-two', status: 'ready', htmlSource: blue }) }], 'next', tools)
  const done = review(() => failed, { assetOptions: { existingJobs: updated }, canGenerate: false })
  await done.outcome
  expect(done.calls).toEqual([])
  expect(done.written).toContain(blue)
})

it('rejects the old file write when steering is accepted during the real preflight', async () => {
  const { host, engine, invoke, runId } = await hostRun()
  const execute = vi.spyOn(host.agentFiles, 'execute')
  const preflight = host.agentFiles.preflightMutation.bind(host.agentFiles)
  vi.spyOn(host.agentFiles, 'preflightMutation').mockImplementationOnce(async (...args) => {
    const scope = await preflight(...args)
    await engine.steer(runId, 'change', '不要创建旧页面')
    return scope
  })
  const write = await invoke('page:write', { name: 'file.write', input: { mode: 'create', path: 'old.html', content: '<p>old</p>' } })
  expect(write).toMatchObject({ notInvokedReason: 'steering', result: { data: { status: 'not-started' } } })
  expect(execute).not.toHaveBeenCalled()
})

it('checks the same dispatch generation at the file commit callback', async () => {
  const { host, engine, invoke, runId } = await hostRun()
  const commit = vi.fn()
  vi.spyOn(host.agentFiles, 'execute').mockImplementationOnce(async context => {
    await engine.steer(runId, 'change', '取消提交')
    context.assertActive?.()
    commit()
    return { data: { saved: true } }
  })
  const write = await invoke('page:write', { name: 'file.write', input: { mode: 'create', path: 'old.html', content: '<p>old</p>' } })
  expect(host.agentFiles.execute).toHaveBeenCalledOnce()
  expect(write.notInvokedReason).toBe('steering')
  expect(commit).not.toHaveBeenCalled()
})

it('waits for steering persistence when an approval completes concurrently', async () => {
  const { engine, runId, generate, approvals, decide, runs, send } = await hostRun()
  const request = generate('background')
  await vi.waitFor(() => expect(approvals).toHaveLength(1))
  const saving = deferred<void>(), release = deferred<void>()
  const save = runs.save.bind(runs)
  vi.spyOn(runs, 'save').mockImplementationOnce(async (...args) => {
    await save(...args)
    saving.resolve()
    await release.promise
  })
  const adjusted = engine.steer(runId, 'change', '取消旧图')
  await saving.promise
  try {
    await decide('background', 'allow')
    await vi.waitFor(() => expect(engine['active'].get(runId)!.pageWaits).toHaveLength(1))
    expect(send).not.toHaveBeenCalled()
  } finally { release.resolve() }
  await adjusted
  expect(await request).toMatchObject({ notInvokedReason: 'steering', result: { data: { status: 'not-started' } } })
  expect(send).not.toHaveBeenCalled()
})

it('rechecks HTTP 429 after the second approval has already opened', async () => {
  const { send, generate, decide, approvals } = await hostRun()
  const result = deferred<ToolResult>()
  send.mockReturnValueOnce(result.promise)
  const first = generate('background')
  await vi.waitFor(() => expect(approvals).toHaveLength(1))
  const second = generate('character')
  expect(send).not.toHaveBeenCalled()
  await decide('background', 'allow')
  await vi.waitFor(() => expect(approvals).toHaveLength(2))
  result.resolve(read({ status: 'failed', failure: { code: 'image-http-429', outcome: 'rejected', retryAfterMs: 60000 } }))
  await first
  await decide('character', 'allow')
  expect((await second).result).toMatchObject({ code: 'image-rate-limited-for-run' })
  expect(send).toHaveBeenCalledTimes(1)
})

it('drops the old bg binding after steering between generation and save, then cold-creates blue', async () => {
  const html = '<img src="cw-result:bg">'
  const bg = { ...background, id: 'bg' }
  const first = await createPages([{ content: html, assets: [bg] }], undefined, { steerBeforeWrite: true })
  expect(first.prompts).toEqual(['red'])
  expect(first.record.tools.find(t => t.call.name === 'image.generate')?.result).toMatchObject({ data: { status: 'ready' } })
  expect(first.record.tools[0].result).toMatchObject({ data: { savedPage: null, assets: [{ id: 'bg', status: 'stale-dropped' }] } })
  const jobs = recoverPageAssetJobs([], 'next', unfinishedPageAssetTools(first.record.tools))
  expect(jobs.has('bg')).toBe(false)
  const operationId = (first.record.tools[0].result as { data: { assets: { operationId: string }[] } }).data.assets[0].operationId
  expect(jobs.get(operationId)).toMatchObject({ status: 'ready' })
  const next = await createPages([{ content: html, assets: [{ ...bg, prompt: 'blue' }] }], undefined, { previous: first.previous })
  expect(next.prompts).toEqual(['blue'])
  expect(next.approvals).toEqual(['bg'])
  expect(await next.disk('index.html')).toBe('<img src="' + blue + '">')
})

it('keeps a renamed ready job through two cold resumes and queries only the unknown sibling', async () => {
  const page = (path: string, id: string, jobId?: string) => ({ path,
    content: '<img src="cw-result:' + id + '"><img src="cw-result:character">',
    assets: [{ ...background, id, jobId }, { ...character, prompt: 'lost-response' }] })
  const a = await createPages([page('a.html', 'bg')])
  expect(a.prompts).toEqual(['red', 'lost-response'])
  const [bg, other] = (a.record.tools[0].result as { data: { assets: { jobId: string; status: string }[] } }).data.assets
  expect([bg.status, other.status]).toEqual(['ready', 'unknown'])
  const original = recoverPageAssetJobs([], 'changed', unfinishedPageAssetTools(a.record.tools))
  const changed = review(() => ready(blue, 'image-blue'), { content: '<img src="cw-result:bg">',
    assets: [{ ...background, id: 'bg', prompt: 'blue' }], assetOptions: { existingJobs: original } })
  await changed.outcome
  expect(changed.calls).toEqual([{ name: 'image.generate', input: { prompt: 'blue' } }])
  expect(changed.written).toBe('<img src="' + blue + '">')
  const b = await createPages([page('b.html', 'sky', bg.jobId)], undefined, { previous: a.previous })
  expect(b.record.tools[0].result).toMatchObject({ data: { savedPage: join(b.previous.workspaceRoot, 'b.html'), assets: [
    { id: 'sky', jobId: bg.jobId, status: 'ready' }, { jobId: other.jobId, status: 'unknown' },
  ] } })
  const renamed = recoverPageAssetJobs([], 'next', unfinishedPageAssetTools([...a.record.tools, ...b.record.tools]))
  expect(renamed.has('bg')).toBe(false)
  expect(renamed.get('sky')).toBe(renamed.get(bg.jobId))
  const c = await createPages([page('c.html', 'sky')], undefined, { previous: b.previous })
  for (const run of [b, c]) {
    expect(run.prompts).toEqual([])
    expect(run.approvals).toEqual([])
    expect(run.record.tools.filter(t => t.call.name.startsWith('image.')).map(t => t.call))
      .toEqual([{ name: 'image.status', input: { job: other.jobId } }])
  }
  expect(c.record.tools[0].result).toMatchObject({ data: { assets: [
    { id: 'sky', jobId: bg.jobId, status: 'ready' }, { jobId: other.jobId, status: 'unknown' },
  ] } })
  expect(await c.disk('c.html')).toBe('<img src="' + red + '"><img src="cw-result:character">')
})

it.each(['query', 'wait', 'array'])('honors the first terminal 429 from file.read jobs (%s) without extending it', async mode => {
  let now = Date.now()
  const provider = vi.fn<ImageProviderPort['generate']>(async request => ({
    status: 'failed', provenance: imageProvenance(request), failure: {
      kind: 'quota', outcome: 'rejected', code: 'image-http-429', httpStatus: 429, message: 'quota', retryAfterMs: 60_000,
    },
  }))
  const images = memoryImages(provider)
  vi.spyOn(images, 'run').mockImplementation(images.start.bind(images))
  const { host, engine, runId, generate, invoke, approvals } = await hostRun(images, () => now)
  engine.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval')
      void engine.decide({ runId, callId: event.itemId, decision: 'allow' })
  })
  const job = 'image-' + host.tools.operationIdentity(runId, 'page:art:bg')
  expect((await generate('bg')).result).toMatchObject({ data: { job, status: 'preparing' } })
  if (mode !== 'wait') await images.wait(runId, job, 1000)
  if (mode === 'array') {
    const coordinator = host.tools['hostTools']
    const status = coordinator.jobStatus.bind(coordinator)
    vi.spyOn(coordinator, 'jobStatus').mockImplementation(async (...args) => {
      const result = await status(...args)
      return result.kind === 'read' ? read({ jobs: [{ kind: 'image', jobId: 'image-other', status: 'ready' }, result.data] }) : result
    })
  }
  const poll = (id: string) => invoke(id, { name: 'file.read', input: {
    source: 'jobs', job, ...(mode === 'wait' ? { waitMs: 1000 } : {}),
  } })
  const terminal = { jobId: job, kind: 'image', status: 'failed', terminal: true,
    snapshot: { failure: { code: 'image-http-429', outcome: 'rejected', retryAfterMs: 60_000 } } }
  const rejection = { kind: 'read', data: mode === 'array' ? { jobs: [{ jobId: 'image-other' }, terminal] } : terminal }
  expect((await poll('first')).result).toMatchObject(rejection)
  now += 59_999
  expect((await generate('blocked')).result).toMatchObject({ code: 'image-rate-limited-for-run' })
  expect(approvals).toEqual(['page:art:bg'])
  expect(provider).toHaveBeenCalledOnce()
  expect((await poll('again')).result).toMatchObject(rejection)
  now += 1
  expect((await generate('after')).result).toMatchObject({ data: { status: 'preparing' } })
  await images.wait(runId, 'image-' + host.tools.operationIdentity(runId, 'page:art:after'), 1000)
  expect(provider.mock.calls.map(([request]) => request.prompt)).toEqual(['bg', 'after'])
})

it.each([
  ['Object.assign(el,{textContent:"cw-result:bg"})', false],
  ['Object.assign(img,{src:"cw-result:bg",alt:"cw-result:bg"})', true],
  ['console.log(Object.assign(img,{src:"cw-result:bg"}))', true],
  ['const labels = {"cw-result:bg":0,["alt"]:"cw-result:bg"}', false],
] as const)('uses each object property as the script sink in %s', async (expression, image) => {
  const html = '<script>' + expression + '</script>'
  const run = review(() => ready(red, 'image-red'), { content: html, assets: [{ ...background, id: 'bg' }] })
  const page = await run.outcome
  expect(run.calls).toEqual(image ? [{ name: 'image.generate', input: { prompt: 'red' } }] : [])
  expect(run.written).toBe(html.replace('src:"cw-result:bg"', 'src:"' + red + '"'))
  expect(page.inspection?.missing).toEqual([])
})

it.each(['illustration', 'artwork'])('cold-resumes a synthetic red artwork with blue %s', async mode => {
  const html = '<img src="cw-result:artwork">'
  const a = await createPages([{ path: 'a.html', content: html + '<img src="cw-result:character">',
    illustration: 'red', assets: [{ ...character, prompt: 'lost-response' }] }])
  expect(await a.disk('a.html')).toBe('<img src="' + red + '"><img src="cw-result:character">')
  const request = mode === 'illustration' ? { illustration: 'blue' }
    : { assets: [{ ...background, id: 'artwork', prompt: 'blue' }] }
  const b = await createPages([{ path: 'b.html', content: html, ...request }], undefined, { previous: a.previous })
  expect(b.prompts).toEqual(['blue'])
  expect(await b.disk('b.html')).toBe('<img src="' + blue + '">')
})

it.each(['changed', 'unchanged', 'unknown', 'jobId', 'operationId'] as const)(
  'cold-resumes a dependent edit by resolved background handle (%s)', async mode => {
    const html = '<img src="cw-result:bg"><img src="cw-result:hero">'
    const bg = { ...background, id: 'bg' }
    const hero = { ...character, id: 'hero', prompt: mode === 'unknown' ? 'lost-response' : 'hero', referenceSlots: ['bg'] }
    const a = await createPages([{ path: 'a.html', content: html + '<img src="cw-result:other">',
      assets: [bg, hero, { ...character, id: 'other', prompt: 'lost-response' }] }])
    const inherited = unfinishedPageAssetTools(a.record.tools)
    const original = recoverPageAssetJobs([], 'next', inherited)
    const prior = original.get('hero')!
    expect(prior).toMatchObject({ jobId: expect.any(String), status: mode === 'unknown' ? 'unknown' : 'ready' })
    expect(a.record.tools.find(t => t.call.name === 'image.edit')?.call.input)
      .toEqual({ prompt: hero.prompt, references: [original.get('bg')!.resources![0].resource] })
    const binding = mode === 'jobId' || mode === 'operationId' ? { [mode]: prior[mode] } : {}
    const b = await createPages([{ path: 'b.html', content: html, assets: [
      mode === 'unchanged' ? bg : { ...bg, prompt: 'blue' }, { ...hero, ...binding },
    ] }], undefined, { previous: a.previous })
    const current = recoverPageAssetJobs(b.record.tools, b.record.tools[0].callId, inherited)
    const calls = b.record.tools.filter(t => t.call.name.startsWith('image.')).map(t => t.call)
    const generate = { name: 'image.generate', input: { prompt: 'blue' } }
    if (mode === 'changed') {
      const handle = current.get('bg')!.resources![0].resource
      expect(handle).not.toBe(original.get('bg')!.resources![0].resource)
      expect(calls).toEqual([generate, { name: 'image.edit', input: { prompt: hero.prompt, references: [handle] } }])
      expect(current.get('hero')!.jobId).not.toBe(prior.jobId)
      expect(b.record.tools[0].result).toMatchObject({ data: { missing: [], assets: [{ status: 'ready' }, { status: 'ready' }] } })
    } else {
      expect(calls).toEqual(mode === 'unchanged' ? [] : mode === 'unknown'
        ? [generate, { name: 'image.status', input: { job: prior.jobId } }] : [generate])
      expect(current.get('hero')!.jobId).toBe(prior.jobId)
    }
  })

it.each([
  ['const labels = {["cw-result:bg"]: 0}', false],
  ['const labels = {[`cw-result:bg`]: 0}', false],
  ['const o = {[(img.src="cw-result:bg")]: 0}', true],
] as const)('distinguishes a computed key from an image assignment in %s', async (expression, image) => {
  const html = '<script>' + expression + '</script>'
  const run = review(() => ready(red, 'image-red'), { content: html, assets: [{ ...background, id: 'bg' }] })
  const page = await run.outcome
  expect(run.calls).toEqual(image ? [{ name: 'image.generate', input: { prompt: 'red' } }] : [])
  expect(run.written).toBe(image ? html.replace('cw-result:bg', red) : html)
  expect(page.inspection?.missing).toEqual([])
})

it('re-edits a status-only character against the new background after removing its explicit jobId', async () => {
  const bg = { ...background, id: 'bg' }
  const hero = { ...character, prompt: 'hero', referenceSlots: ['bg'] }
  const html = '<img src="cw-result:bg"><img src="cw-result:character">'
  const seed = await createPages([{ path: 'old.html', content: '<img src="cw-result:pending">',
    assets: [{ id: 'pending', role: 'character', source: 'unavailable.png' }] }])
  // The old job exists in the workspace, outside the page's tool history.
  const jobId = 'image-legacy'
  const images = new ImageGenerationService({ directory: join(seed.previous.root, 'jobs'), provider: {
    generate: async request => ({ status: 'completed', images: [png(red)], provenance: imageProvenance(request) }),
  } })
  await images.run({ jobId, runId: seed.previous.runId, operation: 'generate', prompt: hero.prompt,
    documentId: 'workspace:' + documentDigest({ root: seed.previous.workspaceRoot }),
    selection: { imageModel: 'offline', connection: { ...selection.connection, imageProtocol: 'openai-images' } } })
  const a = await createPages([{ path: 'a.html', content: html + '<img src="cw-result:other">', assets: [
    bg, { ...hero, jobId }, { ...character, id: 'other', prompt: 'lost-response' },
  ] }], undefined, { previous: seed.previous })
  expect(a.record.tools.find(t => t.call.name === 'image.status')).toMatchObject({
    call: { input: { job: jobId } }, result: { data: { status: 'ready' } },
  })
  const inherited = unfinishedPageAssetTools(a.record.tools)
  const prior = recoverPageAssetJobs([], 'next', inherited)
  expect(prior.get('character')).toMatchObject({ jobId, status: 'ready' })
  expect(prior.get('character')?.references).toBeUndefined()
  expect(a.record.tools[0].result).toMatchObject({ data: { missing: ['cw-result:other'], assets: [
    { id: 'bg', status: 'ready' }, { id: 'character', jobId, status: 'ready' }, { id: 'other', status: 'unknown' },
  ] } })
  const b = await createPages([{ path: 'b.html', content: html, assets: [{ ...bg, prompt: 'blue' }, hero] }],
    undefined, { previous: a.previous })
  const current = recoverPageAssetJobs(b.record.tools, b.record.tools[0].callId, inherited)
  const handle = current.get('bg')!.resources![0].resource
  expect(handle).not.toBe(prior.get('bg')!.resources![0].resource)
  expect(b.record.tools.filter(t => t.call.name.startsWith('image.')).map(t => t.call)).toEqual([
    { name: 'image.generate', input: { prompt: 'blue' } },
    { name: 'image.edit', input: { prompt: hero.prompt, references: [handle] } },
  ])
  expect(current.get('character')!.jobId).not.toBe(jobId)
  expect(b.record.tools[0].result).toMatchObject({ data: { missing: [], assets: [{ status: 'ready' }, { status: 'ready' }] } })
})

it('reuses the original character edit when bg is renamed to sky with the same job and handle', async () => {
  const html = '<img src="cw-result:bg"><img src="cw-result:character">'
  const hero = { ...character, prompt: 'hero', referenceSlots: ['bg'] }
  const a = await createPages([{ path: 'a.html', content: html + '<img src="cw-result:other">',
    assets: [{ ...background, id: 'bg' }, hero, { ...character, id: 'other', prompt: 'lost-response' }] }])
  const inherited = unfinishedPageAssetTools(a.record.tools)
  const prior = recoverPageAssetJobs([], 'next', inherited)
  const bg = prior.get('bg')!, handle = bg.resources![0].resource
  expect(a.record.tools.find(t => t.call.name === 'image.edit')?.call.input)
    .toEqual({ prompt: hero.prompt, references: [handle] })
  const b = await createPages([{ path: 'b.html', content: html.replace('cw-result:bg', 'cw-result:sky'), assets: [
    { ...background, id: 'sky', jobId: bg.jobId }, { ...hero, referenceSlots: ['sky'] },
  ] }], undefined, { previous: a.previous })
  const current = recoverPageAssetJobs(b.record.tools, b.record.tools[0].callId, inherited)
  expect(current.get('sky')!.resources![0].resource).toBe(handle)
  expect(b.record.tools.filter(t => t.call.name === 'image.edit')).toHaveLength(0)
  expect(b.prompts).toEqual([])
  expect(b.record.tools[0].result).toMatchObject({ data: { missing: [], assets: [
    { id: 'sky', jobId: bg.jobId, status: 'ready' },
    { id: 'character', jobId: prior.get('character')!.jobId, status: 'ready' },
  ] } })
})

it('leaves computed member keys intact while recognizing an image assignment inside the key', async () => {
  const labels = 'const labels = {["cw-result:bg"]: 0}; '
  const assets = [{ ...background, id: 'bg' }]
  const html = '<script>' + labels + 'const n = labels["cw-result:bg"]</script>'
  const text = review(() => ready(red, 'image-red'), { content: html, assets })
  expect((await text.outcome).inspection?.missing).toEqual([])
  expect(text.calls).toEqual([])
  expect(text.written).toBe(html)
  const nested = '<script>' + labels + 'const n = labels[img.src = "cw-result:bg"]</script>'
  const image = review(() => ready(red, 'image-red'), { content: nested, assets })
  expect((await image.outcome).inspection?.missing).toEqual([])
  expect(image.calls).toEqual([{ name: 'image.generate', input: { prompt: 'red' } }])
  expect(image.written).toBe(nested.replace('img.src = "cw-result:bg"', 'img.src = "' + red + '"'))
})

it('cold-resumes a valid page after html.create rejected a null asset', async () => {
  const html = '<img src="cw-result:bg">'
  const bg = { ...background, id: 'bg' }
  const a = await createPages([{ path: 'a.html', content: html, assets: [null] }])
  expect(a.record.tools[0].result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  const b = await createPages([{ path: 'b.html', content: html, assets: [bg] }],
    undefined, { previous: a.previous })
  expect(b.record.tools[0].result).toMatchObject({ kind: 'read', data: {
    savedPage: join(b.previous.workspaceRoot, 'b.html'), missing: [], assets: [{ id: 'bg', status: 'ready' }],
  } })
  expect(await b.disk('b.html')).toBe('<img src="' + red + '">')

  const [parent, ...children] = b.record.tools
  const legacy = { ...parent, call: { ...parent.call, input: { content: html, assets: [null, bg] } },
    result: read({ savedPage: 'legacy.html', missing: ['cw-result:other'] }) }
  const history = unfinishedPageAssetTools([legacy, ...children, ...a.record.tools])
  expect(history.filter(t => t.call.name === 'html.create')).toEqual([legacy])
  const recovered = recoverPageAssetJobs([], 'next', history)
  expect(recovered.requests.get('bg')).toMatchObject(bg)
  expect(recovered.get('bg')).toMatchObject({ jobId: expect.any(String), status: 'ready' })
})

it('re-edits after a failed dependent edit when bg is renamed and regenerated, keeping unchanged failure bound', async () => {
  const html = '<img src="cw-result:bg"><img src="cw-result:character">'
  const hero = { ...character, prompt: 'hero', referenceSlots: ['bg'] }
  const a = await createPages([{ path: 'a.html', content: html,
    assets: [{ ...background, id: 'bg' }, { ...hero, prompt: 'reject-edit' }] }])
  const inherited = unfinishedPageAssetTools(a.record.tools)
  const prior = recoverPageAssetJobs([], 'next', inherited)
  expect(prior.get('character')?.status).toBe('failed')
  const sameBg = await createPages([{ path: 'same.html', content: html, assets: [
    { ...background, id: 'bg' }, { ...hero, prompt: 'reject-edit' },
  ] }], undefined, { previous: a.previous })
  expect(sameBg.record.tools.filter(t => t.call.name === 'image.edit')).toHaveLength(0)
  expect(sameBg.record.tools[0].result).toMatchObject({ data: { missing: ['cw-result:character'], assets: [
    { id: 'bg', status: 'ready' }, { id: 'character', jobId: prior.get('character')!.jobId, status: 'failed' },
  ] } })
  const changedBg = await createPages([{ path: 'changed.html', content: html.replace('cw-result:bg', 'cw-result:sky'), assets: [
    { ...background, id: 'sky', prompt: 'blue' }, { ...hero, prompt: 'reject-edit', referenceSlots: ['sky'] },
  ] }], undefined, { previous: a.previous })
  const current = recoverPageAssetJobs(changedBg.record.tools, changedBg.record.tools[0].callId, inherited)
  const skyHandle = current.get('sky')!.resources![0].resource
  expect(skyHandle).not.toBe(prior.get('bg')!.resources![0].resource)
  expect(changedBg.record.tools.filter(t => t.call.name.startsWith('image.')).map(t => t.call)).toEqual([
    { name: 'image.generate', input: { prompt: 'blue' } },
    { name: 'image.edit', input: { prompt: 'reject-edit', references: [skyHandle] } },
  ])
  expect(current.get('character')!.jobId).not.toBe(prior.get('character')!.jobId)
})

it('preserves retry entry when an invalid html.create follows a completed page', async () => {
  const html = '<img src="cw-result:bg">'
  const bg = { ...background, id: 'bg' }
  const pages = await createPages([
    { path: 'a.html', content: html, assets: [bg] },
    { path: 'b.html', content: html, assets: [null] },
  ])
  const [completed, rejected] = pages.record.tools.filter(t => t.call.name === 'html.create')
  expect(completed.result).toMatchObject({ kind: 'read', data: { missing: [] } })
  expect(rejected.result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  const history = unfinishedPageAssetTools(pages.record.tools)
  expect(history).toEqual([rejected])
  const recovered = recoverPageAssetJobs([], 'next', history)
  expect(recovered.requests.size).toBe(0)
  expect(recovered.byIdentity.size).toBe(0)
  const next = await createPages([{ path: 'c.html', content: html, assets: [{ ...bg, prompt: 'blue' }] }],
    undefined, { previous: pages.previous })
  expect(next.prompts).toEqual(['blue'])
  expect(await next.disk('c.html')).toBe('<img src="' + blue + '">')
})
