// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { nativeBriefMarker, nativeInstructionPrefix } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { remainingPageIssues } from '../../src/main/workbench/execution/pageDelivery'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import * as reader from '../../src/main/workbench/delivery/GlxReaderCheck'
import { inspectPosterPage, type PageRenderReport } from '../../src/main/workbench/glx/posterAssembly'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

// As in CW08, run the production extractor without the tsx worker bootstrap.
vi.mock('../../src/main/workbench/htmlImport/htmlResourceAnalysis', async () => ({
  analyzeHtmlResources: (await import('../../src/core/htmlImport/extractHtmlResources')).extractHtmlResources,
  prepareHtmlResourceAnalysis: () => {},
}))

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused', billing: { kind: 'unknown' },
  auth: { kind: 'api-key', credentialRef: 'unused' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unknown' } } }
const hero = 'hero.png'
const frozenBrief = (goal: string, mimeType = 'image/png') => nativeInstructionPrefix + nativeBriefMarker
  + JSON.stringify({ goal, sources: [{ source: hero, path: hero, mimeType }] })
const page = (path: string, body: string, options?: { inlineImages?: boolean; finish?: false }) => ({ name: 'file.write',
  input: { mode: 'create', path, content: '<!doctype html><html><body>' + body + '</body></html>', ...options } })
const svg = (content: string) => '<svg width="500" height="300">' + content + '</svg>'

async function run(instruction: string, calls: ModelToolCall[], mode: 'ordinary' | 'child' | 'workflow' = 'ordinary',
  followups: (ModelToolCall[] | ((request: ModelRequest) => ModelToolCall[]))[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'cw-fix-a-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const image = await readFile('tests/fixtures/g20M17/local-media.png')
  await writeFile(join(root, hero), image)
  const host = new DocumentHostService(join(root, 'journal'))
  host.tools.configureHostServices({ deliveries: new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: root })),
    resolveExportDestination: async () => null, writer: workbenchExportWriter,
  }), htmlActions: {
    execute: async (_, { documentId, epoch, revision }) => ({ source: 'isolated-html-preview',
      identity: { documentId, epoch, revision }, detail: 'state', readyState: 'complete', errors: [], elements: [] }),
    readResource: async () => { throw Error('Unexpected screenshot') },
  } })
  const packets: ModelRequest[] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(request) {
      const step = packets.length ? followups[packets.length - 1] ?? [] : calls
      const batch = typeof step === 'function' ? step(request) : step
      const actions = mode === 'workflow' ? [] : batch.map(({ name, input }, index) => ({
        id: 'write-' + packets.length + '-' + index, name, argumentsText: JSON.stringify(input) }))
      packets.push(structuredClone(request))
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'reply-' + packets.length,
        actualModel: 'fixture', nativeResponse: {}, finishReason: actions.length ? 'tool_calls' : 'stop', toolCalls: actions,
        assistant: { role: 'assistant', content: actions.length ? '' : '已收到逐件结果。', ...(actions.length ? {
          tool_calls: actions.map(call => ({ id: call.id, type: 'function' as const,
            function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    } } })
  const workflow = mode === 'workflow' ? { schemaVersion: 1 as const, name: '网页交付',
    nodes: calls.map((call, i) => ({ id: 'page' + i, kind: 'tool' as const, call,
      ...(i && { needs: ['page' + (i - 1)] }) })) } : undefined
  const { runId } = await engine.start({ conversationId: 'demo', taskId: 'task', instruction, selection, documents: [],
    workspaceRoot: root, permission: 'workspace', workflow }, undefined, undefined,
    mode === 'child' ? { delegatedBy: { runId: 'parent', jobId: 'job' } } : {})
  const record = await engine.wait(runId)
  const writes = record.tools.filter(t => t.call.name === 'file.write' || t.call.name === 'file.patch')
  return { record, packets, writes, image, read: (name: string) => readFile(join(root, name), 'utf8') }
}

it('embeds img, SVG href and xlink:href only in the saved single file, without Python or a follow-up turn', async () => {
  const body = '<img src="./' + hero + '">' + svg('<image href="' + hero + '"/><image xlink:href="' + hero + '"/>')
  const { record, packets, writes, image, read } = await run('请创作。', [page('poster.html', body, { inlineImages: true })])
  const url = 'data:image/png;base64,' + image.toString('base64')
  expect((await read('poster.html')).split(url).length - 1).toBe(3)
  expect(record.status).toBe('completed')
  expect(packets).toHaveLength(1)
  expect(record.tools.map(t => t.call.name)).toEqual(['file.write', 'view.observe'])
  expect(JSON.stringify([packets, record.messages, writes])).not.toContain('data:image/png;base64,')
  expect(packets[0].tools?.find(t => t.name === 'file.write')?.description).toMatch(/inlineImages=true.*相对路径.*内嵌.*Python.*base64/i)
  for (const name of ['file.write', 'file.patch']) expect(packets[0].tools?.find(t => t.name === name)?.inputSchema)
    .toMatchObject({ properties: { inlineImages: { type: 'boolean' } } })
})

it('does not echo expanded source when name creation opens the saved page', async () => {
  const { read, packets, record, writes, image } = await run('创建网页。', [{ name: 'file.write',
    input: { mode: 'create', name: 'index.html', content: '<img src="' + hero + '">', inlineImages: true } }])
  expect(await read('index.html')).toContain('data:image/png;base64,' + image.toString('base64'))
  expect(writes[0].result).toMatchObject({ kind: 'read', data: { saved: true, target: expect.any(String) } })
  expect(JSON.stringify([packets, record.messages, writes])).not.toContain('data:image/png;base64,')
})

it.each(['创建网页。', '多文件工程，保留相对路径，不要打包为单文件。', '单文件 HTML，必须使用主图。'])('keeps ordinary source relative for %s', async instruction => {
  const write = page('page.html', '<img src="' + hero + '">', { finish: false })
  const { read } = await run(instruction, [write])
  expect(await read('page.html')).toBe(write.input.content)
})

it.each(['absent.png', '../outside.png'])('reports the actual inaccessible reference %s', async reference => {
  const { writes } = await run('单文件 HTML', [page('page.html', '<img src="' + reference + '">', { inlineImages: true })])
  const result = writes[0].result
  expect(result).toMatchObject({ kind: 'error', message: expect.stringContaining(reference) })
  if (reference.startsWith('..')) expect(result).toMatchObject({ message: expect.stringContaining('越出授权工作空间') })
})

it('checks both saved pages, returns per-file failures to the next step and never settles on the first page', async () => {
  const { packets, writes, record } = await run(frozenBrief('创建两件作品。'), [
    page('signup.html', '<h1>报名</h1>'), page('poster.html', svg('<text id="date">2027-01-16</text>'))], 'child')
  expect(packets).toHaveLength(2)
  for (const write of writes) {
    expect(write.result).toMatchObject({ data: { saved: true, pageInspection: { status: 'failed',
      issues: expect.arrayContaining([expect.objectContaining({ kind: 'missing-required-image' })]) } } })
    const message = packets[1].messages.find(m => m.role === 'tool' && m.tool_call_id === write.providerCallId)
    expect(String(message?.content)).toContain('missing-required-image')
  }
  expect(writes).toHaveLength(2)
  expect(record.status).toBe('partial')
  expect(record.remainingGoal?.join(' ')).toMatch(/signup\.html.*poster\.html/)
})

it('reports a plain page without a frozen image, even with image wording or a pasted brief', async () => {
  for (const [mode, instruction] of [['ordinary', frozenBrief('必须使用主图。')], ['child', frozenBrief('必须使用主图。', 'text/plain')]] as const) {
    const { writes, packets } = await run(instruction, [page('poster.html', '<p>报名</p>', mode === 'ordinary' ? { finish: false } : {})], mode)
    expect(writes[0].result).toMatchObject({ data: { saved: true, pageInspection: { status: 'passed', visibleImages: 0, issues: [] } } })
    expect(packets).toHaveLength(2)
  }
})

it.each(['image/png', 'application/octet-stream'])('checks a delegated page against frozen hero.png (%s) without closing the turn', async mimeType => {
  const { packets, writes } = await run(frozenBrief('制作海报。', mimeType), [page('poster.html', '<p>报名</p>')], 'child')
  expect(writes[0]?.result).toMatchObject({ data: { saved: true, pageInspection: { status: 'failed', visibleImages: 0,
    issues: [expect.objectContaining({ kind: 'missing-required-image' })] } } })
  expect(packets).toHaveLength(2)
  const failed = writes[0]
  if (failed.result?.kind !== 'read') throw Error('Expected a saved page')
  const { path } = failed.result.data as { path: string }
  const save = (status?: string) => ({ ...failed, result: { kind: 'read' as const,
    data: { saved: true, path, pageInspection: status && { status } } } })
  expect(remainingPageIssues([failed, save(), save('unverified')])).toEqual([expect.stringContaining(path)])
  expect(remainingPageIssues([failed, save('passed')])).toEqual([])
})

it('keeps both host workflow writes and needs no model review for clean pages', async () => {
  const { packets, writes, record } = await run('创建两件单文件 HTML。', [
    page('signup.html', '<h1>报名</h1>', { inlineImages: true }), page('poster.html', '<h1>海报</h1>', { inlineImages: true })], 'workflow')
  expect(writes, record.failure?.message).toHaveLength(2)
  for (const write of writes) expect(write).toMatchObject({ origin: 'host',
    result: { data: { saved: true, pageInspection: { status: 'passed', issues: [] } } } })
  expect(record.workflow?.nodes.page1.status).toBe('succeeded')
  expect(packets.length).toBeLessThanOrEqual(1)
})

it('uses measured SVG rectangles even without local x/y and ignores decorative copies', async () => {
  const { JSDOM } = await import('jsdom')
  // JSDOM omits Chromium's default clipping of inline SVG viewports.
  const { window } = new JSDOM('<style>* { opacity:1; visibility:visible } svg { overflow-x:hidden; overflow-y:hidden }</style>' +
    svg('<g transform="translate(30 60)"><text id="date">2027-01-16</text></g>'
      + '<g><text y="222">报名时间</text></g><g><text y="226">读书沙龙</text></g><text aria-hidden="true">装饰</text>') +
      '<img src="data:image/png;base64,AAAA">', { runScripts: 'outside-only' })
  onTestFinished(() => window.close())
  const doc = window.document
  Object.defineProperty(doc, 'fonts', { value: { ready: Promise.resolve() } })
  const [date, first, second, decoration] = doc.querySelectorAll('text')
  const box = (y: number, height = 20) => new window.DOMRect(0, y, 100, height)
  doc.querySelector('svg')!.getBoundingClientRect = () => box(0, 300)
  date.getBoundingClientRect = () => box(40)
  first.getBoundingClientRect = decoration.getBoundingClientRect = () => box(202)
  second.getBoundingClientRect = () => box(221)
  const check = async () => (await window.eval('(' + inspectPosterPage.toString() + ')({requiredImage:true})') as PageRenderReport).issues
  expect(await check()).toEqual([{ kind: 'image-load-failed', target: '内嵌图片' }])
  doc.querySelector('img')!.remove()
  second.getBoundingClientRect = () => box(206)
  date.getBoundingClientRect = () => box(-17)
  expect(await check()).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'missing-required-image' }),
    { kind: 'clipped-text', target: '2027-01-16' }, { kind: 'text-overlap', target: '读书沙龙', other: '报名时间' }]))
  date.getBoundingClientRect = () => box(40)
  date.parentElement!.setAttribute('style', 'opacity:0')
  expect(await check()).toContainEqual({ kind: 'clipped-text', target: '2027-01-16' })
})

