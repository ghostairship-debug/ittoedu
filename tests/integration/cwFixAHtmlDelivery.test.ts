// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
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
const source = 'source.html'
const offline = 'poster.html'
const page = (body: string) => '<!doctype html><html><body>' + body + '</body></html>'
const svg = (content: string) => '<svg width="500" height="300">' + content + '</svg>'
const create = { name: 'produce', input: { action: 'create', mode: 'html', to: source } }
const createOffline = { name: 'produce', input: { ...create.input, offline } }
const deliver = { name: 'deliver', input: { to: source, offline } }
const write = (body: string) => ({ name: 'write', input: { to: source, text: page(body), done: true } })
const patch = (old: string, text: string) => ({
  name: 'patch', input: { to: source, changes: [{ old, text }], done: true },
})

// Use the same author, document, save and export owners as a desktop run.
// Only the model responses and the worker transport are local test doubles.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cw-fix-a-'))
  const image = await readFile('tests/fixtures/g20M17/local-media.png')
  await writeFile(join(root, hero), image)
  const host = new DocumentHostService(join(root, 'journal'))
  const packets: ModelRequest[] = []
  const steps: (ModelToolCall | string)[] = []
  const engine = new ThinExecutionEngine({ documents: host, gateway: host.tools, runs: new ExecutionRunStore(join(root, 'runs')),
    events: new ExecutionEventStore({ directory: join(root, 'events') }), provider: { async *stream(request) {
      const step = steps.shift()
      packets.push(structuredClone(request))
      if (!step) throw Error('Unexpected model call')
      const toolCalls = typeof step === 'string' ? []
        : [{ id: 'step-' + packets.length, name: step.name, argumentsText: JSON.stringify(step.input) }]
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'reply-' + packets.length,
        actualModel: 'fixture', nativeResponse: {}, finishReason: toolCalls.length ? 'tool_calls' : 'stop', toolCalls,
        assistant: { role: 'assistant', content: typeof step === 'string' ? step : null } }
    } } })
  onTestFinished(async () => {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const run = async (instruction: string, ...calls: (ModelToolCall | string)[]) => {
    steps.push(...calls)
    const { runId } = await engine.start({ conversationId: 'demo', taskId: 'task-' + packets.length,
      instruction, selection, documents: [], workspaceRoot: root, permission: 'workspace' })
    return engine.wait(runId)
  }
  return { run, packets, read: (name: string) => readFile(join(root, name), 'utf8') }
}

function completed(record: ExecutionRunRecord) {
  expect(record.status, JSON.stringify([record.failure, record.remainingGoal,
    record.tools.filter(t => t.result?.kind === 'error')])).toBe('completed')
}

it('embeds img and SVG href and xlink:href only in the offline copy, without echoing the payload or another model turn', async () => {
  const body = '<img src="./' + hero + '">' + svg('<image href="' + hero + '"/><image xlink:href="' + hero + '"/>')
  const { run, read, packets } = await fixture()
  const record = await run('用主图创作并导出离线网页。', createOffline, write(body))
  completed(record)
  expect(await read(source)).toContain(body)
  const html = await read(offline)
  expect(html.match(/data:image\/\w+;base64,/g)).toHaveLength(3)
  expect(html).not.toContain(hero)
  expect(packets).toHaveLength(2)
  expect(JSON.stringify([packets, record.messages, record.tools])).not.toContain('data:image/')
})

it('keeps source images relative when no separate export is requested', async () => {
  const { run, read } = await fixture()
  const body = '<img src="' + hero + '">'
  completed(await run('创建网页，保留相对路径。', create, write(body)))
  expect(await read(source)).toContain(body)
  await expect(read(offline)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([
  ['absent.png', '<img src="absent.png">'],
  ['../outside.png', '<img src="../outside.png">'],
  ['reading-club-hero.png', '<style>body{background-image:image-set("reading-club-hero.png" 1x)}</style>'],
])('reports %s and withholds an incomplete offline copy', async (reference, body) => {
  const { run, read } = await fixture()
  const record = await run('创建并导出离线网页。', createOffline, write(body), '无法补齐图片。')
  expect(record.status).toBe('partial')
  expect(record.remainingGoal?.join(' ')).toContain(reference)
  expect(await read(source)).toContain(reference)
  await expect(read(offline)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['patch', 'write'])('exports the current %s after a missing image is repaired and keeps the original editable', async mode => {
  const { run, read, packets } = await fixture()
  const body = '<img src="absent.png">'
  const repair = mode === 'patch' ? patch('absent.png', hero) : write('<img src="' + hero + '">')
  const fixed = await run('用 hero.png 创建并导出离线网页。', createOffline, write(body), repair)
  completed(fixed)
  expect(JSON.stringify(packets[2].messages.at(-1))).toContain('absent.png')
  expect(await read(source)).toContain('<img src="' + hero + '">')
  expect(await read(offline)).toContain('data:image/')
  expect(JSON.stringify([packets, fixed.messages, fixed.tools])).not.toContain('data:image/')
})

it('keeps edits in the draft until deliver saves the current page and exports its embedded background', async () => {
  const { run, read } = await fixture()
  const body = '<p>标题</p>'
  completed(await run('创建网页。', create, write(body)))
  completed(await run('只改草稿。', { name: 'produce', input: { action: 'edit', mode: 'html', to: source, save: false } },
    patch(body, bg)))
  expect(await read(source)).toContain(body)
  completed(await run('保存并导出当前稿。', deliver))
  expect(await read(source)).toContain(bg)
  expect(await read(offline)).toContain('data:image/')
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

const bg = '<style>.hero{width:80px;height:40px;background-image:url("' + hero + '")}</style><div class="hero"></div>'

// Exercise the layout diagnostic on the actual reader copy. It is separate
// from the regular save/export path, which does not require a visual review.
async function chromiumReader() {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const frame = await browser.newPage()
  await frame.context().setOffline(true)
  const siblingFiles = new Map([[hero, await readFile('tests/fixtures/g20M17/local-media.png')]])
  return async (body: string, requiredImage = true) => {
    const text = page(body)
    const closure = extractHtmlResources({ html: text, siblingFiles, portableData: true })
    const bytes = await preparePortableHtml({ filename: source, text, closure: { ...closure, siblingFiles } })
    await frame.setContent(new TextDecoder().decode(bytes))
    return frame.evaluate<PageRenderReport>('(' + inspectPosterPage.toString() + ')(' + JSON.stringify({ requiredImage }) + ')')
  }
}

it('checks CSS backgrounds, SVG overlap and overflow, self-clipping and inactive tabs in Chromium', async () => {
  const inspect = await chromiumReader()
  const title = (overflow: string, text: string) => '<svg width="180" height="60" style="overflow:' + overflow
    + '"><text x="20" y="66" transform="rotate(5 20 50)" font-size="32">' + text + '</text></svg>'
  expect(await inspect(bg + '<section style="display:none"><time>下一页</time></section>'))
    .toEqual({ visibleImages: 1, issues: [] })
  expect(await inspect(bg + svg('<g><text x="20" y="45">活动日期</text></g><g><text x="20" y="45">报名时间</text></g>')))
    .toEqual({ visibleImages: 1, issues: [{ kind: 'text-overlap', target: '报名时间', other: '活动日期' }] })
  expect(await inspect(bg + '<div id="date" style="width:12px;overflow:hidden;white-space:nowrap;text-indent:50px">日期</div>'
    + '<div id="remaining" style="height:4px;overflow:clip">倒计时</div>'))
    .toEqual({ visibleImages: 1, issues: ['日期', '倒计时'].map(target => ({ kind: 'clipped-text', target })) })
  expect(await inspect(bg + '<svg width="200" height="100" viewBox="0 0 200 100"><text y="25" opacity="0">透明</text>'
    + '<text y="130">越界</text></svg>'
    + title('visible', '外延标题') + title('hidden', '内部裁切')
    + '<div style="height:40px;overflow:hidden">' + title('visible', '外层裁切') + '</div>'))
    .toEqual({ visibleImages: 1, issues: ['透明', '越界', '内部裁切', '外层裁切'].map(target => ({ kind: 'clipped-text', target })) })
  expect(await inspect(svg('<g style="display:none"><text>下一页</text></g>'
    + '<g style="opacity:0"><text id="date" y="50">2027-01-16</text></g>')
    + '<div style="position:fixed;inset:0;transform:translateX(-100%);background-image:url(' + hero + ')"></div>'))
    .toEqual({ visibleImages: 0, issues: [{ kind: 'missing-required-image', target: '主图' }, { kind: 'clipped-text', target: '2027-01-16' }] })
})

it('measures real glyph bounds, ancestor clipping and decode, accepting translated text and separated siblings', async () => {
  const inspect = await chromiumReader()
  expect(await inspect('<p>报名</p>', false)).toEqual({ visibleImages: 0, issues: [] })
  expect(await inspect('<img src="' + hero + '">' + svg('<g transform="translate(20 60)"><text id="date">2027-01-16</text>'
    + '<text y="32">欢迎</text></g><defs><text>模板</text></defs>'))).toEqual({ visibleImages: 1, issues: [] })
  const bad = await inspect('<img src="data:image/png;base64,AAAA">' + svg('<text id="date">2027-01-16</text>'
    + '<text x="80" y="222">报名时间</text><text x="82" y="226">读书沙龙</text>'))
  expect(bad.issues).toEqual(expect.arrayContaining(['image-load-failed', 'clipped-text', 'text-overlap'].map(kind => expect.objectContaining({ kind }))))
  const clipped = await inspect('<img src="' + hero + '"><div style="height:40px;overflow:hidden">'
    + svg('<text x="10" y="60">2027-01-16</text>') + '</div>')
  expect(clipped.issues).toContainEqual({ kind: 'clipped-text', target: '2027-01-16' })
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
