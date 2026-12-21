import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { selectionCardTarget } from './helpers/g20SelectionHarness'
import { m23Fixture } from './helpers/g20M23Fixtures'
import { configureG20M24Roles, createG20M24Connection } from './helpers/g20M24Harness'
import { chooseM23Workspace, closeM23, launchM23, m23Preview, m23Shot, m23Snapshot, openM23Html, writeM23Evidence } from './helpers/g20M23Harness'

const originalTitle = '可编辑 HTML 课例'
const replacementTitle = 'AI 卡热更新标题'
const frame = (delta: unknown, finish: string) => `data: ${JSON.stringify({ id: 'm23-html-ai-card', model: 'fixture-m23-html', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

async function startModel() {
  const requests: Array<{ toolNames: string[]; target?: string }> = []
  const calls: Array<{ name: string; args: unknown }> = []
  const errors: string[] = []
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fixture-m23-html' }] }))
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error(`Unexpected local model route ${request.method} ${request.url}`)
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>
      tools?: Array<{ function: { name: string } }>
    }
    const target = selectionCardTarget(body.messages)
    const names = body.tools?.map(tool => tool.function.name) ?? []
    requests.push({ toolNames: names, target })
    const result = (id: string) => body.messages.find(message => message.role === 'tool' && message.tool_call_id === `m23:${id}`)?.content
    const send = (name: string, args: unknown, id: string) => {
      calls.push({ name, args })
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.end(frame({ role: 'assistant', tool_calls: [{ index: 0, id: `m23:${id}`, type: 'function', function: {
        name: modelToolWireName(name), arguments: JSON.stringify(args),
      } }] }, 'tool_calls') + 'data: [DONE]\n\n')
    }
    const say = (content: string) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.end(frame({ role: 'assistant', content }, 'stop') + 'data: [DONE]\n\n')
    }
    // The ordinary HTML field card supplies its own scoped text.replace alongside file.read.
    if (!target || target !== requests[0].target) throw new Error('Missing or changed HTML card target')
    if (!result('read')) {
      if (!names.includes(modelToolWireName('file.read'))) throw new Error('Expected file.read for the selected HTML field')
      send('file.read', { target, limit: 100 }, 'read')
    } else if (!result('replace')) {
      const read = JSON.parse(String(result('read')))
      if (read?.kind !== 'read' || read.data?.text !== originalTitle || read.data.truncated) throw new Error('Unexpected title read: ' + JSON.stringify(read))
      if (!names.includes(modelToolWireName('text.replace'))) throw new Error('Expected text.replace for the selected HTML field')
      send('text.replace', { target, content: replacementTitle }, 'replace')
    } else {
      const write = JSON.parse(String(result('replace')))
      if (write?.kind !== 'document-operation' || write.result?.status !== 'applied') throw new Error('Title was not applied: ' + JSON.stringify(write))
      say('标题已修改。')
    }
  })().catch(error => {
    errors.push(error instanceof Error ? error.stack ?? error.message : String(error))
    if (!response.headersSent) response.writeHead(400)
    response.end()
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Local M23 model server did not bind')
  return {
    endpoint: `http://127.0.0.1:${address.port}/v1`, requests, calls, errors,
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) },
  }
}