async function useChromiumReader() {
  const browser = await launchTestChromium()
  const frame = await browser.newPage()
  const check = vi.spyOn(reader, 'withGlxReaderWindow').mockImplementation(async (html, _, script, use) => {
    await frame.setContent(html)
    return use(null!, await frame.evaluate(script), [])
  })
  onTestFinished(async () => { check.mockRestore(); await browser.close() })
}

// Execute the inspection script against a fixed layout and decode the saved PNG.
// Browser layout is covered separately below.
async function useImageReader() {
  const { JSDOM } = await import('jsdom')
  const { default: sharp } = await import('sharp')
  const check = vi.spyOn(reader, 'withGlxReaderWindow').mockImplementation(async (html, _, script, use) => {
    const { window } = new JSDOM('<style>*{opacity:1;visibility:visible}</style>' + html, { runScripts: 'outside-only' })
    try {
      Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } })
      const box = () => new window.DOMRect(0, 0, 80, 40)
      for (const el of window.document.querySelectorAll('img,.hero,#date')) el.getBoundingClientRect = box
      window.Range.prototype.getBoundingClientRect = () => new window.DOMRect(90, 0, 30, 20)
      const img = window.document.querySelector('img')
      if (img) Object.defineProperties(img, { naturalWidth: { value: 80 }, currentSrc: { value: img.src } })
      window.HTMLImageElement.prototype.decode = async function () {
        await sharp(Buffer.from(this.src.split(',')[1]!, 'base64')).raw().toBuffer()
      }
      return use(null!, await window.eval(script), [])
    } finally { window.close() }
  })
  onTestFinished(() => check.mockRestore())
}

