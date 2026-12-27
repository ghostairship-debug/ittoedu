// @vitest-environment node
import { expect, it } from 'vitest'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelToolCall, ToolResult } from '../../src/shared/workbench/tools'
import { createAndReviewPage, pageDraftPreview } from '../../src/main/workbench/execution/htmlCreation'
import { htmlEditReceipt } from '../../src/main/workbench/execution/htmlEditEvidence'
import { pageVerdict } from '../../src/main/workbench/execution/pageDelivery'
import { inlinePageImages } from '../../src/main/workbench/images/imageResultSources'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { EffectivePageDraftStore, pageDeliveryTimingBreakdown, referencedArtworkStages, resolveEffectivePageDraft,
  unresolvedPageResources } from '../../src/main/workbench/execution/effectivePageDraft'

const identity = { documentId: 'cloud', epoch: 'open', revision: 1 }
const path = 'work/cloud.html'
const content = '<img src="cw-result:artwork"><b>剪裁</b><b>剪裁</b>'
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
const png = 'data:image/png;base64,' + bytes.toString('base64')
const read = (data: object): ToolResult => ({ kind: 'read', data })
const frame = (id = identity) => ({ identity: id, readyState: 'complete', errors: [] })
const create = { path: 'cloud.html', content }
const steps = [{ action: 'click', target: { label: '剪裁' }, expect: { text: '完成' } }]

it('A 云朵裁缝铺 uses the actual saved inline image and offsets for preview, check and editing', async () => {
  const calls: string[] = []
  const store = new EffectivePageDraftStore()
  let saved = ''
  const outcome = await createAndReviewPage(async (step, call) => {
    calls.push(step)
    const input = call.input as { path: string; content: string }
    if (step === 'art') return { call, result: read({ resources: [{ htmlSource: 'cw-result:cloud' }] }) }
    if (step === 'write') {
      saved = await inlinePageImages(input.content, async key => key === 'cloud' ? { bytes, mimeType: 'image/png' } : null)
      const result = read({ path, saved: true, identity })
      // Register the writer's actual bytes just as the engine does, before observation.
      resolveEffectivePageDraft({ store, callId: 'cloud:write', path, source: saved, receipt: result, inlined: true })
      return { callId: 'cloud:write', call, result }
    }
    expect(input.path).toBe(path)
    expect(saved).toBe(content.replace('cw-result:artwork', png))
    return { call, result: read({ ...frame(), ...(step === 'check' && { check: {
      status: 'passed', initial: read(frame()), steps: [{ index: 0, before: identity, result: read(frame()) }],
    } }) }) }
  }, undefined, { store, create: { ...create, illustration: '云朵裁缝铺', steps }, canGenerate: true,
    current: async () => ({ path, identity, source: saved, dirty: false }) })
  expect(calls).toEqual(['art', 'write', 'desktop', 'mobile', 'check'])
  const inspection = outcome.inspection!
  expect(inspection.source).toBe(saved)
  expect(pageDraftPreview(inspection, 1000)).toEqual({ source: saved })
  expect(htmlEditReceipt(saved)).not.toEqual(htmlEditReceipt(content))
  expect(outcome.result).toMatchObject({ data: { editing: htmlEditReceipt(saved), missing: [],
    effectiveDraft: { callId: 'cloud:write', path, identity, inlined: true }, timing: {
      firstSaveAt: expect.any(Number), firstPreviewAt: expect.any(Number), firstPassedAt: expect.any(Number) } } })
  expect(JSON.stringify(outcome.result)).not.toContain(png)
  expect(pageVerdict(inspection).status).toBe('passed')
})

