// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { prepareDirectHtml } from '../../src/main/workbench/execution/directHtml'
import { slicePageFault } from '../../src/main/workbench/execution/pageFaultSlicer'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../src/shared/workbench/executionEvents'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
}

it('includes all 6 direct patch edits in the workflow receipt without dropping #5 and #6', async () => {
  const initial = '<!doctype html><meta charset="utf-8"><body>'
    + [1, 2, 3, 4, 5, 6].map(n => `<p id="p${n}">OLD_${n}</p>`).join('\n')
    + '</body>'
  const { host, send, workspaceRoot, requests } = await creationWorkspace(turn => turn === 1
    ? {
      name: 'write',
      input: {
        body: [1, 2, 3, 4, 5, 6].map(n => ({ old: `OLD_${n}`, text: `NEW_VALUE_${n}` })),
        finish: true,
      },
    }
    : '六处修改已全部完成。', undefined, true, preview, true)
  const file = join(workspaceRoot, 'index.html')
  await writeFile(file, initial)
  const { documentId, epoch, revision } = await host.open(file)
  const run = await send('一次修改六处。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(run.status).toBe('completed')
  expect(requests).toHaveLength(2)
  const receipt = requests[1].messages.map(m => m.content).join('\n')
  expect(receipt).toContain('局改 6 处。')
  expect(receipt).toContain('已应用的替换内容节选')
  for (const n of [1, 2, 3, 4, 5, 6]) {
    expect(receipt).toContain(`NEW_VALUE_${n}`)
  }
  expect(receipt).not.toContain('另省略')
})

it('reports effective post-edit locations for disk produce edits without leaking raw worker text', async () => {
  const initial = '<!doctype html><meta charset="utf-8"><body><p>A 1</p><p>B 2</p></body>'
  const { send, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'index.html' } }
    if (turn === 2) return JSON.stringify([
      { old: 'A 1', text: 'WORKER_SECRET_ONE' },
      { old: 'B 2', text: 'WORKER_SECRET_TWO' },
    ])
    return '已委托修改完成。'
  }, undefined, true, preview)
  const file = join(workspaceRoot, 'index.html')
  await writeFile(file, initial)
  const run = await send('委托修改两处。')
  expect(run.status).toBe('completed')
  const finalText = await readFile(file, 'utf8')
  expect(finalText.slice(46, 63)).toBe('WORKER_SECRET_ONE')
  expect(finalText.slice(70, 87)).toBe('WORKER_SECRET_TWO')
  const reviewSystem = String(requests[2].messages[0]?.content ?? '')
  expect(reviewSystem).toContain('前序写入已执行')
  expect(reviewSystem).toContain('不要重复调用写入工具')
  const toolNames = (requests[2].tools ?? []).map(t => t.name)
  expect(toolNames).toContain('read')
  expect(toolNames).toContain('write')
  const receipt = requests[2].messages.map(m => m.content).join('\n')
  expect(receipt).toContain('已修改位置')
  expect(receipt).toContain('index.html')
  expect(receipt).toContain('2 处')
  expect(receipt).toContain('第1行(46–63)')
  expect(receipt).toContain('第1行(70–87)')
  expect(receipt).not.toContain('WORKER_SECRET_ONE')
  expect(receipt).not.toContain('WORKER_SECRET_TWO')
})

it('reports effective post-edit line and offset locations for opened multi-line produce edits without leaking raw worker text', async () => {
  const initial = '<!doctype html>\n<meta charset="utf-8">\n<body>\n<p>FIRST_OLD</p>\n<p>SECOND_OLD</p>\n</body>'
  const { host, send, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'page.html' } }
    if (turn === 2) return JSON.stringify([
      { old: 'FIRST_OLD', text: 'OPENED_SECRET_ONE_LONGER' },
      { old: 'SECOND_OLD', text: 'OPENED_SECRET_TWO' },
    ])
    return '已委托修改打开的网页。'
  }, undefined, true, preview, true)
  const file = join(workspaceRoot, 'page.html')
  await writeFile(file, initial)
  const { documentId, epoch, revision } = await host.open(file)
  const run = await send('委托修改打开的网页两处。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(run.status).toBe('completed')
  const finalText = (host.registry.get(documentId).read().model as { source: string }).source
  const firstFrom = finalText.indexOf('OPENED_SECRET_ONE_LONGER')
  const firstTo = firstFrom + 'OPENED_SECRET_ONE_LONGER'.length
  const secondFrom = finalText.indexOf('OPENED_SECRET_TWO')
  const secondTo = secondFrom + 'OPENED_SECRET_TWO'.length
  const receipt = requests[2].messages.map(m => m.content).join('\n')
  expect(receipt).toContain('已修改位置')
  expect(receipt).toContain(`第4行(${firstFrom}–${firstTo})`)
  expect(receipt).toContain(`第5行(${secondFrom}–${secondTo})`)
  expect(receipt).not.toContain('OPENED_SECRET_ONE_LONGER')
  expect(receipt).not.toContain('OPENED_SECRET_TWO')
})