const bg = '<style>.hero{width:80px;height:40px;background-image:url("' + hero + '")}</style><div class="hero"></div>'

it('counts a decoded CSS background and reports only the visible tab’s clipped text', async () => {
  await useImageReader()
  const { writes } = await run(frozenBrief('制作海报。'), [
    page('background.html', bg + '<section style="display:none"><time>下一页</time></section>', { inlineImages: true }),
    page('date.html', bg + '<div id="date" style="overflow-x:hidden">日期</div>'),
  ], 'child')
  expect(writes[0].result).toMatchObject({ data: { pageInspection: { status: 'passed', visibleImages: 1, issues: [] } } })
  expect(writes[1].result).toMatchObject({ data: { pageInspection: { status: 'failed', visibleImages: 1,
    issues: [{ kind: 'clipped-text', target: '日期' }] } } })
})

it.each(['patch', 'replace'])('rechecks %s, keeping a failure until the saved page actually has an image', async mode => {
  const path = 'poster.htm'
  const start = page(path, '<h1>标题</h1>', { inlineImages: true })
  const revise = (oldText: string, newText: string) => mode === 'patch'
    ? { name: 'file.patch', input: { path: './' + path, oldText, newText } }
    : { name: 'file.write', input: { path, mode: 'replace', content: newText } }
  const rename = revise('<h1>标题</h1>', '<h1>活动</h1>')
  const brief = frozenBrief('制作海报。')
  const partial = await run(brief, [start], 'child', [[rename]])
  expect(partial.writes).toHaveLength(2)
  for (const write of partial.writes) expect(write.result).toMatchObject({ data: { saved: true,
    pageInspection: { status: 'failed', visibleImages: 0, issues: [{ kind: 'missing-required-image' }] } } })
  expect(partial.record.status).toBe('partial')
  expect(partial.record.remainingGoal?.join(' ')).toContain(path)

  await useImageReader()
  const repair = revise('<h1>活动</h1>', '<img src="' + hero + '">')
  const { record, read, writes, packets } = await run(brief, [start], 'child', [[rename], [repair]])
  expect(await read(path)).toContain('data:image/png;base64,')
  expect(writes[2].result).toMatchObject({ data: { saved: true, pageInspection: { status: 'passed', visibleImages: 1 } } })
  expect(remainingPageIssues(writes)).toEqual([])
  expect(record.status).toBe('completed')
  expect(JSON.stringify([packets, record.messages, writes])).not.toContain('data:image/png;base64,')
})

