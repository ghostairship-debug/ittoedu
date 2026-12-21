// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const source = '<!doctype html>\r\n<h1>新网页</h1><img src="images/hero.png">\n'
const original = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'))
const resources = { assets: { 'images/hero.png': original }, components: {} }

it('creates a separate untitled HTML document with one undoable edit and reopens the saved source and image', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-draft-'))
  const { host, documents } = createMarkdownTestHost(path.join(root, 'journal'))
  onTestFinished(async () => { await closeTestDocuments(host); await fs.rm(root, { recursive: true, force: true }) })
  const existing = await documents.create({ kind: 'text', source: '<p>人工草稿</p>', resources: { assets: {}, components: {} } }, '未命名.html')
  const changes: string[] = []
  documents.subscribe(event => { if (event.type === 'changed') changes.push(event.snapshot.documentId) })
  const draft = await host.createHtmlDraft(source, resources, 'run', () => true)
  const { documentId, epoch } = draft
  expect(changes).toEqual([documentId])
  expect(draft).toMatchObject({ binding: { kind: 'untitled', suggestedName: expect.stringMatching(/\.html$/) },
    revision: 1, dirty: true, undoDepth: 1, undoHead: { actor: 'agent' } })
  expect(draft.model).toEqual({ kind: 'text', source, resources })
  expect(await documents.read(existing.documentId)).toEqual(existing)
  expect(await fs.readdir(root)).toEqual(['journal'])

  await documents.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
  const empty = await documents.read(documentId)
  expect(empty).toMatchObject({ undoDepth: 0, redoDepth: 1 })
  expect(empty.model).toEqual({ kind: 'text', source: '', resources: { assets: {}, components: {} } })
  await documents.dispatch({ documentId, epoch, baseRevision: empty.revision, operationId: 'redo', actor: 'human', mutation: { type: 'redo' } })
  expect((await documents.read(documentId)).model).toEqual(draft.model)

  const filename = path.join(root, 'page.html')
  expect(await documents.save(documentId, filename)).toMatchObject({ dirty: false })
  await documents.close(documentId)
  const reopened = await documents.open(filename)
  expect(reopened.documentId).not.toBe(documentId)
  expect(reopened.model).toEqual(draft.model)
})

it('discards only its own blank session when cancelled during creation or the source is rejected', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-draft-failure-'))
  const { host, documents } = createMarkdownTestHost(path.join(root, 'journal'))
  onTestFinished(async () => { await closeTestDocuments(host); await fs.rm(root, { recursive: true, force: true }) })
  const existing = await documents.create({ kind: 'text', source: '<p>保留</p>', resources: { assets: {}, components: {} } }, '网页.html')
  await expect(host.createHtmlDraft(source, resources, 'run', () => host.registry.size === 1)).rejects.toThrow('已停止')
  await expect(host.createHtmlDraft('\0', resources, 'run', () => true)).rejects.toThrow('零字节')
  expect(await documents.list()).toEqual([existing])
  expect(await documents.recoverable()).toEqual([])
})