it('does not misreport a subsequent human syntax error introduced after a valid edit, and reports unsaved open-doc syntax errors', async () => {
  const valid = '<!doctype html><meta charset="utf-8"><script>const ok = 1;</script><p>OLD</p>'
  const laterBroken = '<!doctype html><meta charset="utf-8"><script>const broken = (;</script><p>NEW</p>'
  let docId = ''
  const afterValid = await creationWorkspace(
    turn => turn === 1 ? { name: 'write', input: { body: [{ old: 'OLD', text: 'NEW' }], finish: true } } : '已保存。',
    async (engine, _runId, _path) => {
      // Simulate human edit introducing syntax error after batch saved valid revision.
      void engine
      const cur = afterValid.host.registry.get(docId).read()
      await afterValid.host.internalAPI.dispatch({
        actor: 'human', operationId: randomUUID(), documentId: docId, epoch: cur.epoch, baseRevision: cur.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: laterBroken } },
      })
    },
    true, preview, true,
  )
  const validFile = join(afterValid.workspaceRoot, 'later.html')
  await writeFile(validFile, valid)
  const openedValid = await afterValid.host.open(validFile)
  docId = openedValid.documentId
  // Inject the human edit right after the write tool commits by replacing the file on disk after open patch would not happen;
  // use direct human edit inside the file.save hook by wrapping saveWithFact on host.
  const origSave = afterValid.host.saveWithFact.bind(afterValid.host)
  afterValid.host.saveWithFact = async (...args) => {
    const res = await origSave(...args)
    const cur = afterValid.host.registry.get(docId).read()
    await afterValid.host.internalAPI.dispatch({
      actor: 'human', operationId: randomUUID(), documentId: docId, epoch: cur.epoch, baseRevision: cur.revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: laterBroken } },
    })
    return res
  }
  const runValid = await afterValid.send('把 OLD 改为 NEW。', [], [{ documentId: openedValid.documentId, epoch: openedValid.epoch, revision: openedValid.revision, writable: [{ kind: 'document' }] }])
  expect(runValid.status).toBe('completed')
  expect(afterValid.requests[1].messages.map(m => m.content).join('\n')).not.toContain('脚本语法错误')

  // Unsaved open-doc edit introducing a syntax error (no file.save available) MUST be reported against the committed revision.
  const unsaved = await creationWorkspace(
    turn => {
      if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'unsaved.html' } }
      if (turn === 2) return JSON.stringify([{ old: 'const ok = 1;', text: 'const ok = (;' }])
      return '已检测到语法错误。'
    },
    undefined, true, preview, false,
  )
  const unsavedFile = join(unsaved.workspaceRoot, 'unsaved.html')
  await writeFile(unsavedFile, valid)
  const openedUnsaved = await unsaved.host.open(unsavedFile)
  const runUnsaved = await unsaved.send('修改脚本。', [], [{ documentId: openedUnsaved.documentId, epoch: openedUnsaved.epoch, revision: openedUnsaved.revision, writable: [{ kind: 'document' }] }])
  expect(runUnsaved.status).toBe('partial')
  expect(unsaved.host.registry.get(openedUnsaved.documentId).read().dirty).toBe(true)
  expect(unsaved.requests[2].messages.map(m => m.content).join('\n')).toContain('脚本语法错误（仅供定位，已保留原件）')
})