it('rechecks an open child page on file.save after repairing the current draft', async () => {
  await useImageReader()
  const path = 'open.html'
  const { read, writes, record } = await run(frozenBrief('制作海报。'), [{ name: 'file.write',
    input: { mode: 'create', name: path, content: '<p>标题</p>', inlineImages: true } }], 'child', [
    [{ name: 'file.patch', input: { path, oldText: '<p>标题</p>', newText: '<img src="' + hero + '">' } }],
    [{ name: 'tools.load', input: { names: ['file.save'] } }],
    [{ name: 'file.save', input: {} }],
  ])
  expect(writes[0].result).toMatchObject({ data: { pageInspection: { status: 'failed' } } })
  expect(writes[1].result).toMatchObject({ data: { saved: false, dirty: true } })
  expect(record.tools.find(t => t.call.name === 'file.save')?.result).toMatchObject({ data: {
    pageInspection: { status: 'passed', visibleImages: 1 } } })
  expect(await read(path)).toContain('data:image/png;base64,')
  expect(record.status).toBe('completed')
})

it.each([
  '<img src="' + hero + '">',
  '<style>body{background-image:image-set("reading-club-hero.png" 1x)}</style>',
])('fails file.save inspection when a target edit leaves a relative image in a single-file page: %s', async content => {
  await useImageReader()
  const name = 'open.html'
  const { read, record } = await run(frozenBrief('制作海报。'), [{ name: 'file.write',
    input: { mode: 'create', name, content: '<p>标题</p>', inlineImages: true } }], 'child', [
    request => {
      const receipt = request.messages.find(m => m.role === 'tool' && m.tool_call_id === 'write-0-0')
      const { target } = JSON.parse(String(receipt?.content)).data
      return [{ name: 'file.write', input: { mode: 'replace', target, content } }]
    },
    [{ name: 'tools.load', input: { names: ['file.save'] } }],
    [{ name: 'file.save', input: {} }],
  ])
  expect(await read(name)).toContain(content)
  expect(record.tools.find(t => t.call.name === 'file.save')?.result).toMatchObject({ data: { pageInspection: {
    status: 'failed', issues: [{ kind: 'image-load-failed', target: '未内嵌的相对路径图片' }],
    detail: expect.stringContaining('未内嵌的相对路径图片') } } })
})

