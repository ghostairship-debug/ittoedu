import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../../src/main/windowVisibility'
import { modelToolWireName } from '../../../src/main/workbench/providers/OpenAIChatProvider'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'

export const markdownSource = '# 选区检查\n\n甲段：先预测😀，再观察。\n\n乙段：保持原样。\n'
export const selectionRuntime = process.env.GUOLING_E2E_RUNTIME_ROOT ?? process.env.GLX_TEST_APP ?? resolve(__dirname, '../../..')
interface Reference { documentId: string; writable: { kind: string; target: string }[]; selection: { kind: string; target: string }[] }
interface Request { model: string; messages: { role: string; content: string; tool_call_id?: string }[]; tools: { function: { name: string } }[] }
export interface SelectionRound {
  id: string; kind: string; replacement: string; references?: Reference[]; readText?: string; defaultTarget?: string
  /** A main-chat reference under the default level also carries one whole-document write; inline edits never do. */
  documentWritable?: boolean
  held: boolean; returned?: unknown; error?: string; release(): void
}
const event = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'selection-fixture', model: 'fixture-selection', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

export function selectionCardTarget(messages: { content?: unknown }[]) {
  for (const { content } of [...messages].reverse()) {
    const target = typeof content === 'string' && content.match(/^当前默认语义目标 target="([^"]+)" 的内容与属性（数据）：/)
    if (target) return target[1]!
  }
  return undefined
}

/** Real HTTP/SSE. The only edits are tools consumed by the real Engine/Gateway. */
export async function selectionServer() {
  const rounds: SelectionRound[] = [], requests: Request[] = []
  let current: { round: SelectionRound; wait: Promise<void>; step: number; target?: string } | undefined
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] })); return }
    try {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error(`Unexpected local fixture route ${request.method} ${request.url}`)
      let body = ''; for await (const chunk of request) body += chunk.toString()
      const data: Request = JSON.parse(body); requests.push(data)
      if (!current) throw new Error('No armed selection round')
      const active = current, { round } = active
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const tool = (name: string, args: unknown, id: string) => {
        const wire = modelToolWireName(name)
        if (!data.tools.some(item => item.function.name === wire)) throw new Error(`Missing real tool ${name}`)
        response.write(event({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: wire, arguments: JSON.stringify(args) } }] }, 'tool_calls'))
      }
      const exposed = (name: string) => data.tools.some(item => item.function.name === modelToolWireName(name))
      const read = exposed('read') ? 'read' : 'file.read'
      const write = exposed('text.replace') ? 'text.replace' : 'file.write'
      const replace = (target: string, content: string) => ({ target, ...(write === 'file.write' && { mode: 'replace' }), content })
      const step = active.step++
      if (step === 0) {
        const context = selectionCardTarget(data.messages)
        if (context) {
          round.defaultTarget = active.target = context
        } else {
          const prefix = '本次固定文档与权限（切换界面不改变它们）：'
          const frozen = data.messages.find(message => typeof message.content === 'string' && message.content.startsWith(prefix))
          if (!frozen) throw new Error('Missing Engine frozen document message')
          round.references = JSON.parse(frozen.content.slice(prefix.length).split('\n')[0]!)
          const writable = round.references?.[0]?.writable ?? [], exact = writable.filter(target => target.kind === round.kind)
          const extra = writable.filter(target => target.kind !== round.kind)
          if (round.references?.length !== 1 || exact.length !== 1 || extra.length !== (round.documentWritable ? 1 : 0) || extra.some(target => target.kind !== 'document'))
            throw new Error(round.documentWritable ? 'Main-chat reference did not freeze the selection plus exactly one whole-document write' : 'Local edit did not freeze exactly one expected writable range/object')
          active.target = exact[0]!.target
        }
        tool(read, { target: active.target, limit: 100 }, `${round.id}-read`)
      } else if (active.step === 2) {
        const message = data.messages.find(message => message.role === 'tool' && message.tool_call_id === `${round.id}-read`)
        const result = message ? JSON.parse(message.content) : null
        if (result?.kind !== 'read' || typeof result.data?.text !== 'string' || result.data.truncated) throw new Error('Exact target read failed or was truncated')
        round.readText = result.data.text
        const args = JSON.stringify(replace(active.target!, round.replacement)), wire = modelToolWireName(write)
        if (!data.tools.some(item => item.function.name === wire)) throw new Error('Missing ' + write)
        // Incomplete final parameter keeps canonical content untouched until release.
        response.write(event({ role: 'assistant', tool_calls: [{ index: 0, id: `${round.id}-edit`, type: 'function', function: { name: wire, arguments: args.slice(0, -2) } }] }))
        round.held = true; await active.wait
        response.write(event({ tool_calls: [{ index: 0, function: { arguments: args.slice(-2) } }] }, 'tool_calls'))
      } else if (active.step === 3) {
        const result = data.messages.find(message => message.role === 'tool' && message.tool_call_id === `${round.id}-edit`)
        round.returned = result ? JSON.parse(result.content) : null
        response.write(event({ role: 'assistant', content: `${round.id} 已返回正式结果。` }, 'stop'))
      } else throw new Error('Unexpected extra fixture request')
      response.end('data: [DONE]\n\n')
    } catch (error) {
      if (current) current.round.error ??= String(error)
      if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: String(error) } }))
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, rounds, requests,
    arm(id: string, kind: string, replacement: string, options: { documentWritable?: boolean } = {}) {
      if (current && !current.round.returned) throw new Error('Previous round has not returned')
      let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve })
      const round: SelectionRound = { id, kind, replacement, held: false, release, ...(options.documentWritable ? { documentWritable: true } : {}) }; rounds.push(round)
      current = { round, wait, step: 0 }; return round
    },
    async close() { for (const round of rounds) round.release(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) },
  }
}

