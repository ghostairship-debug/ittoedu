// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

it('continues a reopened HTML preview in author source and keeps raw object and edit ranges', async () => {
  const page = '<!doctype html><html><head></head><body><h1 data-cw-author-key="title">雨天</h1><p>请带伞。</p></body></html>'
  const raw = patchHtmlAuthoringRecords(page, {
    title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'title' } }], textIndex: 0, baseline: '雨天' },
      overrides: { text: '小雨' } },
  })
  const root = await mkdtemp(join(tmpdir(), 'html-author-read-')), path = join(root, '雨天.html')
  const host = new DocumentHostService(join(root, 'journal')), runId = 'reopen'
  const gateway = host.tools
  try {
    await writeFile(path, raw)
    const { documentId } = await host.open(path)
    await gateway.beginRun({ runId, actor: 'agent', documents: [] })
    const { target, source } = await gateway.completeOpenedDocument(runId, { documentId, writable: true }, { sourcePreviewChars: 72 })
    const authoring = { rawLength: raw.length, edits: [{ baseline: '雨天', text: '小雨' }] }
    expect(source).toMatchObject({ content: page.slice(0, 72), authoring, truncated: true, nextCursor: expect.any(String) })
    expect(await gateway.execute(runId, 'rest', { name: 'read', input: { target, detail: 'semantic', cursor: source!.nextCursor } }))
      .toMatchObject({ kind: 'read', data: { text: page.slice(72), total: page.length, offset: 72, truncated: false } })
    expect(await gateway.execute(runId, 'default', { name: 'read', input: { target } }))
      .toMatchObject({ kind: 'read', data: { text: page, authoring, truncated: false } })
    expect(await gateway.execute(runId, 'raw', { name: 'read', input: { target, detail: 'object', limit: 1 } }))
      .toMatchObject({ kind: 'read', data: { text: raw.slice(0, 100), total: raw.length } })
    expect(await gateway.previewTarget(runId, source!.writableTarget!, 100))
      .toMatchObject({ kind: 'markdown-range', text: raw.slice(0, 100), total: raw.length })
  } finally {
    await gateway.stop(runId)
    await rm(root, { recursive: true, force: true })
  }
})
