// @vitest-environment node
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([
  ['create', 'unchanged'], ['create', 'new entry'], ['create', 'new script'], ['create', 'script draft'],
  ['edit', 'unchanged'], ['edit', 'new script'], ['edit', 'discarded draft'],
])('settles a reopened lesson export from the saved sources (%s, %s)', async (action, mode) => {
  const page = '<!doctype html><h1>河谷</h1><script src="app.js"></script>'
  const script = 'document.title="水位六米"'
  const { host, workspaceRoot, send, runs, events, provider, materials } = await creationWorkspace(async (turn, request) => {
    if (turn === 1) return { name: 'produce', input: { action, project: true, to: 'index.html', offline: 'show.html' } }
    if (turn === 2) return action === 'edit' ? '<<<patch index.html>>>\n[{"old":"旧标题","text":"河谷"}]'
      : '<<<file app.js>>>\n' + script + '\n<<<file index.html>>>\n' + page
    if (turn === 4) return { name: 'file.read', input: { path: 'index.html', detail: 'object' } }
    if (turn === 5 && request.tools?.some(t => t.name === 'document.export'))
      return { name: 'document.export', input: { format: 'html-offline', destination: 'show.html' } }
    if (turn === 6 && mode === 'discarded draft')
      await host.operate({ type: 'close', documentId: host.registry.findOpenFile(data)!.documentId, discardDirty: true })
    return '收到。'
  }, undefined, true, undefined, true)
  const target = join(workspaceRoot, 'show.html'), entry = join(workspaceRoot, 'index.html'), data = join(workspaceRoot, 'app.js')
  await mkdir(target)
  if (action === 'edit') {
    await writeFile(entry, page.replace('河谷', '旧标题'))
    await writeFile(data, script)
  }
  const previous = await send('交付河谷课件的分件和独立页 show.html，临时冲突解除后在原位置补交。')
  expect(previous.status).toBe('partial')
  const refused = previous.tools.find(t => t.call.name === 'document.export')
  expect(refused?.result).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  await rename(target, join(workspaceRoot, 'moved'))
  await host.operate({ type: 'close', documentId: refused!.hostExpectedDocument!.documentId, discardDirty: false })
  if (mode === 'new entry') await writeFile(entry, page.replace('河谷', '山坡'))
  if (mode === 'new script') await writeFile(data, script.replace('六米', '七米'))
  const reopened = await host.open(entry)
  const draft = mode === 'script draft' || mode === 'discarded draft'
  if (draft) {
    const { documentId, epoch, revision } = await host.open(data)
    await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: script.replace('六米', '八米') } } })
  }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs, events, provider, materials, creationCoordination: true })
  try {
    const start = await engine.resume(previous.runId, previous.input)
    const run = await engine.wait(start.runId)
    expect(run.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({
      kind: 'read', data: { status: 'written', documentId: reopened.documentId, path: target },
    })
    const html = await readFile(target, 'utf8')
    expect(html).toContain(mode === 'new entry' ? '山坡' : '河谷')
    expect(html).toContain(mode === 'new script' ? '水位七米' : draft ? '水位八米' : '水位六米')
    if (mode === 'script draft') expect(host.registry.findOpenFile(data)?.readIdentity().dirty).toBe(true)
    if (mode === 'discarded draft') expect(host.registry.findOpenFile(data)).toBeUndefined()
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe(mode === 'unchanged' ? 'completed' : 'partial')
    if (mode !== 'unchanged') expect(run.remainingGoal?.join(' ')).toContain('导出 show.html')
  } finally { await engine.shutdown() }
})