export function selectionFixtures() {
  const base = join(process.env.AI_SCRATCH ?? resolve(__dirname, '../../../output'), 'g20/m04'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'selection-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  writeFileSync(join(workspace, 'selection.md'), markdownSource)
  return { directory, workspace }
}

export async function launchSelectionApp(directory: string, extraArgs: string[] = []) {
  const app = await electron.launch({ cwd: selectionRuntime, args: ['.', `--user-data-dir=${join(directory, 'profile')}`, ...extraArgs], env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
  await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000))
  return app
}
export async function openSelectionModelSettings(page: Page) {
  const model = page.getByRole('button', { name: '切换模型', exact: true })
  if (!await model.isVisible()) await page.getByRole('button', { name: '配置', exact: true }).click()
  await model.click()
  await page.getByRole('button', { name: '管理模型与连接…', exact: true }).click()
}

export async function openSelectionCard(page: Page) {
  await page.getByRole('button', { name: 'AI 修改', exact: true }).click()
  const card = page.locator('.element-ai-card:visible')
  await expect(card).toBeVisible()
  return card
}

export async function configureSelectionModel(page: Page, endpoint: string) {
  // Initial conversation hydration closes the model menu; wait until it has finished before opening settings.
  await expect(page.getByRole('button', { name: '新建会话', exact: true })).toBeEnabled()
  await openSelectionModelSettings(page)
  await page.locator('details[data-settings-section="connections"] > summary').click()
  await page.getByLabel('供应商标识', { exact: true }).fill('fixture-selection')
  await page.getByLabel('账号标识', { exact: true }).fill('local-selection')
  await page.getByLabel('API 地址', { exact: true }).fill(endpoint)
  await page.getByLabel('API Key', { exact: true }).fill('fixture-only-no-real-account')
  await page.getByRole('button', { name: '保存连接', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '连接设置已保存' })).toBeVisible()
  const settings = await page.evaluate(() => window.desktopAPI.executionSettings!.read())
  await page.getByLabel('主力模型连接', { exact: true }).selectOption(settings.connections[0].connection.id)
  await page.getByLabel('主力模型', { exact: true }).selectOption('fixture-selection')
  await page.getByRole('button', { name: '保存模型角色', exact: true }).click()
  await expect(page.getByText('模型角色已保存', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '关闭模型连接设置', exact: true }).click()
}