test('M23-T03 HTML element AI card calls text.replace and hot-updates the active preview', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'M23 HTML AI-card acceptance requires the Windows Electron host.')
  test.setTimeout(240_000)
  const fixture = m23Fixture('light-edit')
  const facts: Record<string, unknown> = { case: 'M23-T03-AI-card', status: 'running' }
  let app: Awaited<ReturnType<typeof launchM23>>['app'] | undefined
  let page: Awaited<ReturnType<typeof launchM23>>['page'] | undefined
  let capture: Awaited<ReturnType<typeof launchM23>>['capture'] | undefined
  let model: Awaited<ReturnType<typeof startModel>> | undefined
  let failure: unknown
  try {
    model = await startModel()
    const launched = await launchM23(fixture); app = launched.app; page = launched.page; capture = launched.capture
    const connectionId = await createG20M24Connection(page, model.endpoint)
    await configureG20M24Roles(page, connectionId, 'fixture-m23-html', null, false)
    await chooseM23Workspace(app, page, fixture.workspace)
    const region = await openM23Html(page, 'light-edit.html')
    const preview = m23Preview(page)
    const pagination = region.getByRole('toolbar', { name: 'HTML 分页', exact: true })
    await expect(pagination.getByRole('button', { name: '编辑', exact: true })).toBeEnabled()
    const navigation = pagination.getByRole('group', { name: '页面导航', exact: true })
    await expect(navigation).toHaveCount(0)
    // Capturing the hidden Electron window submits the preview frame's hit-test surface on Windows.
    await m23Shot(fixture, page, info, 'html-ai-card-before', app)
    await preview.locator('#count-up').click()
    await preview.locator('#count-up').click()
    await expect(preview.locator('#count-value')).toHaveText('计数：2')

    const title = preview.locator('#lesson-title')
    await expect(title).toHaveText(originalTitle)
    await title.dblclick({ position: { x: 48, y: 24 } })
    const toolbar = page.getByRole('toolbar', { name: 'HTML 对象快捷工具条', exact: true })
    await toolbar.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: /^AI 修改：/ }).filter({ visible: true })
    await expect(card).toBeVisible()
    await card.getByRole('checkbox', { name: '仅修改此选区' }).check()
    await card.getByRole('textbox', { name: 'AI 修改要求', exact: true }).fill('把标题改成 AI 卡热更新标题。')
    await card.getByRole('button', { name: '发送', exact: true }).click()
    await expect(card.locator('.element-ai-card__state')).toHaveText('已应用修改', { timeout: 60_000 })
    expect(model.errors).toEqual([])
    const target = model.requests[0]?.target
    expect(target).toBeTruthy()
    expect(model.calls).toEqual([
      { name: 'file.read', args: { target, limit: 100 } },
      { name: 'text.replace', args: { target, content: replacementTitle } },
    ])

    const snapshot = await m23Snapshot(page, fixture.files.lightEdit)
    expect(snapshot?.model.kind).toBe('text')
    const documentId = snapshot!.documentId
    const expected = fixture.sources.lightEdit.replace('<h1 id="lesson-title">可编辑 HTML 课例</h1>', '<h1 id="lesson-title">AI 卡热更新标题</h1>')
    await expect.poll(async () => {
      const current = await page!.evaluate(id => window.desktopAPI.documents!.read(id), documentId)
      return current.model.kind === 'text' ? current.model.source : ''
    }).toBe(expected)
    await expect(title).toHaveText(replacementTitle)
    await expect(preview.locator('#count-value')).toHaveText('计数：2')
    await expect(navigation).toHaveCount(0)
    facts.edit = { tool: 'text.replace', expectedSource: expected, documentRevision: snapshot!.revision, sourceExact: true }
    facts.previewAfterAi = { title: await title.textContent(), counter: await preview.locator('#count-value').textContent(), paginated: false }
    expect(readFileSync(fixture.files.lightEdit, 'utf8')).toBe(fixture.sources.lightEdit)
    expect(capture.pageErrors).toEqual([])
    facts.status = 'passed'
  } catch (error) {
    failure = error; facts.status = 'failed'; throw error
  } finally {
    if (model) facts.model = { endpoint: model.endpoint, requestCount: model.requests.length, requests: model.requests, calls: model.calls, errors: model.errors }
    if (app && page && capture) {
      await m23Shot(fixture, page, info, failure ? 'failure' : 'html-ai-card-result')
      const evidence = await writeM23Evidence(fixture, page, app, capture, facts, failure)
      await info.attach('M23-T03 AI card evidence.json', { path: evidence, contentType: 'application/json' })
      await closeM23(app)
    }
    await model?.close()
  }
})