it('B keeps both writes in the same run addressable by their own callId', async () => {
  const store = new EffectivePageDraftStore()
  for (const key of ['a', 'b']) {
    const path = 'page-' + key + '.html'
    const source = await inlinePageImages('<img src="cw-result:' + key + '">' + key,
      async () => ({ bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>' + key + '</title></svg>'), mimeType: 'image/svg+xml' }))
    const receipt = read({ saved: true, path, identity: { ...identity, documentId: key } })
    const draft = resolveEffectivePageDraft({ store, callId: key, path, source, receipt, inlined: true })
    expect(draft.receipt).toBe(receipt)
  }
  const a = resolveEffectivePageDraft({ store, callId: 'a', path: 'page-a.html', source: content })
  expect(a).toMatchObject({ path: 'page-a.html', identity: { documentId: 'a' }, inlined: true })
  expect(a.source).toMatch(/^<img src="data:image\/svg\+xml;base64,.*">a$/)
  expect(store.get('b')?.source).not.toBe(a.source)
  expect(store.get('b')?.path).toBe('page-b.html')
  expect(store.get('other')).toBeUndefined()
})

it.each(['cw-result:artwork', 'broken.png'])('C reports a missing image %s even when both views loaded', async missing => {
  const outcome = await createAndReviewPage(async (step, call) => ({ call, callId: step,
    result: read(step === 'write' ? { path, saved: true, identity, missing: missing === 'broken.png' ? [missing] : [] } : frame()) }),
  undefined, { create: { ...create, content: content.replace('cw-result:artwork', missing) }, canGenerate: false })
  expect(outcome.inspection!.missing).toContain(missing)
  expect(pageVerdict(outcome.inspection!)).toMatchObject({ status: 'failed', detail: expect.stringContaining(missing) })
  expect(outcome.effectiveDraft?.missing).toContain(missing)
  expect(outcome.timing.firstPassedAt).toBeUndefined()
})

it('C distinguishes a result handle in a caption from an unresolved image URL', () => {
  const page = { path, identity }
  const observations = [read(frame())]
  expect(pageVerdict({ page, observations, source: '<p>示例 cw-result:artwork</p>' }).status).toBe('passed')
  expect(pageVerdict({ page, observations, source: '<style>body{background:url(cw-result:artwork)}</style>' }).status).toBe('failed')
})

it('C records unavailable artwork even when the graph stops before saving', async () => {
  const outcome = await createAndReviewPage(async (step, call) => {
    expect(step).toBe('art')
    return { call, result: read({ status: 'unavailable' }) }
  }, undefined, { create: { ...create, illustration: '云朵' }, canGenerate: true })
  expect(outcome.result).toMatchObject({ data: { savedPage: null, missing: ['cw-result:artwork'] } })
  expect(outcome.timing.firstSaveAt).toBeUndefined()
  expect(outcome.timing.firstPassedAt).toBeUndefined()
})

const original = { path, identity, source: '<b>剪裁</b>', dirty: false }
it.each([
  { identity: { ...identity, revision: 2 } }, { identity: { ...identity, epoch: 'another' } },
  { identity: { ...identity, documentId: 'other' } }, { dirty: true }, { source: '<b>我的手改</b>' },
])('D preserves a manual change between save and observation %j', async change => {
  let current = original
  const writes: string[] = []
  const outcome = await createAndReviewPage(async (step, call) => {
    if (step === 'write') {
      writes.push((call.input as { content: string }).content)
      current = { ...original, ...change }
      return { callId: 'w', call, result: read({ path, identity, saved: true }) }
    }
    return { call, result: read(frame(current.identity)) }
  }, undefined, { create: { path, content: original.source }, canGenerate: false, current: async () => current })
  expect(writes).toEqual([original.source])
  expect(current).toEqual({ ...original, ...change })
  expect(pageVerdict(outcome.inspection!)).toMatchObject({ status: 'partial', detail: expect.stringMatching(/保留.*未验/) })
  expect(outcome.effectiveDraft?.status).toBe('stale')
  expect(outcome.timing.firstPassedAt).toBeUndefined()
})

it('D stops before dispatching actions on another revision and omits stale editing evidence', async () => {
  const actions: string[] = []
  const outcome = await createAndReviewPage(async (step, call) => {
    actions.push(step)
    return { call, callId: step, result: read(step === 'write' ? { path, identity, saved: true } :
      frame({ ...identity, revision: 2 })) }
  }, undefined, { create: { path, content: original.source, steps }, canGenerate: false })
  expect(actions).not.toContain('check')
  expect(outcome.effectiveDraft?.status).toBe('stale')
  expect(pageDraftPreview(outcome.inspection!, 1000)).toBeUndefined()
  expect(outcome.timing.firstPassedAt).toBeUndefined()
})

it('D rejects a drift inside a passed check even if the last frame matches again', () => {
  const checked = read({ ...frame(), check: { status: 'passed', steps: [
    { index: 0, before: { ...identity, revision: 2 }, result: read(frame()) }] } })
  expect(pageVerdict({ page: { path, identity, steps }, source: original.source,
    observations: [read(frame())], checked }).status).toBe('partial')
})

it('E separates real intervals, excluding approval time inside artwork and ignoring absent marks', async () => {
  const events = { createdAt: 100, model: { startedAt: 110, endedAt: 160 },
    authorizations: [{ startedAt: 170, endedAt: 200 }],
    stages: [
      { stage: 'artwork', startedAt: 165, endedAt: 260 },
      { stage: 'write', startedAt: 265, endedAt: 290, saved: true },
      { stage: 'desktop', startedAt: 300, endedAt: 350, usable: false },
      { stage: 'mobile', startedAt: 360, endedAt: 400, usable: true },
      { stage: 'check', startedAt: 410, endedAt: 435 },
    ] } as const
  expect(pageDeliveryTimingBreakdown({ ...events, verdict: { status: 'passed', at: 440 } })).toEqual({
    modelEndedAt: 160, modelDurationMs: 50, authorizationWaitMs: 30, assetDurationMs: 65,
    firstSaveAt: 290, firstSaveLatencyMs: 190, firstPreviewAt: 400, firstPreviewLatencyMs: 300,
    mechanicalCheckDurationMs: 115, firstPassedAt: 440 })
  expect(pageDeliveryTimingBreakdown({ ...events, verdict: { status: 'failed', at: 440 } }).firstPassedAt).toBeUndefined()
  expect(pageDeliveryTimingBreakdown({ ...events, missing: ['broken.png'], verdict: { status: 'passed', at: 440 } }).firstPassedAt).toBeUndefined()
  expect(Object.values(pageDeliveryTimingBreakdown({})).every(v => v === undefined)).toBe(true)
  const second = pageDeliveryTimingBreakdown({
    authorizations: [{ callId: 'a', startedAt: 10, endedAt: 40 }, { callId: 'b', startedAt: 70, endedAt: 85 }],
    stages: [{ callId: 'b', stage: 'artwork', startedAt: 50, endedAt: 100 }],
  })
  expect(second).toMatchObject({ authorizationWaitMs: 15, assetDurationMs: 35 })
})

it.each([false, true])('F binds a version only with a matching original (available=%s)', async available => {
  const host = async (step: string, call: ModelToolCall) => ({ callId: step, call,
    result: read(step === 'write' ? { saved: true, path } : frame()) })
  const outcome = await createAndReviewPage(host, undefined, { create: { path, content: original.source },
    canGenerate: false, current: async () => available ? original : undefined })
  expect(pageVerdict(outcome.inspection!).status).toBe(available ? 'passed' : 'partial')
  expect(outcome.effectiveDraft?.status).toBe(available ? 'verified' : 'unresolved')
  if (!available) expect(outcome.timing.firstPassedAt).toBeUndefined()
})

it('R2 B04 withholds a passing write receipt when a hand edit arrives before delivery', async () => {
  const write = { callId: 'w', requestId: 'r', state: 'returned', startedAt: 5, receiptTime: 10,
    call: { name: 'file.write', input: { mode: 'create', path, content: original.source } },
    result: read({ saved: true, path, identity }) }
  const preview = { callId: 'preview', requestId: 'r', state: 'returned', startedAt: 15, receiptTime: 20,
    call: { name: 'view.observe', input: { path } }, result: read(frame()) }
  const record = { status: 'running', input: { documents: [] }, tools: [write, preview], requests: [], messages: [] }
  const active = { record, pageDrafts: new EffectivePageDraftStore(), pageWaits: [], tools: [{ name: 'view.observe' }] }
  let dirty = false
  const engine = Object.assign(Object.create(ExecutionEngine.prototype), {
    options: {},
    now: () => 25, executeHost: async () => preview, currentPage: async () => ({ ...original, dirty }),
    settlementRecord: async () => record, event: async () => {},
  })
  const inspection = await engine.inspectWrittenPage(active, [write], 0)
  expect(pageVerdict(inspection).status).toBe('passed')
  const data = (write.result as { data: { effectiveDraft?: { status: string }; timing?: { firstPassedAt?: number } } }).data
  expect.soft(data.timing?.firstPassedAt).toBeUndefined()
  expect.soft(data.effectiveDraft?.status).not.toBe('verified')
  dirty = true
  expect(await engine.finishPage(active, [write], inspection, false)).toBe(true)
  expect(record.status).toBe('partial')
  expect(data.timing).toMatchObject({ firstPreviewAt: 20 })
  expect.soft(data.timing?.firstPassedAt).toBeUndefined()
  expect(data.effectiveDraft?.status).toBe('stale')
})

it('R2 N01 never infers an image rewrite from a matching change in prose', () => {
  const input = { callId: 'prose', path, source: '<p>cw-result:a</p>', submitted: true,
    receipt: read({ saved: true, path, identity }),
    current: { ...original, source: '<p>data:image/png;base64,AAAA</p>' } }
  const draft = resolveEffectivePageDraft(input)
  expect(draft.status).toBe('unverified')
  expect(draft.inlined).toBe(false)
  expect(draft.source).toBe(input.source)
})

it('R2 N01 uses registered image bytes when the submission already contained another data URL', () => {
  const store = new EffectivePageDraftStore()
  const submitted = '<img src="' + png + '"><img src="cw-result:artwork">'
  const source = submitted.replace('cw-result:artwork', png)
  resolveEffectivePageDraft({ store, callId: 'mixed', path, source, receipt: read({ saved: true, path, identity }), inlined: true })
  expect(resolveEffectivePageDraft({ store, callId: 'mixed', path, source: submitted, submitted: true,
    current: { ...original, source } })).toMatchObject({ source, status: 'verified', inlined: true, missing: [] })
})

it('R2 N03 charges overlapping approvals only once within a stage', () => {
  expect(pageDeliveryTimingBreakdown({
    stages: [{ stage: 'artwork', startedAt: 0, endedAt: 10 }],
    authorizations: [{ startedAt: 2, endedAt: 10 }, { startedAt: 0, endedAt: 8 }],
  })).toMatchObject({ authorizationWaitMs: 10, assetDurationMs: 0 })
})

function pageReceipt(callId: string, name: string, data: object, target = path): ExecutionToolRecord {
  return { callId, requestId: callId, providerCallId: callId, state: 'returned',
    call: { name, input: { path: target } }, result: read(data) }
}

it('R3 B01 distinguishes an unanalysed save from an explicit clean list for the same path', async () => {
  const tools = [
    pageReceipt('create', 'file.write', { path, saved: true, missing: ['retained.png'] }),
    pageReceipt('replace', 'file.write', { path: 'work/./cloud.html', saved: true }),
  ]
  expect((await unresolvedPageResources({ input: {}, tools })).join(' ')).toContain('retained.png')
  tools.push(pageReceipt('patch', 'file.patch', { path: 'work/./cloud.html', saved: true, missing: [] }))
  expect(await unresolvedPageResources({ input: {}, tools })).toEqual([])
})

it('R3 B02 binds observed failures to their own save and accepts a clean retest of that version', async () => {
  const tools = [
    pageReceipt('create', 'file.write', { path, saved: true, identity, missing: [] }),
    pageReceipt('broken', 'view.observe', { ...frame(), quickFacts: { issues: [{ kind: 'image-load-failed', target: 'cover' }] } }),
    pageReceipt('other', 'view.observe', frame(), 'work/other.html'),
    pageReceipt('stale', 'view.observe', frame({ ...identity, revision: 0 })),
  ]
  const remaining = () => unresolvedPageResources({ input: {}, tools })
  expect((await remaining()).join(' ')).toContain('cover')
  tools.push(pageReceipt('retest', 'view.check', { ...frame(), check: { status: 'passed', steps: [] } }))
  expect(await remaining()).toEqual([])
  tools.push(pageReceipt('broken-again', 'view.observe', { ...frame(), observationIssues: [{ kind: 'image-load-failed', target: 'tile' }] }))
  expect((await remaining()).join(' ')).toContain('tile')
  tools.push(pageReceipt('repair', 'file.patch', { path, saved: true, missing: [] }))
  expect(await remaining()).toEqual([])
})

it('R3 B04 excludes a host HTTP 429 cooldown refusal from artwork time', async () => {
  const outcome = await createAndReviewPage(async (id, call) => {
    expect(id).toBe('art')
    return { call, callId: id, startedAt: 100, receiptTime: 108,
      result: { kind: 'error' as const, code: 'image-rate-limited-for-run', message: 'HTTP 429 冷却中' } }
  }, undefined, { create: { ...create, illustration: '云朵' }, canGenerate: true })
  expect(outcome.result).toMatchObject({ data: { savedPage: null, illustration: 'HTTP 429 冷却中' } })
  expect(outcome.timing.assetDurationMs).toBeUndefined()
})

it('R4 N07 excludes an unresolved prior tool refusal from artwork time', async () => {
  const outcome = await createAndReviewPage(async (id, call) => {
    expect(id).toBe('art')
    return { call, callId: id, startedAt: 100, receiptTime: 108,
      result: { kind: 'error' as const, code: 'unresolved-prior-tool', message: '上一次工具调用结果未明' } }
  }, undefined, { create: { ...create, illustration: '云朵' }, canGenerate: true })
  expect(outcome.result).toMatchObject({ data: { savedPage: null, illustration: '上一次工具调用结果未明' } })
  expect(outcome.timing.assetDurationMs).toBeUndefined()
})

it('R2 B05 keeps an approval for a ready job without inventing its missing end time', () => {
  const tool = (callId: string, name: string, input: object, data: object, receiptTime: number): ExecutionToolRecord =>
    ({ callId, requestId: callId, providerCallId: callId, state: 'returned', call: { name, input }, result: read(data), receiptTime })
  const producer = tool('art', 'image.generate', {}, { job: 'j', status: 'running' }, 41)
  producer.startedAt = 0
  const ready = tool('read', 'file.read', { source: 'jobs', job: 'j' }, { jobId: 'j', kind: 'image', status: 'ready',
    snapshot: { jobId: 'j', resources: [{ htmlSource: 'cw-result:j%40cover' }] } }, 200)
  const write = tool('write', 'file.write', { content: '<img src="cw-result:j%40cover">' }, { path, saved: true }, 300)
  const timing = pageDeliveryTimingBreakdown({ stages: referencedArtworkStages([producer, ready, write], write),
    authorizations: [{ callId: 'art', startedAt: 10, endedAt: 40 }] })
  expect(timing.authorizationWaitMs).toBe(30)
  expect(timing.assetDurationMs).toBeUndefined()
})

it('R4 B01 retains an initial-frame image failure when a handle check fails to observe after acting', async () => {
  const { sourceDocumentVersion } = await import('../../src/shared/workbench/document')
  const version = sourceDocumentVersion(identity)
  const tools = [
    pageReceipt('create', 'file.write', { path, saved: true, missing: [] }),
    { callId: 'open', requestId: 'open', providerCallId: 'open', state: 'returned',
      call: { name: 'file.read', input: { path, detail: 'object' } },
      result: read({ path, documentId: identity.documentId, version, dirty: false }) },
    { callId: 'check', requestId: 'check', providerCallId: 'check', state: 'returned',
      call: { name: 'view.check', input: { target: 'handle-1', steps: [{ action: 'click', target: { label: '开始' } }] } },
      result: read({ actionReceipt: { application: 'applied', dispatch: 'dispatched', observation: 'failed' },
        check: { status: 'unverified', initial: read({ ...frame(), observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] }),
          steps: [] } }) },
  ] as ExecutionToolRecord[]
  expect((await unresolvedPageResources({ input: {}, tools })).join(' ')).toContain('cover')
})

it('R4 B02 retains an inherited mobile initial-frame failure after a clean desktop observation', async () => {
  const mobile = { width: 390, height: 844 }
  const desktop = { width: 1280, height: 800 }
  const tools = [
    pageReceipt('create', 'file.write', { path, saved: true, identity, missing: [] }),
    { callId: 'mobile', requestId: 'mobile', providerCallId: 'mobile', state: 'returned',
      call: { name: 'view.check', input: { path, steps: [{ action: 'click', target: { label: '开始' } }] } },
      result: read({ actionReceipt: { application: 'applied', dispatch: 'dispatched', observation: 'failed' },
        check: { status: 'unverified', initial: read({ ...frame(), viewport: mobile,
          observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] }), steps: [] } }) },
    { callId: 'desktop', requestId: 'desktop', providerCallId: 'desktop', state: 'returned',
      call: { name: 'view.observe', input: { path, viewport: desktop } },
      result: read({ ...frame(), viewport: desktop }) },
  ] as ExecutionToolRecord[]
  expect((await unresolvedPageResources({ input: {}, tools })).join(' ')).toContain('cover')
})