it('applies explicit patch and replace overrides only to the addressed file', async () => {
  const img = '<img src="' + hero + '">'
  const { read, packets } = await run('制作两页。', [page('a.html', 'A', { inlineImages: true }), page('b.html', 'B')], 'ordinary', [
    [{ name: 'file.write', input: { mode: 'replace', path: 'a.html', content: '本页', inlineImages: false } },
      { name: 'file.patch', input: { path: 'b.html', oldText: 'B', newText: '二页', inlineImages: true } }],
    [{ name: 'file.patch', input: { path: 'a.html', oldText: '本页', newText: img } },
      { name: 'file.write', input: { mode: 'replace', path: 'b.html', content: img } }],
  ])
  expect(packets).toHaveLength(4)
  expect(await read('a.html')).toBe(img)
  expect(await read('b.html')).toContain('data:image/png;base64,')
})

it('checks CSS backgrounds, SVG overlap and overflow, self-clipping and inactive tabs in Chromium', async () => {
  await useChromiumReader()
  const title = (overflow: string, text: string) => '<svg width="180" height="60" style="overflow:' + overflow
    + '"><text x="20" y="66" transform="rotate(5 20 50)" font-size="32">' + text + '</text></svg>'
  const { writes, read } = await run(frozenBrief('制作海报。'), [
    page('background.html', bg + '<section style="display:none"><time>下一页</time></section>', { inlineImages: true }),
    page('overlap.html', bg + svg('<g><text x="20" y="45">活动日期</text></g><g><text x="20" y="45">报名时间</text></g>'), { inlineImages: true }),
    page('date.html', bg + '<div id="date" style="width:12px;overflow:hidden;white-space:nowrap;text-indent:50px">日期</div>'
      + '<div id="remaining" style="height:4px;overflow:clip">倒计时</div>', { inlineImages: true }),
    page('svg.html', bg + '<svg width="200" height="100" viewBox="0 0 200 100"><text y="25" opacity="0">透明</text>'
      + '<text y="130">越界</text></svg>'
      + title('visible', '外延标题') + title('hidden', '内部裁切')
      + '<div style="height:40px;overflow:hidden">' + title('visible', '外层裁切') + '</div>', { inlineImages: true }),
    page('hidden.html', svg('<g style="display:none"><text>下一页</text></g>'
      + '<g style="opacity:0"><text id="date" y="50">2027-01-16</text></g>')
      + '<div style="position:fixed;inset:0;transform:translateX(-100%);background-image:url(' + hero + ')"></div>', { inlineImages: true }),
  ], 'child')
  expect(await read('background.html')).toContain('data:image/png;base64,')
  const expected = [[], [{ kind: 'text-overlap', target: '报名时间', other: '活动日期' }],
    ['日期', '倒计时'].map(target => ({ kind: 'clipped-text', target })),
    ['透明', '越界', '内部裁切', '外层裁切'].map(target => ({ kind: 'clipped-text', target }))]
  for (const [i, issues] of expected.entries()) expect(writes[i].result).toMatchObject({ data: {
    pageInspection: { status: issues.length ? 'failed' : 'passed', visibleImages: 1, issues } } })
  expect(writes[4].result).toMatchObject({ data: { pageInspection: { status: 'failed', visibleImages: 0,
    issues: [{ kind: 'missing-required-image', target: '主图' }, { kind: 'clipped-text', target: '2027-01-16' }] } } })
})

