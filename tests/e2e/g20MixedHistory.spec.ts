import { expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { closeSelectionApp, launchSelectionApp, openSelectionFile, setupSelectionUI } from './helpers/g20SelectionHarness'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'

const root = resolve(__dirname, '../..')
const chunk = (id: string, delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id, model: 'fixture-selection',
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const toolMessages = (payload: any) => payload.messages.filter((message: any) => message.role === 'tool').map((message: any) => JSON.parse(message.content))
const wire = (payload: any, toolName: string) => {
  const name = modelToolWireName(toolName)
  const found = payload.tools.find((tool: any) => tool.function.name === name)
  if (!found) throw new Error(`missing tool: ${toolName}`)
  return found.function.name as string
}
function tools(response: ServerResponse, id: string, calls: Array<{ id: string; name: string; input: unknown }>) {
  response.write(chunk(id, { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: call.id, type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.input) } })) }, 'tool_calls'))
  response.end('data: [DONE]\n\n')
}
function final(response: ServerResponse, id: string, text: string) {
  response.write(chunk(id, { role: 'assistant', content: text }, 'stop'))
  response.end('data: [DONE]\n\n')
}

const web = (title: string) => `<!doctype html><meta charset="utf-8">
<body style="background-image:url(diagram.svg)"><h1>${title}</h1><img alt="现场照片" src="photo.png"></body>`

type Reference = { name: string; target: string; documentId: string; revision: number }