it('keeps the unsaved draft status and reports syntax errors once without changing completion on recovery', async () => {
  const broken = '<!doctype html><script>const bad = (;</script><p>hi</p>'
  const dir = await mkdtemp(join(tmpdir(), 'direct-syntax-'))
  const host = new DocumentHostService(join(dir, 'docs'))
  const runs = new ExecutionRunStore(join(dir, 'runs'))
  const events = new ExecutionEventStore({ directory: join(dir, 'events') })
  const selection: ModelSelection = {
    model: 'fixture',
    connection: {
      id: 'test', revision: 1, provider: 'fixture', protocol: 'openai-chat',
      baseURL: 'https://fixture.invalid', accountId: 'fixture',
      auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' },
    },
  }
  const engine = new ExecutionEngine({
    registry: host.registry, gateway: host.tools, runs, events,
    createHtmlDraft: host.createHtmlDraft.bind(host),
    provider: {
      async *stream(request) {
        yield {
          type: 'response.completed', requestId: request.requestId, sequence: 1,
          responseId: request.requestId, actualModel: selection.model, finishReason: 'stop',
          nativeResponse: {}, toolCalls: [],
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20, raw: {} },
          assistant: { role: 'assistant', content: broken },
        }
      },
    },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    for (const { documentId } of host.registry.list()) await host.operate({ type: 'close', documentId, discardDirty: true })
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const start = await engine.start({
    conversationId: 'chat-direct', taskId: 'direct-syntax', instruction: '生成一个网页。',
    selection, permission: 'workspace', directOutput: 'html', documents: [],
  })
  const run = await engine.wait(start.runId)
  expect(run.status).toBe('completed')
  const page = await events.readPage({ conversationId: 'chat-direct', limit: 200 })
  const commit = page.events.findLast(ev => ev.itemId === HTML_DRAFT_COMMIT_ITEM_ID && ev.type === 'document.commit')
  expect(commit).toBeDefined()
  const text = String(commit!.data.text ?? '')
  expect(text).toMatch(/^可继续编辑，尚未保存。/)
  expect(text.match(/脚本语法错误/g) ?? []).toHaveLength(1)

  // The draft commit was published before the terminal run checkpoint.
  await runs.save({ ...run, status: 'running', version: run.version + 1 })
  const [recovered] = await engine.recover(run.runId)
  expect(recovered?.status).toBe(run.status)

  // A second interruption can happen after the document operation but before the event exists.
  const runId = randomUUID()
  await runs.save({ ...run, runId, status: 'running', version: 1 })
  const draft = await host.createHtmlDraft(broken, { assets: {}, components: {} }, runId, () => true)
  const [restored] = await engine.recover(runId)
  expect(restored?.status).toBe('completed')
  const rebuilt = (await events.readPage({ conversationId: 'chat-direct', limit: 200 })).events
    .filter(ev => ev.runId === runId && ev.type === 'document.commit')
  expect(rebuilt.map(ev => ev.data)).toEqual([expect.objectContaining({ documentId: draft.documentId, text })])
})

it('surfaces script-parse errors in prepareDirectHtml without blocking valid or broken drafts', async () => {
  const valid = await prepareDirectHtml('<!doctype html><script>const x = 1 + 2;</script>', [], undefined)
  expect(valid.syntaxErrors).toBeUndefined()
  const broken = await prepareDirectHtml('<!doctype html><script>function oops( { return 1</script>', [], undefined)
  expect(broken.syntaxErrors?.length).toBeGreaterThan(0)
  expect(broken.source).toContain('function oops(')
})

it('surfaces syntax errors in the saved HTML workflow receipt without blocking save, and stays quiet on valid files', async () => {
  const validHtml = '<!doctype html><meta charset="utf-8"><script>const ok = 1;</script><p>hi</p>'
  const okRun = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { to: 'good.html', body: validHtml, finish: true } }
    : '已保存。', undefined, true, preview, true)
  const okRes = await okRun.send('创建 good.html')
  expect(okRes.status).toBe('completed')
  expect(okRun.requests[1].messages.map(m => m.content).join('\n')).not.toContain('脚本语法错误')

  const badHtml = '<!doctype html><meta charset="utf-8"><script>const bad = (;</script><p>hi</p>'
  const badRun = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { to: 'bad.html', body: badHtml, finish: true } }
    : '已保存，检测到语法错误。', undefined, true, preview, true)
  const badRes = await badRun.send('创建 bad.html')
  expect(badRes.status).toBe('completed')
  expect(badRun.requests).toHaveLength(2) // zero extra model calls
  expect(await readFile(join(badRun.workspaceRoot, 'bad.html'), 'utf8')).toBe(badHtml)
  expect(badRun.requests[1].messages.map(m => m.content).join('\n')).toContain('脚本语法错误（仅供定位，已保留原件）')
})

it('slices a bounded line-context Candidate with valid UTF-16 offsets on SyntaxError', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `const line_${i + 1} = ${i + 1};`)
  lines[21] = 'const broken = (;'
  const source = `<!doctype html><body><script>\n${lines.join('\n')}\n</script></body>`
  const errorLine = 23 // 1-based line inside source where broken script sits
  const identity = { documentId: 'doc-syntax', epoch: 'e1', revision: 1 }
  const slice = slicePageFault({
    page: { path: 'index.html', identity },
    source,
    observations: [{
      kind: 'read',
      data: {
        identity, readyState: 'complete', currentUrl: 'file:///index.html',
        errors: [{ level: 'error', message: "Uncaught SyntaxError: Unexpected token ';'", sourceLine: errorLine, source: 'file:///index.html' }],
      },
    }],
  })
  const syntaxCandidate = slice.scripts.find(c => c.runtime === 'syntax')
  expect(syntaxCandidate).toBeDefined()
  expect(syntaxCandidate!.basis).toBe('syntax-error-context')
  expect(syntaxCandidate!.startLine).toBeLessThanOrEqual(errorLine)
  expect(syntaxCandidate!.endLine).toBeGreaterThanOrEqual(errorLine)
  expect(syntaxCandidate!.text).toBe(source.slice(syntaxCandidate!.startOffset, syntaxCandidate!.endOffset))
  expect(syntaxCandidate!.text).toContain('const broken = (;')
})