it('measures real glyph bounds, ancestor clipping and decode, accepting translated text and separated siblings', async () => {
  await useChromiumReader()
  const { writes, packets } = await run(frozenBrief('制作海报。'), [
    page('good.html', '<img src="' + hero + '">' + svg('<g transform="translate(20 60)"><text id="date">2027-01-16</text>'
      + '<text y="32">欢迎</text></g><defs><text>模板</text></defs>')),
    page('bad.html', '<img src="data:image/png;base64,AAAA">' + svg('<text id="date">2027-01-16</text>'
      + '<text x="80" y="222">报名时间</text><text x="82" y="226">读书沙龙</text>')),
    page('clipped.html', '<img src="' + hero + '"><div style="height:40px;overflow:hidden">'
      + svg('<text x="10" y="60">2027-01-16</text>') + '</div>'),
  ].map(call => ({ ...call, input: { ...call.input, inlineImages: true } })), 'child')
  expect(packets).toHaveLength(2)
  expect(writes[0].result).toMatchObject({ data: { pageInspection: { status: 'passed', issues: [] } } })
  expect(writes[1].result).toMatchObject({ data: { pageInspection: { status: 'failed',
    issues: expect.arrayContaining(['image-load-failed', 'clipped-text', 'text-overlap'].map(kind => expect.objectContaining({ kind }))) } } })
  expect(writes[2].result).toMatchObject({ data: { pageInspection: { status: 'failed',
    issues: expect.arrayContaining([expect.objectContaining({ kind: 'clipped-text' })]) } } })
  expect(JSON.stringify(packets[1].messages.filter(m => m.role === 'tool'))).not.toContain('data:image/')
})

it('tells a delegated web author how to use a local image even without a generated thumbnail', async () => {
  const parent: ExecutionRunRecord = { schemaVersion: 1, version: 1, runId: 'parent', status: 'running', createdAt: 1, updatedAt: 1,
    messages: [], initialMessageCount: 0, requests: [], tools: [], input: { conversationId: 'parent', taskId: 'parent',
      instruction: '网页', selection, documents: [], permission: 'workspace' } }
  let child!: ExecutionRunRecord
  const engine: NativeExecutionEnginePort = { start: async input => (child = { ...parent, runId: 'child', input }),
    read: async () => parent, resume: vi.fn(), wait: async () => ({ ...child, status: 'completed' }),
    stop: async () => null, subscribe: () => () => {}, message: vi.fn() }
  await new NativeTaskRunner({ engine: () => engine }).run({ runId: 'parent', jobId: 'job', taskId: 'task',
    copyRoot: tmpdir(), permission: 'workspace', intent: { goal: '单文件 HTML', sources: [hero], outputs: ['poster.html'] },
    sources: [{ source: hero, name: hero, bytes: Buffer.from('broken'), mimeType: 'image/png' }] })
  expect(child.input.instruction).toMatch(/inlineImages=true.*相对路径.*内嵌.*Python.*base64/i)
  expect(child.input.context).toBeUndefined()
})