test('S02-T03/S03-T03 real Engine reads two dirty documents and preserves AI-human-AI History plus course resources', async ({}, info) => {
  test.setTimeout(180_000)
  const output = join(process.env.AI_SCRATCH ?? join(root, 'output'), 'g20/b01/mixed-history')
  mkdirSync(output, { recursive: true })
  const directory = mkdtempSync(join(output, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const markdownPath = join(workspace, '双目标教案.md'), coursePath = join(workspace, '双目标课件.glx')
  writeFileSync(markdownPath, '# 磁盘初稿\n')
  writeFileSync(coursePath, await createGlxBytes(createGlxModel({ title: '双目标课件', files: {
    'index.html': Buffer.from(web('磁盘初稿')),
    'photo.png': readFileSync(join(root, 'tests/fixtures/g20M17/local-media.png')),
    'diagram.svg': readFileSync(join(root, 'tests/fixtures/r18CommonTasks/materials/parabola-red.svg')),
  } })))
  const audio = join(workspace, 'voice.wav'), clip = join(workspace, 'motion.webm')
  // Two PCM samples are sufficient for a real WAV imported through the streaming media path.
  writeFileSync(audio, Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==', 'base64'))
  copyFileSync(join(root, 'tests/fixtures/r18CommonTasks/materials/motion.webm'), clip)
  const serverErrors: string[] = []
  let active: { md: Reference; course: Reference }
  const expectedRead = [
    { markdown: '# 未保存准备稿\n\n需要 AI A 同时读取。\n', course: '未保存准备页' },
    { markdown: '# 人工 B\n\nAI A 后的人工改稿。\n', course: '人工 B 课件标题' },
  ]
  const replacement = [
    { markdown: '# AI A\n\n两份未保存文档已共同读取。\n', course: 'AI A 课件标题', final: 'AI A 已应用到两份文档。' },
    { markdown: '# AI C\n\n已读取人工 B 后继续完成。\n', course: 'AI C 课件标题', final: 'AI C 已在人工 B 之后应用。' },
  ]
  let requestNumber = 0
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] }))
        return
      }
      let body = ''; for await (const part of request) body += part.toString()
      const payload = JSON.parse(body); requestNumber += 1
      expect(request.method).toBe('POST'); expect(request.url).toBe('/v1/chat/completions'); expect(payload.model).toBe('fixture-selection')
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const run = requestNumber <= 3 ? 0 : 1, phase = (requestNumber - 1) % 3 + 1, id = `mixed-${run}-${phase}`
      const before = expectedRead[run]!, after = replacement[run]!
      if (phase === 1) {
        const prefix = '本次固定文档与权限（切换界面不改变它们）：'
        const fixed = payload.messages.find((message: any) => typeof message.content === 'string' && message.content.startsWith(prefix))
        const refs = JSON.parse(fixed.content.slice(prefix.length).split('\n')[0]) as Reference[]
        expect(refs).toHaveLength(2)
        active = { md: refs.find(ref => ref.name.endsWith('.md'))!, course: refs.find(ref => ref.name.endsWith('.glx'))! }
        tools(response, id, [
          { id: `${id}-read-md`, name: wire(payload, 'file.read'), input: { target: active.md.target, limit: 500 } },
          { id: `${id}-read-course`, name: wire(payload, 'file.read'), input: { source: 'project', project: active.course.target, path: 'index.html' } },
        ])
      } else if (phase === 2) {
        const [md, course] = toolMessages(payload).slice(-2)
        expect(md).toMatchObject({ kind: 'read', data: { text: before.markdown } })
        expect(course).toMatchObject({ kind: 'read', data: { documentId: active.course.documentId, content: web(before.course),
          revision: active.course.revision, version: expect.any(String) } })
        tools(response, id, [
          { id: `${id}-write-md`, name: wire(payload, 'file.write'), input: { target: active.md.target, mode: 'replace', content: after.markdown } },
          { id: `${id}-write-course`, name: wire(payload, 'file.patch'), input: { source: 'project', project: active.course.target, path: 'index.html',
            expectedVersion: course.data.version, oldText: `<h1>${before.course}</h1>`, newText: `<h1>${after.course}</h1>` } },
        ])
      } else {
        const [md, course] = toolMessages(payload).slice(-2)
        expect(md).toMatchObject({ kind: 'document-operation', result: { documentId: active.md.documentId, status: 'applied' } })
        expect(course).toMatchObject({ kind: 'read', data: { documentId: active.course.documentId, status: 'applied', path: 'index.html' } })
        final(response, id, after.final)
      }
    } catch (error) {
      serverErrors.push(error instanceof Error ? error.stack ?? error.message : String(error))
      if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'text/plain' })
      response.end('fixture provider assertion failed')
    }
  })
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
  const app = await launchSelectionApp(directory)
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15_000)
    const rendererErrors: string[] = []; page.on('pageerror', error => rendererErrors.push(error.message))
    await setupSelectionUI(app, page, endpoint, workspace)
    const tree = page.locator('.lesson-directory-tree')
    await expect(tree.getByRole('button', { name: '双目标教案.md', exact: true })).toBeVisible()
    const prepared = await page.evaluate(async input => {
      const documents = window.desktopAPI.documents!, glx = window.desktopAPI.glx!, execution = window.desktopAPI.execution!
      const markdown = await documents.open(input.markdownPath)
      const opened = await glx({ type: 'open', path: input.coursePath })
      if (opened === 'locked') throw new Error('Unexpected password prompt')
      let course = opened
      for (const path of [input.audio, input.clip]) {
        const next = await glx({ type: 'insert', documentId: course.documentId, epoch: course.epoch,
          baseRevision: course.revision, pageId: 'start', source: { path } })
        if (!next) throw new Error('Media import canceled')
        course = next
      }
      await documents.save(course.documentId)
      const space = await execution.workspace(input.workspace), conversation = space.conversations[0] ?? await execution.createConversation(space.workspace.workspaceId)
      return { workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
        markdownId: markdown.documentId, courseId: course.documentId }
    }, { workspace, markdownPath, coursePath, audio, clip })

    const sendAfterHumanEdit = async (run: 0 | 1, request: string) => {
      const before = expectedRead[run]!, answer = replacement[run]!.final
      await page.evaluate(async input => {
        const documents = window.desktopAPI.documents!, execution = window.desktopAPI.execution!
        const [markdown, course, conversation] = await Promise.all([documents.read(input.markdownId), documents.read(input.courseId),
          execution.conversation(input.workspaceId, input.conversationId)])
        if (!conversation) throw new Error('Conversation missing')
        const changed = await documents.dispatch({ documentId: markdown.documentId, epoch: markdown.epoch, baseRevision: markdown.revision,
          actor: 'human', operationId: crypto.randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: input.markdown } } })
        if (changed.status !== 'applied') throw new Error('Markdown did not change')
        const cw = await window.desktopAPI.glx!({ type: 'source', documentId: course.documentId, epoch: course.epoch,
          baseRevision: course.revision, path: 'index.html', source: input.source })
        const md = await documents.read(markdown.documentId)
        if (!md.dirty || !cw.dirty) throw new Error('Both documents must be dirty')
        await execution.draft({ workspaceId: input.workspaceId, conversationId: input.conversationId, expectedRevision: conversation.revision,
          text: input.request, documents: [md, cw].map(snapshot => ({ documentId: snapshot.documentId, epoch: snapshot.epoch,
            revision: snapshot.revision, pinned: true, writable: [{ kind: 'document' as const }] })), attachments: [] })
      }, { ...prepared, request, markdown: before.markdown, source: web(before.course) })
      await page.reload()
      const composer = page.getByLabel('给果铃AI发消息')
      await expect(composer).toHaveValue(request)
      await expect(page.getByRole('button', { name: '取消固定 双目标教案.md', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '取消固定 双目标课件.glx', exact: true })).toBeVisible()
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await expect.poll(() => serverErrors[0] ?? requestNumber, { timeout: 20_000 }).toBe((run + 1) * 3)
      expect(serverErrors).toEqual([])
      await expect(page.getByText(answer, { exact: true })).toBeVisible()
      await expect.poll(() => page.evaluate(async input => {
        const conversation = await window.desktopAPI.execution!.conversation(input.workspaceId, input.conversationId)
        return conversation?.messages.some(message => message.role === 'assistant' && message.text === input.answer) ?? false
      }, { ...prepared, answer })).toBe(true)
    }
    await sendAfterHumanEdit(0, 'AI A：先读取两份未保存文档，再分别修改正文和课件标题。')
    await sendAfterHumanEdit(1, 'AI C：读取人工 B 的结果后继续修改两份文档。')
    expect(rendererErrors).toEqual([])
    expect(readFileSync(markdownPath, 'utf8')).toBe('# 磁盘初稿\n')
    expect(Buffer.from((await readGlxModel(coursePath)).resources.assets['index.html']!).toString()).toBe(web('磁盘初稿'))

    const history = await page.evaluate(async input => {
      const documents = window.desktopAPI.documents!
      const walk = async (documentId: string, type: 'undo' | 'redo') => {
        const values: string[] = []
        for (let index = 0; index < 3; index++) {
          const snapshot = await documents.read(documentId)
          const result = await documents.dispatch({ documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
            actor: 'human', operationId: crypto.randomUUID(), mutation: { type } })
          if (result.status !== 'applied') throw new Error(type + ' failed')
          const { model } = await documents.read(documentId)
          values.push(model.kind === 'markdown' ? model.source : new TextDecoder().decode(model.resources.assets['index.html']))
        }
        return values
      }
      return { markdown: { undo: await walk(input.markdownId, 'undo'), redo: await walk(input.markdownId, 'redo') },
        course: { undo: await walk(input.courseId, 'undo'), redo: await walk(input.courseId, 'redo') } }
    }, prepared)
    const [initial, human] = expectedRead, [first, finalDraft] = replacement
    const undo = [human!, first!, initial!], redo = [first!, human!, finalDraft!]
    expect(history.markdown.undo).toEqual(undo.map(draft => draft.markdown))
    expect(history.markdown.redo).toEqual(redo.map(draft => draft.markdown))
    expect(history.course.undo).toEqual(undo.map(draft => web(draft.course)))
    expect(history.course.redo).toEqual(redo.map(draft => web(draft.course)))

    await page.evaluate(async input => {
      const documents = window.desktopAPI.documents!
      await documents.save(input.markdownId); await documents.save(input.courseId)
      await documents.close(input.markdownId); await documents.close(input.courseId)
    }, prepared)
    expect(readFileSync(markdownPath, 'utf8')).toBe(finalDraft!.markdown)
    const archive = await readGlxModel(coursePath)
    const { assets, glx } = archive.resources
    for (const path of ['photo.png', 'diagram.svg']) expect(assets[path]!.byteLength).toBeGreaterThan(0)
    for (const path of ['media/voice.wav', 'media/motion.webm']) expect(glx!.media[path]!.size).toBeGreaterThan(0)
    expect(Buffer.from(assets['index.html']!).toString()).toBe(web(finalDraft!.course))
    const canvas = JSON.parse(Buffer.from(assets['.guoling/canvas.json']!).toString())
    expect(canvas.blocks.map((block: { path: string }) => block.path).sort()).toEqual(['media/motion.webm', 'media/voice.wav'])

    const md = await openSelectionFile(page, workspace, '双目标教案.md')
    expect(md).toMatchObject({ dirty: false, model: { kind: 'markdown', source: finalDraft!.markdown } })
    const editor = page.getByRole('region', { name: '教学文档 双目标教案.md', exact: true })
    await editor.getByRole('button', { name: '源码', exact: true }).click()
    await expect(editor.getByRole('textbox', { name: '正文源文编辑' })).toContainText('AI C')
    const course = await openSelectionFile(page, workspace, '双目标课件.glx')
    expect(course).toMatchObject({ dirty: false, model: { kind: 'text' } })
    const frame = page.frameLocator('.glx-workspace[data-active="true"] .glx-surface-page iframe.glx-frame').first()
    await expect(frame.locator('h1')).toHaveText(finalDraft!.course)
    await expect.poll(() => frame.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await page.screenshot({ path: join(directory, 'reopened-ai-human-ai.png'), fullPage: true })
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ provider: 'fixture-controlled-http', model: 'fixture-selection',
      requests: requestNumber, history, media: Object.keys(glx!.media), rendererErrors, serverErrors }, null, 2))
    await info.attach('mixed-history-evidence', { path: join(directory, 'evidence.json'), contentType: 'application/json' })
    await info.attach('reopened-ui', { path: join(directory, 'reopened-ai-human-ai.png'), contentType: 'image/png' })
  } catch (error) {
    const page = app.windows()[0]
    if (page) await page.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined)
    writeFileSync(join(directory, 'failure.json'), JSON.stringify({ requests: requestNumber, serverErrors }, null, 2))
    throw error
  } finally {
    await closeSelectionApp(app)
    server.closeAllConnections(); await new Promise<void>(resolveClose => server.close(() => resolveClose()))
  }
})
