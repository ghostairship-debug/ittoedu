import { expect, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { modelToolWireName } from '../../../src/main/workbench/providers/OpenAIChatProvider'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import type { TicketLayout } from './ticketAuthor'
import { showAssistant, snapshot } from './glxDesktopFiles'

const model = 'local-ticket-assistant'
const done = '已按当前稿更新目录，等待你保存。'

// The conversation is sent from the ordinary composer. The only simulated party
// is the loopback model. It learns the page, revision and count from tool replies.
export async function continueTickets(page: Page, file: string, prepare: () => Promise<TicketLayout>) {
  let before: Awaited<ReturnType<typeof snapshot>>
  let prompt = '', book = '', dashboard = '', previousTitle = ''
  let board: ProjectData['canvas']['blocks'][number] | undefined
  let pageId = '', revision = -1, title = '', complete = false, failure = ''
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: model }] }))
    expect(request.url).toBe('/v1/chat/completions')
    expect(request.headers.authorization).toBe('Bearer loopback-test-only')
    let raw = ''
    request.setEncoding('utf8')
    for await (const chunk of request) raw += chunk
    const payload = JSON.parse(raw) as { model: string; tools: { function: { name: string } }[]
      messages: { role: string; content: string; tool_call_id?: string }[] }
    expect(payload.model).toBe(model)
    const send = (delta: object, finish_reason: string) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end('data: ' + JSON.stringify({ id: 'tickets', model,
        choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason }] }) + '\n\ndata: [DONE]\n\n')
    }
    const tool = (id: string, name: string, input: object) => {
      const wire = modelToolWireName(name)
      expect(payload.tools.map(t => t.function.name)).toContain(wire)
      send({ tool_calls: [{ id, index: 0, type: 'function', function: { name: wire, arguments: JSON.stringify(input) } }] }, 'tool_calls')
    }
    const read = (id: string) => {
      const message = payload.messages.find(m => m.role === 'tool' && m.tool_call_id === id)
      if (!message) throw new Error('未收到工具回执 ' + id)
      const receipt = JSON.parse(message.content)
      if (receipt.kind !== 'read') throw new Error(id + ' 未成功，' + message.content.slice(0, 500))
      return receipt.data
    }
    if (complete) return send({ content: done }, 'stop')
    if (!payload.messages.some(m => m.role === 'tool' && m.tool_call_id === 'deck')) {
      expect(payload.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(prompt))).toBe(true)
      return tool('deck', 'file.read', { source: 'project', section: 'deck' })
    }
    if (!pageId) {
      const deck = read('deck')
      pageId = deck.content.pages[0].id
      previousTitle = deck.content.pages[0].title
      revision = deck.revision
      expect(revision).toBe(before.revision)
      return tool('canvas', 'file.read', { source: 'project', section: 'canvas' })
    }
    if (!board) {
      const canvas = read('canvas')
      expect(canvas.revision).toBe(revision)
      const blocks: ProjectData['canvas']['blocks'] = canvas.content.blocks
      const matches = blocks.filter(block => block.path === dashboard)
      expect(matches).toHaveLength(1)
      board = matches[0]
      return tool('sales', 'office.inspect', { path: 'project:' + book })
    }
    if (!title) {
      const sales = read('sales')
      expect(sales).toMatchObject({ documentId: before.documentId, epoch: before.epoch, path: 'project:' + book })
      const sheet = sales.inspection.sheets.find((item: { name: string }) => item.name === '晚场')
      const sold = sheet.cells.find((cell: { cell: string }) => cell.cell === 'A2').value
      expect(typeof sold).toBe('number')
      title = '星河剧场 · 已售 ' + sold + ' 张'
      return tool('rename', 'project.edit', { operationId: 'ticket-title', expectedRevision: revision,
        operations: [{ op: 'page.update', pageId, patch: { title }, showToc: true },
          { op: 'block.move', blockId: board.id, x: board.frame.x + 12, y: board.frame.y }] })
    }
    expect(read('rename')).toMatchObject({ status: 'applied', documentId: before.documentId, epoch: before.epoch,
      beforeRevision: revision, revision: revision + 1, persistence: 'recoverable' })
    complete = true
    send({ content: done }, 'stop')
  })().catch(error => {
    failure ||= String(error)
    response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: failure } }))
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('本地测试服务未启动')
    await page.evaluate(async ({ endpoint, model }) => {
      const settings = window.desktopAPI.executionSettings!
      const { connection } = await settings.saveConnection({ apiKey: 'loopback-test-only', connection: {
        provider: 'fixture', protocol: 'openai-chat', baseURL: endpoint, accountId: 'local', authKind: 'api-key', billing: { kind: 'unknown' },
      } })
      await settings.saveProfile({ expectedRevision: (await settings.read()).profile.revision, roles: {
        conversation: { connectionId: connection.id, model }, vision: null, imageGenerate: null, imageEdit: null,
      } })
    }, { endpoint: 'http://127.0.0.1:' + address.port + '/v1', model })
    // Mount the ordinary assistant with its isolated connection before opening
    // the project. No refresh, reopen or save between the human and tool steps.
    await page.reload()
    const layout = await prepare()
    book = layout.book
    dashboard = layout.dashboard
    prompt = '按当前未保存的工程继续。读取第一页和工程内 ' + book +
      ' 的晚场工作表 A2，把第一页标题改成“星河剧场 · 已售 N 张”，N 用当前票数，打开读者目录，同时把 ' + dashboard + ' 的画布块向右移动 12 像素。不修改原件，不保存。'
    before = await snapshot(page, file)
    expect(before.dirty).toBe(true)
    await showAssistant(page)
    await page.getByLabel('给果铃AI发消息', { exact: true }).fill(prompt)
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const approve = page.getByRole('group', { name: '是否允许' }).getByRole('button', { name: '允许', exact: true })
    await expect.poll(async () => complete || !!failure || await approve.isVisible(), { timeout: 25_000 }).toBe(true)
    if (await approve.isVisible()) await approve.click()
    await expect.poll(() => complete || !!failure).toBe(true)
    expect(failure).toBe('')
    await expect(page.getByText(done, { exact: true })).toBeVisible()
    expect(await snapshot(page, file)).toMatchObject({ documentId: before.documentId, epoch: before.epoch,
      dirty: true, revision: revision + 1, undoDepth: before.undoDepth + 1 })
    if (!board) throw new Error('未读取座位图位置')
    const pageTab = page.locator('.glx-rail-page[aria-current="page"]')
    const block = page.locator('.glx-surface-block[data-block-id="' + board.id + '"]')
    const verify = async (expected: string, x: number) => {
      await expect(pageTab).toHaveAttribute('title', expected)
      await expect.poll(() => block.evaluate(node => parseFloat(getComputedStyle(node).left))).toBeCloseTo(x, 1)
    }
    await verify(title, board.frame.x + 12)
    await page.locator('.glx-actions').getByTitle('撤销', { exact: true }).click()
    await verify(previousTitle, board.frame.x)
    expect(await snapshot(page, file)).toMatchObject({ dirty: true, undoDepth: before.undoDepth })
    await page.locator('.glx-actions').getByTitle('重做', { exact: true }).click()
    await verify(title, board.frame.x + 12)
    return { title, layout }
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
