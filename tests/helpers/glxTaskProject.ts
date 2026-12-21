import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { ToolTarget } from '../../src/shared/workbench/tools'

export const firstPage = 'pages/start.html'
export const otherPage = 'pages/other.html'
export const opening = '<link rel="stylesheet" href="theme.css"><script type="module" src="app.js"></script><p>开场</p>'
export function taskModel(width = 800, id = 'start', extra: Record<string, Uint8Array> = {}) {
  return createGlxModel({ title: '页面任务', entry: firstPage, files: {
    [firstPage]: Buffer.from(opening), [otherPage]: Buffer.from('<script src="secret.js"></script><p>旁页私稿</p>'),
    'pages/secret.js': Buffer.from('const privateDraft = "手改"'),
    'pages/theme.css': Buffer.from('p { color: teal }'),
    'pages/app.js': Buffer.from("import './lib.js'"),
    'pages/lib.js': Buffer.from('export const count = 1'),
    'card.html': Buffer.from('<strong>卡片</strong>'),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages: [
      { id, title: '开场', path: firstPage, width, height: 600 },
      { id: 'other', title: '旁页', path: otherPage, width: 1280, height: 720 },
    ], toc: [{ pageIds: [id, 'other'] }] })),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [
      { id: 'card', pageId: id, path: 'card.html', frame: { x: 10, y: 20, w: 150, h: 80, z: 1 } },
    ], cameras: [], states: [] })), ...extra,
  } })
}

export async function openTaskProject(writable: ToolTarget[] = [{ kind: 'document' }]) {
  const root = await mkdtemp(join(tmpdir(), 'glx-task-'))
  const host = new DocumentHostService(root)
  const { documentId, epoch } = await host.createGlx(taskModel())
  const session = host.registry.get(documentId), tools = host.tools, run = randomUUID()
  await tools.beginRun({ runId: run, actor: 'agent', documents: [{ documentId, writable }] })
  async function humanEdit(files: Record<string, Uint8Array>) {
    const { revision, model } = session.read()
    if (model.kind !== 'text') throw new Error('需要 GLX 工程')
    const resources = { ...model.resources, assets: { ...model.resources.assets, ...files } }
    expect(await session.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(), baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: model.source, resources } } }))
      .toMatchObject({ status: 'applied' })
  }
  return { run, tools, session, documentId, epoch, humanEdit, close: async () => {
    await tools.stop(run)
    await host.registry.close(documentId, { discardDirty: true })
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  } }
}
