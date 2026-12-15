import { chromium, expect, test, type Browser, type ElectronApplication } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import type { ChatGPTResponsesProvider as Transport } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ModelProviderTiming, ModelUsage } from '../../src/shared/workbench/modelProvider'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

// Same single-message transport as rawCreationComparison. No assistant, tools or project APIs.
async function edit(app: ElectronApplication, runId: string, prompt: string, wireFile: string) {
  return app.evaluate(async ({ app, net }, args) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')
    const services = load('./dist-electron/main/workbench/providers/executionSettingsService.js')
    const { ChatGPTResponsesProvider } = load('./dist-electron/main/workbench/providers/ChatGPTResponsesProvider.js')
    const selection = await (await services.executionSettingsStore()).snapshot('conversation')
    const provider: Transport = new ChatGPTResponsesProvider({
      credentialResolver: services.resolveOAuthCredential,
      ...(args.system ? { fetch: net.fetch.bind(net) } : {}),
    })
    const prep = provider.prepare({ selection, messages: [{ role: 'user', content: [{ type: 'text', text: args.prompt }] }] })
    const wire = JSON.parse(prep.serialized)
    if (wire.model !== 'gpt-6-luna' || wire.reasoning?.effort !== 'high' || wire.input.length !== 1
      || wire.input[0].role !== 'user' || wire.tools || wire.previous_response_id
      || wire.instructions !== 'You are a helpful assistant.') throw Error('Unexpected raw request before send')
    process.getBuiltinModule('fs').writeFileSync(args.wireFile, JSON.stringify(wire, null, 2), { flag: 'wx' })
    let timing: ModelProviderTiming | undefined, usage: ModelUsage | undefined, actualModel: string | undefined
    let failure, finishReason, reply = '', raw = '', status = 'failed'
    for await (const event of prep.stream(args.runId, { signal: AbortSignal.timeout(360000), onTiming: t => { timing = t } })) {
      if (event.type === 'usage.reported') usage = event.usage
      if (event.type === 'text.delta') raw += event.text
      if (event.type === 'response.failed') failure = { kind: event.failure.kind, code: event.failure.code,
        outcome: event.failure.outcome, transport: event.failure.transport }
      if (event.type === 'response.completed') {
        actualModel = event.actualModel
        usage = event.usage ?? usage
        finishReason = event.finishReason
        const final = event.assistant.nativeResponses?.output?.filter((m: any) => m.type === 'message' && m.phase === 'final_answer') ?? []
        reply = final.length ? final.flatMap((m: any) => m.content).filter((p: any) => p.type === 'output_text').map((p: any) => p.text).join('')
          : String(event.assistant.content ?? '')
        if (finishReason === 'stop' && !event.toolCalls.length && reply.trim()) status = 'completed'
      }
    }
    return { reply, raw, status, actualModel, usage, timing, finishReason, failure }
  }, { runId, prompt, wireFile, system: process.env.GUOLING_RAW_NETWORK === 'system' })
}

async function check(browser: Browser, dir: string, width: number, height: number) {
  const mobile = width === 390
  const page = await browser.newPage({ viewport: { width, height }, offline: true, isMobile: mobile, hasTouch: mobile })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('requestfailed', r => errors.push(r.url().slice(0, 120)))
  const load = async (name: string) => {
    const start = performance.now()
    await page.goto(pathToFileURL(join(dir, name)).href)
    const image = await page.locator('.art-card img').evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])
    expect(image[0]).toBeGreaterThan(0)
    const [art, dot, button] = await Promise.all(['.art-card img', '.moon .dot', 'button.moon'].map(s => page.locator(s).boundingBox()))
    if (!art || !dot || !button) throw Error('Missing artwork or moon')
    return { ms: performance.now() - start, image, art, dot, button, x: dot.x + dot.width / 2, y: dot.y + dot.height / 2,
      clippedButtonTopPx: Math.max(0, art.y - button.y), clippedDotTopPx: Math.max(0, art.y - dot.y) }
  }
  const click = ({ x, y }: { x: number; y: number }) => mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
  const counts: string[] = []
  const count = async (n: number) => {
    await expect(page.locator('#readCount')).toHaveText(String(n))
    counts.push((await page.locator('#readCount').innerText()))
  }
  try {
    const before = await load('00-original.html')
    const after = await load('offline.html')
    await expect(page.locator('.moon .dot')).toHaveText('月')
    await expect(page.locator('h1')).toHaveText('雾港 · 晚班船')
    expect(Math.abs(after.x - before.x + before.art.width * .055)).toBeLessThan(1)
    expect(Math.abs(after.y - before.y + before.art.height * .074)).toBeLessThan(1)
    await page.screenshot({ path: join(dir, width + '-moved.png') })
    await click(before); await count(0)
    await click(after); await count(1)
    await expect(page.locator('#noteTitle')).toHaveText('雾里的月亮')
    await page.screenshot({ path: join(dir, width + '-moon.png'), animations: 'disabled' })
    await click(after); await count(1)
    await page.locator('button.ship').click(); await count(2)
    await expect(page.locator('#ending')).toBeHidden()
    await page.locator('button.bollard').click(); await count(3)
    await expect(page.locator('#ending')).toBeVisible()
    await page.locator('#resetButton').click(); await count(0)
    await expect(page.locator('#ending')).toBeHidden()
    expect(errors).toEqual([])
    return { width, height, mobile, before, after, counts, errors }
  } finally { await page.close() }
}

