// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createAndReviewPage } from '../../src/main/workbench/execution/htmlCreation'
import { pageVerdict } from '../../src/main/workbench/execution/pageDelivery'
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

const artwork = 'data:image/png;base64,' + Buffer.from(original).toString('base64')

async function reviewCreation(content: string, options: {
  illustration?: string; preview?: object; cancelAfterDesktop?: boolean
} = {}) {
  const identity = { documentId: 'cover', epoch: 'open', revision: 1 }
  const controller = new AbortController()
  const calls: string[] = []
  let written = ''
  const outcome = await createAndReviewPage(async (step, call) => {
    calls.push(step)
    if (step === 'write') written = (call.input as { content: string }).content
    if (step === 'desktop' && options.cancelAfterDesktop) controller.abort()
    const data = step === 'art' ? { resources: [{ htmlSource: artwork }] }
      : step === 'write' ? { path: 'index.html', saved: true, identity }
      : { identity, readyState: 'complete', errors: [], ...options.preview }
    return { call, callId: step, result: { kind: 'read' as const, data } }
  }, controller.signal, {
    create: { path: 'index.html', content, illustration: options.illustration }, canGenerate: true,
    current: async path => ({ path, identity, source: written, dirty: false }),
  })
  return { ...outcome, calls, written }
}

const imageAddresses = [
  '<input type="image" src="cw-result:artwork">',
  '<img src="cw-result&#58;artwork">',
]

it.each(imageAddresses)('R2 B03 fails an unresolved image address in %s', async content => {
  const page = await reviewCreation(content)
  expect(page.effectiveDraft?.missing).toEqual(['cw-result:artwork'])
  expect(pageVerdict(page.inspection!).status).toBe('failed')
  expect(page.timing.firstPassedAt).toBeUndefined()
})

it.each(imageAddresses)('R2 B03 generates and embeds the illustration in %s', async content => {
  const page = await reviewCreation(content, { illustration: '封面' })
  expect(page.calls).toEqual(['art', 'write', 'desktop', 'mobile'])
  expect(page.written).toBe(content.replace(/cw-result(:|&#58;)artwork/, artwork))
  expect(page.effectiveDraft).toMatchObject({ missing: [], inlined: true })
  expect(pageVerdict(page.inspection!).status).toBe('passed')
})

it('R2 B03 saves a literal artwork example without generating an image', async () => {
  const content = '<p>cw-result:artwork</p>'
  const page = await reviewCreation(content, { illustration: '封面' })
  expect(page.calls).toEqual(['write', 'desktop', 'mobile'])
  expect(page.written).toBe(content)
  expect(page.effectiveDraft).toMatchObject({ missing: [], inlined: false })
  expect(pageVerdict(page.inspection!).status).toBe('passed')
})

it('R2 N02 marks a directly embedded image as inlined even when the caption quotes its handle', async () => {
  const caption = '<p>cw-result:artwork</p>'
  const page = await reviewCreation(caption + '<img src="cw-result:artwork">', { illustration: '封面' })
  expect(page.written).toBe(caption + '<img src="' + artwork + '">')
  expect(page.effectiveDraft).toMatchObject({ missing: [], inlined: true })
  expect(pageVerdict(page.inspection!).status).toBe('passed')
})

it.each(['observationIssues', 'quickFacts.issues'])('R2 B03 rejects image-load-failed from %s', async field => {
  const issues = [{ kind: 'image-load-failed', target: '封面' }]
  const preview = field === 'observationIssues' ? { observationIssues: issues }
    : { quickFacts: { render: 'captured', readyState: 'complete', issues } }
  const page = await reviewCreation('<img alt="封面" src="data:image/png;base64,AAAA">', { preview })
  expect(page.effectiveDraft?.missing).toContain('封面')
  expect(page.inspection?.missing).toEqual(page.effectiveDraft?.missing)
  expect(pageVerdict(page.inspection!).status).toBe('failed')
  expect(page.timing.firstPreviewAt).toBeUndefined()
  expect(page.timing.firstPassedAt).toBeUndefined()
})

it('R2 B04 retains the desktop preview without passing a creation cancelled before mobile', async () => {
  const page = await reviewCreation('<p>封面</p>', { cancelAfterDesktop: true })
  expect(page.calls).toEqual(['write', 'desktop'])
  expect(page.timing.firstPreviewAt).toEqual(expect.any(Number))
  expect(pageVerdict(page.inspection!).status).toBe('partial')
  expect(page.timing.firstPassedAt).toBeUndefined()
})

it('R2 B03 keeps unrelated observation issues outside image delivery', async () => {
  const page = await reviewCreation('<p>示例</p>', { preview: { observationIssues: [{ kind: 'font-fallback', target: '示例' }] } })
  expect(pageVerdict(page.inspection!).status).toBe('passed')
  expect(page.timing.firstPassedAt).toEqual(expect.any(Number))
})
