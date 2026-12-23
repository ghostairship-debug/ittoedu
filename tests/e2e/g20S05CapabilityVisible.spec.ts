import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { join } from 'node:path'
import sharp from 'sharp'
import { configureSelectionModel } from './helpers/g20SelectionHarness'
import { filesFixture, withFiles } from './helpers/glxDesktopFiles'

type Part = { type: string; text?: string; image_url?: { url: string } }
type Request = { model: string; messages: { role: string; content: string | Part[] }[] }

test('S05-T05 首页允许能力未知的连接直接发送图片，附图前后没有额外模型探测', async ({}, info) => {
  test.setTimeout(120_000)
  const fixture = filesFixture(info)
  const image = join(fixture.workspace, '候鸟.png')
  await sharp({ create: { width: 24, height: 18, channels: 4, background: '#4477bb' } }).png().toFile(image)
  const posts: Request[] = []
  const reply = '本轮收到一张图片。'
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] }))
      return
    }
    if (request.method !== 'POST') { response.writeHead(404).end(); return }
    let body = ''
    request.setEncoding('utf8')
    for await (const chunk of request) body += chunk
    posts.push(JSON.parse(body))
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify({ id: 'local', model: 'fixture-selection',
      choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('本地接收端未启动')
  const endpoint = 'http://127.0.0.1:' + address.port + '/v1'
  try {
    await withFiles(fixture, async ({ app, page }) => {
      await configureSelectionModel(page, endpoint)
      const settings = () => page.evaluate(() => window.desktopAPI.executionSettings!.read())
      const before = await settings()
      const selection = before.profile.roles.conversation!
      expect(before.connections.find(c => c.connection.id === selection.connectionId)?.connection)
        .toMatchObject({ provider: 'fixture-selection', baseURL: endpoint, capabilities: { vision: 'unknown' } })
      const assistant = page.getByRole('region', { name: '创作助手', exact: true })
      const input = assistant.getByRole('textbox', { name: '给果铃AI发消息' })
      const question = '请描述这张图片的颜色和形状'
      await input.fill(question)
      await expect(assistant.getByRole('button', { name: '选区', exact: true })).toHaveCount(0)
      await page.keyboard.press('Control+Shift+x')
      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      }, image)
      await assistant.getByRole('button', { name: '添加参考资料', exact: true }).click()
      await page.getByRole('menuitem', { name: '添加附件（图片或文档）', exact: true }).click()
      await expect(assistant.getByRole('button', { name: '移除附件 候鸟.png' })).toBeVisible()
      const thumbnail = assistant.getByRole('img', { name: '候鸟.png缩略图' })
      await expect(thumbnail).toBeVisible()
      await thumbnail.evaluate((img: HTMLImageElement) => img.decode())
      await expect(input).toHaveValue(question)
      await expect(assistant.getByText(/收图能力待确认|尚未确认支持图片|请先在工作台打开文件/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('home-with-image.png') })
      expect(posts).toHaveLength(0)
      await assistant.getByRole('button', { name: '发送', exact: true }).click()
      await expect(assistant.getByText(reply, { exact: true })).toBeVisible()
      expect(posts).toHaveLength(1)
      expect(posts[0].model).toBe(selection.model)
      const content = posts[0].messages.filter(m => m.role === 'user').flatMap(m =>
        typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content)
      expect(content.some(part => part.text?.includes(question))).toBe(true)
      const images = content.filter(part => part.type === 'image_url')
      expect(images).toHaveLength(1)
      const received = Buffer.from(images[0].image_url!.url.split(',')[1], 'base64')
      expect(await sharp(received).metadata()).toMatchObject({ format: 'png', width: 24, height: 18 })
      const after = await settings()
      expect(after.profile.roles.conversation).toEqual(selection)
      expect(after.profile.roles.vision).toEqual(before.profile.roles.vision)
      await page.screenshot({ path: info.outputPath('home-image-reply.png') })
    })
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
