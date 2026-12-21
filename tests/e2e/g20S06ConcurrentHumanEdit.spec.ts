import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { closeSelectionApp, openSelectionCard, selectionCardTarget, launchSelectionApp, openSelectionFile, readSelectionDocument,
  selectVisibleText, selectionFixtures, setupSelectionUI } from './helpers/g20SelectionHarness'

const second = '第二段：待生成😀。'
const generated = '第二段：生成前半😀，后续生成并解释。'
const fifth = '第五段：人工原文。'
const humanFifth = '第五段：人工保留。'
const markdown = '# 五段正文\n\n第一段：保持原样。\n\n' + second
  + '\n\n第三段：保持原样。\n\n第四段：保持原样。\n\n' + fifth + '\n'
const frame = (delta: unknown, finish: string | null = null) => 'data: ' + JSON.stringify({
  id: 's06-concurrent-fixture', model: 'fixture-selection', choices: [{ index: 0, delta, finish_reason: finish }],
}) + '\n\n'
function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}
function businessBody(snapshot: DocumentSnapshot) {
  return snapshot.model.source
}

test('S06-T03 Markdown keeps a fifth-paragraph human edit while second-paragraph generation continues', async ({}, info) => {
  test.setTimeout(150_000)
  const fixture = selectionFixtures(), name = 'selection.md'
  const filename = join(fixture.workspace, name)
  writeFileSync(filename, markdown)
  const continueBody = gate(), finishStream = gate()
  const state: { phase: string; requestCount: number; target?: string; receipt?: unknown; errors: string[] } = {
    phase: 'idle', requestCount: 0, errors: [],
  }
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] }))
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error('Unexpected fixture route')
    let raw = ''
    for await (const bytes of request) raw += bytes.toString()
    const data = JSON.parse(raw) as { messages: { role: string; content: string; tool_call_id?: string }[];
      tools: { function: { name: string } }[] }
    state.requestCount++
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (state.requestCount === 1) {
      const target = selectionCardTarget(data.messages)
      if (!target) throw new Error('Missing the frozen paragraph selection')
      state.target = target
      const wire = modelToolWireName('file.write')
      if (!data.tools.some(tool => tool.function.name === wire)) throw new Error('Missing canonical file.write')
      const args = JSON.stringify({ target, mode: 'replace', content: generated }), split = args.indexOf('后续生成')
      if (split < 0) throw new Error('No meaningful second body fragment')
      response.write(frame({ role: 'assistant', tool_calls: [{ index: 0, id: 's06-edit', type: 'function',
        function: { name: wire, arguments: args.slice(0, split) } }] }))
      state.phase = 'first-fragment'
      await continueBody.wait
      response.write(frame({ tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] }))
      state.phase = 'continued'
      await finishStream.wait
      response.write(frame({}, 'tool_calls'))
    } else if (state.requestCount === 2) {
      const tool = data.messages.find(message => message.role === 'tool' && message.tool_call_id === 's06-edit')
      state.receipt = tool ? JSON.parse(tool.content) : null
      if (!state.receipt || (state.receipt as { result?: { status?: string } }).result?.status !== 'applied')
        throw new Error('Generation was not formally applied')
      response.write(frame({ role: 'assistant', content: 'S06 并发编辑完成。' }, 'stop'))
    } else throw new Error('Unexpected extra model request')
    response.end('data: [DONE]\n\n')
  })().catch(error => {
    state.errors.push(String(error))
    if (!response.headersSent) response.writeHead(500)
    response.end()
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  let app: Awaited<ReturnType<typeof launchSelectionApp>> | undefined
  try {
    app = await launchSelectionApp(fixture.directory)
    const page = await app.firstWindow(), pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1'
    await setupSelectionUI(app, page, endpoint, fixture.workspace)
    const document = await openSelectionFile(page, fixture.workspace, name)
    const before = await readSelectionDocument(page, document.documentId)
    const body = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    await selectVisibleText(page, body, second)
    const card = await openSelectionCard(page)
    await card.getByLabel('AI 修改要求', { exact: true }).fill('仅改写第二段，保留其他段落')
    await card.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
    await expect.poll(() => state.phase).toBe('first-fragment')
    const preview = body.locator('[data-edit-preview]')
    await expect(preview).toContainText('第二段：生成前半😀，')
    expect(businessBody(await readSelectionDocument(page, document.documentId))).toEqual(businessBody(before))
    await selectVisibleText(page, body, fifth)
    await page.keyboard.insertText(humanFifth)
    const afterHuman = await expect.poll(async () => readSelectionDocument(page, document.documentId))
      .toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1 })
    void afterHuman
    const human = await readSelectionDocument(page, document.documentId)
    expect(human.model).toMatchObject({ source: markdown.replace(fifth, humanFifth) })
    await expect(preview).toContainText('第二段：生成前半😀，')
    continueBody.release()
    await expect(preview).toContainText(generated)
    expect(businessBody(await readSelectionDocument(page, document.documentId))).toEqual(businessBody(human))
    finishStream.release()
    await expect(page.getByText('S06 并发编辑完成。', { exact: true })).toBeVisible()
    await expect(preview).toHaveCount(0)
    await expect(body).toContainText(generated)
    await expect(body).toContainText(humanFifth)
    const after = await readSelectionDocument(page, document.documentId)
    expect(after.revision).toBe(before.revision + 2)
    expect(after.undoDepth).toBe(before.undoDepth + 2)
    expect(after.model).toMatchObject({ source: markdown.replace(second, generated).replace(fifth, humanFifth) })
    const undo = page.getByRole('region', { name: '教学文档 ' + name, exact: true }).getByRole('button', { name: '撤销', exact: true })
    await undo.click()
    await expect.poll(async () => businessBody(await readSelectionDocument(page, document.documentId))).toEqual(businessBody(human))
    await expect.poll(async () => {
      const snapshot = await readSelectionDocument(page, document.documentId)
      return { undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth }
    }).toEqual({ undoDepth: before.undoDepth + 1, redoDepth: before.redoDepth + 1 })
    await undo.click()
    await expect.poll(async () => businessBody(await readSelectionDocument(page, document.documentId))).toEqual(businessBody(before))
    await expect.poll(async () => {
      const snapshot = await readSelectionDocument(page, document.documentId)
      return { undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth }
    }).toEqual({ undoDepth: before.undoDepth, redoDepth: before.redoDepth + 2 })
    expect(state.receipt).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(state.requestCount).toBe(2)
    expect(state.errors).toEqual([])
    expect(pageErrors).toEqual([])
    const evidence = join(fixture.directory, 's06-t03-markdown.json')
    writeFileSync(evidence, JSON.stringify({ kind: 'Markdown', beforeRevision: before.revision, humanRevision: human.revision,
      finalRevision: after.revision, undoDepth: after.undoDepth, requestCount: state.requestCount,
      target: state.target, receipt: state.receipt, pageErrors }, null, 2))
    await info.attach('S06-T03 Markdown concurrent edit', { path: evidence, contentType: 'application/json' })
  } finally {
    continueBody.release(); finishStream.release()
    if (app) await closeSelectionApp(app)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
