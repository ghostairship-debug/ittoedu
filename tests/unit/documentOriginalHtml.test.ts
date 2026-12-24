// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const original = '<button>夜读</button>'

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'document-original-'))
  const host = new DocumentHostService(join(root, 'journal'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  return { host, root }
}

it('保存后仍按本次撤销链读取原文，读取不改变历史，正常关闭重开后不复用', async () => {
  const { host, root } = await fixture()
  const filename = join(root, '夜读.html')
  await fs.writeFile(filename, original)
  const { documentId, epoch } = await host.open(filename)
  const read = { type: 'read-original-html', documentId, epoch }
  const session = host.registry.get(documentId)
  for (const [baseRevision, source] of ['<button>夜读加场</button>', '<button>带信赴约</button>'].entries()) {
    await session.execute({ documentId, epoch, baseRevision, operationId: 'write' + baseRevision, actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  }
  const saved = await host.internalAPI.save(documentId)
  expect(saved.undoDepth).toBe(2)
  expect(await host.operate({ ...read, revision: 2 })).toBe(original)
  expect(await host.operate({ ...read, revision: 1 })).toBeUndefined()
  expect(await host.operate({ ...read, revision: 2, epoch: 'stale' })).toBeUndefined()
  expect(await host.operate({ ...read, revision: 2, path: 'page.html' })).toBeUndefined()
  expect(session.read()).toEqual(saved)
  await host.operate({ type: 'close', documentId })
  const reopened = await host.open(filename)
  expect(await host.operate({ ...read, documentId: reopened.documentId, epoch: reopened.epoch,
    revision: reopened.revision })).toBeUndefined()
})

it('GLX 删除后同路径重建的原件以新建时为准，即使它们分到同一次撤销', async () => {
  const { host, root } = await fixture()
  const filename = join(root, '夜读.glx'), path = 'art/night.html'
  const model = createGlxModel({ title: '夜读', files: { 'index.html': Buffer.from('首页'), [path]: Buffer.from(original) } })
  await fs.writeFile(filename, await createGlxBytes(model))
  const { documentId, epoch } = await host.open(filename)
  const session = host.registry.get(documentId)
  const editor = createGlxProjectSession(session, { actor: 'human', historyGroup: 'one' })
  const read = (name?: string) => host.operate({ type: 'read-original-html', documentId, epoch, revision: editor.revision, path: name })
  const project = editor.snapshot()
  project.files[path] = '<button>带信赴约</button>'
  await editor.commit(project, editor.revision)
  expect(await read(path)).toBe(original)
  expect(await read()).toBeUndefined()
  expect(await read('../night.html')).toBeUndefined()
  expect(await read('.guoling/deck.json')).toBeUndefined()
  delete project.files[path]
  await editor.commit(project, editor.revision)
  project.files[path] = '新网页'
  await editor.commit(project, editor.revision)
  project.files[path] = '新网页修改稿'
  await editor.commit(project, editor.revision)
  expect(session.read().undoDepth).toBe(1)
  expect(await read(path)).toBe('新网页')
})

it('从已有 HTML 新建 GLX 后可用导入时的原文核对后续修改', async () => {
  const { host, root } = await fixture()
  const input = join(root, '风力.html')
  const source = '<!doctype html><meta charset="utf-8"><main><section><h2>天气</h2><p>晴天</p></section>' +
    '<section><h2>风力</h2><p>晴天</p></section></main>'
  await fs.writeFile(input, source)
  const { documentId, epoch } = await importGlxOriginal(host, { path: input }, async path => path)
  const editor = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
  const project = editor.snapshot(), path = project.manifest.entry
  expect(project.files[path]).toBe(source)
  project.files[path] = source.replace('晴天', '多云')
  await editor.commit(project, editor.revision)
  expect(await host.operate({ type: 'read-original-html', documentId, epoch, revision: editor.revision, path })).toBe(source)
})
