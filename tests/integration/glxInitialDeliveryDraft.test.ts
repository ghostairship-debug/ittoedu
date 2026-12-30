// @vitest-environment node
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unknown' } } }

it.each(['undo', 'resume-read', 'resume', 'manual', 'reopen', 'flush', 'shell'])('saves only the first authored GLX delivery (%s)', async mode => {
  const name = '展板.glx', saved = '<main>已交展板</main>', draft = '<main>待定标题</main><footer>教师未发布批注</footer>'
  const blank = '<!doctype html><meta charset="utf-8">'
  const patch = (oldText: string, newText: string) => ({ name: 'file.patch',
    input: { source: 'project', project: target, path: 'index.html', oldText, newText } })
  let documentId = '', target = ''
  const { host, workspaceRoot, runs, events, provider, materials } = await creationWorkspace(async (turn, request) => {
    if (turn === 1) return { name: 'file.write', input: { name, kind: 'glx-v2', mode: 'create', content: '' } }
    if (turn === 2) {
      const receipt = request.messages.findLast(message => message.role === 'tool')!
      const data = JSON.parse(String(receipt.content)).data
      documentId = data.documentId
      target = data.target
      if (mode === 'shell') return { name: 'file.save', input: { target } }
      return patch(blank, saved)
    }
    if (mode === 'shell') return turn === 3 ? patch(blank, saved) : '已生成。'
    if (turn === 3 && mode === 'flush') {
      host.setDocumentInputPreparer(async () => {
        host.setDocumentInputPreparer(undefined)
        await undo()
      })
      return '已完成展板。'
    }
    if (turn === 3 && mode === 'manual') {
      await host.internalAPI.save(documentId)
      return { name: 'file.read', input: { source: 'project', project: target, path: 'index.html' } }
    }
    if (turn === 3) return { name: 'file.save', input: { target } }
    if (turn === 4) {
      if (mode !== 'undo') throw new Error('模型在保存后中断')
      await undo()
    }
    if (turn === 5) return { name: 'file.read', input: { path: name, detail: 'object' } }
    if (turn === 6 && mode !== 'resume-read') {
      const receipt = request.messages.findLast(message => message.role === 'tool')!
      target = JSON.parse(String(receipt.content)).data.target
      return patch('待定标题', '试排标题')
    }
    return '已收到保存回执。'
  }, undefined, false, undefined, true)
  const file = join(workspaceRoot, name)
  const disk = async () => modelToProjectData(await readGlxModel(file)).files['index.html']
  async function undo() {
    const { epoch, revision } = host.registry.get(documentId).readIdentity()
    const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'undo-saved',
      actor: 'human', mutation: { type: 'undo' } })
    expect(result.status).toBe('applied')
  }

  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs, events, provider, materials })
  onTestFinished(() => engine.shutdown())
  const start = await engine.start({ conversationId: 'course', taskId: 'new', documents: [], workspaceRoot,
    permission: 'workspace', selection, instruction: '新建并保存展板，后续试排标题只改草稿。' })
  const first = await engine.wait(start.runId)
  if (mode === 'flush') {
    expect(first.tools.find(t => t.call.name === 'task.delivery')?.result).toMatchObject({ kind: 'error', code: 'save-version-changed' })
    expect(first.status).toBe('partial')
    expect(await disk()).toBe(blank)
    return
  }
  if (mode !== 'manual') expect(first.tools.find(t => t.call.name === 'file.save')?.result)
    .toMatchObject({ kind: 'read', data: { status: 'saved', dirty: false } })
  else expect(await disk()).toBe(saved)
  if (mode === 'shell') {
    expect(first.tools.find(t => t.call.name === 'task.delivery')?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
    expect(await disk()).toBe(saved)
    return
  }
  let final = first
  if (mode !== 'undo') {
    expect(first.status).toBe('partial')
    if (mode === 'reopen') {
      await host.operate({ type: 'close', documentId, discardDirty: false })
      documentId = (await host.open(file)).documentId
    } else await undo()
    const editor = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
    const project = editor.snapshot()
    project.files['index.html'] = draft
    await editor.commit(project, editor.revision)
    const resumed = await engine.resume(first.runId, first.input)
    final = await engine.wait(resumed.runId)
    expect(final.tools.find(t => t.call.name === 'file.read')?.result?.kind).toBe('read')
  }
  expect(final.tools.some(t => t.call.name === 'task.delivery')).toBe(false)
  expect(await disk()).toBe(saved)
  const live = host.registry.get(documentId).read()
  expect(live.dirty).toBe(true)
  const expected = mode === 'undo' ? blank : mode === 'resume-read' ? draft : draft.replace('待定标题', '试排标题')
  expect(modelToProjectData(live.model).files['index.html']).toBe(expected)
})
