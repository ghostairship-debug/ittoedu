// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { buildToc } from '../../src/core/v2/guolingProject'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const limit = 128
const html = `<main><h1>LOCAL BODY</h1><p>${'Only this selected program body. '.repeat(24)}</p></main><script type="module" src="./main.js"></script>`
const source = `document.querySelector('main').dataset.label='LOCAL SOURCE';\n${'// This source belongs only to the selected program.\n'.repeat(12)}`
const entry = 'selected/index.html', script = 'selected/main.js'

function modelWithPages(count: number) {
  const model = createGlxModel({ title: 'Selected program', entry, files: {
    [entry]: Buffer.from(html), [script]: Buffer.from(source),
  } })
  const project = modelToProjectData(model)
  for (let i = 1; i < count; i++) {
    const id = 'unrelated-' + i, path = 'other/' + id + '.html'
    project.files[path] = '<main>UNRELATED_BODY_' + i + '</main>'
    project.deck.pages.push({ id, title: 'UNRELATED_ROOT_' + i, path, width: 1280, height: 720 })
  }
  project.deck.toc = buildToc(project.deck.pages)
  return projectDataToGlxModel(project, model)
}

it('keeps paged HTML and module reads local to a selected source directory in both 1-page and 500-page GLX projects', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-local-read-scale-'))
  const facts = []
  try {
    for (const rootCount of [1, 500]) {
      const host = new DocumentHostService(path.join(directory, String(rootCount)))
      const { documentId, revision } = await host.createGlx(modelWithPages(rootCount))
      const session = host.registry.get(documentId)
      expect(modelToProjectData(session.read().model).deck.pages).toHaveLength(rootCount)
      await host.tools.beginRun({ runId: 'read', actor: 'agent', documents: [{ documentId, writable: [] }] })
      try {
        const location = { source: 'project', project: documentId }
        async function read(path: string, text: string) {
          const result = await host.tools.execute('read', path, { name: 'file.read', input: { ...location, path, limit } })
          expect(result).toMatchObject({ kind: 'read', data: { documentId, path, content: text.slice(0, limit),
            total: text.length, nextOffset: limit, hasMore: true } })
          expect(JSON.stringify(result)).not.toMatch(/UNRELATED_ROOT_|UNRELATED_BODY_|other\/unrelated/)
          if (result.kind !== 'read') throw new Error('Missing source')
          const { content, nextOffset, total, version } = result.data as { content: string; nextOffset: number; total: number; version: string }
          const continuation = await host.tools.execute('read', 'continue-' + path, {
            name: 'file.read', input: { ...location, path, version, offset: nextOffset, limit },
          })
          expect(continuation).toMatchObject({ kind: 'read', data: { path, content: text.slice(limit, 2 * limit), nextOffset: 2 * limit } })
          return { path, characters: content.length, total, nextOffset }
        }
        const body = await read(entry, html)
        const program = await read(script, source)
        const listing = await host.tools.execute('read', 'list', { name: 'file.list',
          input: { ...location, path: 'selected', limit: 100 } })
        if (listing.kind !== 'read') throw new Error(JSON.stringify(listing))
        const listed = listing.data as { files: { path: string }[]; total: number }
        expect(listed.files.map(file => file.path)).toEqual([entry, script])
        expect(listed.total).toBe(2)
        expect(JSON.stringify(listed)).not.toMatch(/UNRELATED_ROOT_|UNRELATED_BODY_|other\/unrelated/)
        expect(await host.tools.execute('read', 'unauthorized', { name: 'file.patch', input: {
          ...location, path: entry, oldText: 'LOCAL BODY', newText: '不可写',
        } })).toMatchObject({ kind: 'error' })
        expect(session.read()).toMatchObject({ revision, undoDepth: 0 })
        facts.push({ rootCount, limit, body, source: program, localFileCount: listed.total, localPaths: listed.files.map(file => file.path) })
      } finally {
        await host.tools.stop('read')
        await closeTestDocuments(host)
      }
    }
    expect(facts[1]).toEqual({ ...facts[0], rootCount: 500 })
  } finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }) }
}, 30_000)