test('raw HTML local edit on a copy of the first harbor draft', async ({}, info) => {
  test.skip(process.env.GUOLING_RAW_LOCAL !== 'port' || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  test.setTimeout(510000)
  const base = process.env.GLX_LIVE_ROOT || 'D:/果铃工作台/output/creation-vs-raw-20261215/glx-live'
  const source = join(base, 'A', 'port-R'), dir = join(base, 'coedit', 'raw-port')
  mkdirSync(dir)
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  const marks: Record<string, number> = { start: Date.now() }
  const result: Record<string, any> = { name: 'raw-port', arm: 'R', marks, source, actions: [],
    scope: '除单次模型改动外，选取源码、改 CSS、应用片段、改标题和离线点击均为自动化，未测真人工时。没有调用果铃编辑器或原生撤销。' }
  const save = () => writeFileSync(join(dir, 'run.json'), JSON.stringify(result, null, 2))
  const snapshot = (name: string, html: string) => {
    writeFileSync(join(dir, name), html, { flag: 'wx' })
    result.actions.push({ name, at: Date.now() })
  }
  save()
  let app: ElectronApplication | undefined
  try {
    app = (await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') },
      { oauthEffort: 'high', oauthModel: 'gpt-6-luna', windowTimeoutMs: 60000 })).app
    marks.ready = Date.now()
    copyFileSync(join(source, 'harbor.png'), join(dir, 'harbor.png'))
    const original = readFileSync(join(source, 'offline.html'), 'utf8')
    snapshot('00-original.html', original)
    marks.moveStart = Date.now()
    const moved = original.replace('.moon { left: 72%; top: 11%; }', '.moon { left: 66.5%; top: 3.6%; }')
      .replace('.moon { left: 72%; top: 12%; }', '.moon { left: 66.5%; top: 4.6%; }')
    expect(moved.match(/\.moon \{ left: 66\.5%;/g)).toHaveLength(2)
    snapshot('01-moved.html', moved)
    marks.moved = Date.now()
    const selected = moved.match(/<button class="hotspot moon"[^>]*>[\s\S]*?<\/button>/)?.[0]
    if (!selected || !selected.includes('<span class="dot">1</span>')) throw Error('No unique moon dot in selection')
    const prompt = result.prompt = '只把这个月亮按钮里显示的数字“1”改为汉字“月”，保留其他文字和属性。仅返回修改后的 button 片段。\n' + selected
    const runId = result.runId = randomUUID()
    result.model = { model: 'gpt-6-luna', effort: 'high', protocol: 'chatgpt-responses' }
    result.network = process.env.GUOLING_RAW_NETWORK === 'system' ? 'system' : 'default'
    marks.submit = Date.now(); save()
    const data = await edit(app, runId, prompt, join(dir, 'wire.json'))
    marks.finished = Date.now()
    result.status = data.status
    result.runs = [{ runId, status: data.status, requestCount: 1, tools: [],
      timings: [{ timing: { provider: data.timing }, finishReason: data.finishReason }],
      requests: [{ requestId: runId, kind: 'conversation', actualModel: data.actualModel,
        configuredModel: 'gpt-6-luna', state: data.status, usage: data.usage, failure: data.failure }] }]
    result.observed = { ids: [runId] }
    writeFileSync(join(dir, 'replies.json'), JSON.stringify([data.raw || data.reply]))
    writeFileSync(join(dir, 'reply.txt'), data.reply)
    save()
    expect(data.status).toBe('completed')
    expect(data.actualModel).toBe('gpt-6-luna')
    const fragment = data.reply.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
    expect(fragment).toHaveLength(1)
    const label = fragment![0]!.match(/<span\s+class=["']dot["']>\s*([^<\s]+)\s*<\/span>/)?.[1]
    expect(label).toBe('月')
    // Apply only the selected text from the actual response, keeping the source formatting.
    const edited = moved.replace(selected, () => selected.replace('>1</span>', '>' + label + '</span>'))
    snapshot('02-model.html', edited)
    marks.written = Date.now()
    const entry = join(dir, 'offline.html')
    snapshot('offline.html', edited.replace('<h1>雾港晚班船</h1>', '<h1>雾港 · 晚班船</h1>'))
    marks.delivered = Date.now()
    result.delivery = { ok: true, source: { ok: true, path: entry }, offline: { ok: true, path: entry } }
    save()
    await closeM20(app); app = undefined
    marks.closed = Date.now()
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    try {
      result.views = []
      for (const [w, h] of [[1366, 768], [390, 844]] as const) {
        result.views.push(await check(browser, dir, w, h)); save()
      }
      marks.verified = Date.now()
    } finally { await browser.close() }
  } catch (e) {
    result.error = String(e).slice(0, 1200)
    throw e
  } finally {
    save()
    if (app) await closeM20(app)
  }
})