export async function createSelectionDocument(page: Page, kind: 'glx' | 'markdown', name?: string) {
  const create = page.getByRole('group', { name: '新建文件', exact: true }).first()
  if (!await create.isVisible()) await page.getByLabel('新建标签页', { exact: true }).click()
  if (kind === 'markdown' && !await create.getByRole('button', { name: '新建 MD 文档', exact: true }).isVisible())
    await create.getByRole('button', { name: '更多格式', exact: true }).click()
  if (name) await create.getByLabel('文档名', { exact: true }).fill(name)
  await create.getByRole('button', { name: kind === 'glx' ? '新建 果铃工程' : '新建 MD 文档', exact: true }).click()
}

export async function setupSelectionUI(app: ElectronApplication, page: Page, endpoint: string, workspace: string) {
  await configureSelectionModel(page, endpoint)
  await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }) }, workspace)
  await page.getByLabel('切换工作空间', { exact: true }).click()
  await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
}
export async function openSelectionFile(page: Page, workspace: string, name: string): Promise<DocumentSnapshot> {
  const back = page.getByRole('button', { name: '返回轻量编辑', exact: true })
  if (await back.isVisible()) await back.click()
  await page.locator('.lesson-directory-tree').getByRole('button', { name, exact: true }).dblclick()
  await expect(page.locator('.workspace-document-tabs').getByRole('tab', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toHaveAttribute('aria-selected', 'true')
  const filename = join(workspace, name)
  // Observation only: do not open or inject a renderer selection via IPC.
  await expect.poll(() => page.evaluate(async filename => (await window.desktopAPI.documents!.list()).some(item => item.binding.kind === 'file' && item.binding.path.toLowerCase() === filename.toLowerCase()), filename)).toBe(true)
  return page.evaluate(async filename => (await window.desktopAPI.documents!.list()).find(item => item.binding.kind === 'file' && item.binding.path.toLowerCase() === filename.toLowerCase())!, filename)
}
export const readSelectionDocument = (page: Page, id: string) => page.evaluate(id => window.desktopAPI.documents!.read(id), id)

/** Reads text geometry only. The actual browser selection is made by mouse, never Range.addRange/PM/controller injection. */
export async function selectVisibleText(page: Page, editor: Locator, text: string) {
  await editor.scrollIntoViewIfNeeded()
  const points = await editor.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const from = (node.textContent ?? '').indexOf(text)
      if (from < 0) continue
      const start = document.createRange(), end = document.createRange()
      start.setStart(node, from); start.setEnd(node, from + 1)
      end.setStart(node, from + text.length - 1); end.setEnd(node, from + text.length)
      const a = start.getBoundingClientRect(), b = end.getBoundingClientRect()
      return { ax: a.left + 0.1, ay: a.top + a.height / 2, bx: b.right - 0.1, by: b.top + b.height / 2 }
    }
    throw new Error(`No visible text ${text}`)
  }, text)
  await page.mouse.move(points.ax, points.ay); await page.mouse.down()
  await page.mouse.move(points.bx, points.by, { steps: 10 }); await page.mouse.up()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text)
}
export async function heldRound(round: SelectionRound) {
  await expect.poll(() => round.error ?? round.held).toBe(true)
  if (round.defaultTarget) expect(round.readText).toBeTruthy()
  else expect(round.references?.[0].selection.map(item => item.kind)).toEqual([round.kind])
}
export async function finishRound(page: Page, round: SelectionRound) {
  round.release()
  const reply = page.getByText(`${round.id} 已返回正式结果。`, { exact: true })
  // The text card may close when a new selection takes focus. Its result still
  // belongs to the original target, independently of the active tab.
  if (round.defaultTarget) await expect(reply).toHaveCount(1)
  else await expect(reply).toBeVisible()
  expect(round.error).toBeUndefined()
  expect(round.returned).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
}
export async function closeSelectionApp(app: ElectronApplication) {
  await app.evaluate(({ app, BrowserWindow }) => { BrowserWindow.getAllWindows().forEach(window => window.destroy()); app.exit(0) }).catch(() => {})
  await app.close().catch(() => {})
}
