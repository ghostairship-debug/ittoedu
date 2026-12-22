// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { HTML_AUTHORING_CONSUMER_ID, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { HtmlTargetReport } from '../../src/renderer/documentFiles/html/htmlPreviewController'

it('clears two text leaves sharing one source parent without storing software anchors or reviving either value after cold open', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'html-empty-fields-')), filename = path.join(directory, 'fields.html')
  const source = '<html><head></head><body><p>A<span>B</span>C</p></body></html>'
  await fs.writeFile(filename, source)
  const host = new DocumentHostService(path.join(directory, 'journal'))
  const reopened = new DocumentHostService(path.join(directory, 'cold'))
  const frame = document.createElement('iframe'); document.body.append(frame)
  try {
    const initial = await host.open(filename)
    if (initial.binding.kind !== 'file') throw new Error('Expected file')
    const lease = { leaseId: 'empty-fields', loadId: 'empty-fields', documentId: initial.documentId, epoch: initial.epoch, revision: initial.revision, bindingVersion: initial.binding.bindingVersion, url: 'preview://fields' }
    const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id), execute: operation => host.internalAPI.dispatch(operation), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
    const doc = frame.contentDocument!; doc.open(); doc.write(source); doc.close()
    const adapter = createDomAuthoring(doc.documentElement, { records: () => ({}) }), parent = doc.querySelector('p')!
    const reports = [parent.firstChild!, parent.lastChild!].map((node, index): HtmlTargetReport => {
      const described = adapter.describe(node)!
      return { handle: `leaf-${index}`, kind: 'text', domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
        sectionOrder: null, rawText: node.textContent!, attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 }, scriptCreated: false,
        authoring: { authorKey: described.authorKey, record: described.record }, bindingStatus: described.bindingStatus }
    })
    adapter.dispose()
    for (const report of reports) {
      const snapshot = await host.internalAPI.read(initial.documentId)
      const context = { lease, tabId: 'tab', snapshot, entryRealPath: filename, rootRealPath: directory, bindingPath: filename }
      expect((await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: lease.leaseId, loadId: lease.loadId, revision: snapshot.revision, targets: [report] }, context)).targets[0].status).toBe('editable')
      expect((await service.edit({ type: 'html-preview.edit', operationId: randomUUID(), documentId: snapshot.documentId, epoch: snapshot.epoch,
        baseRevision: snapshot.revision, bindingVersion: lease.bindingVersion, leaseId: lease.leaseId, loadId: lease.loadId, target: report.handle, change: { kind: 'text', value: '' } }, context)).status).toBe('applied')
    }
    const current = await host.internalAPI.read(initial.documentId)
    if (current.model.kind !== 'text') throw new Error('Expected source')
    expect(current.model.source).toBe(source.replace('A<span>B</span>C', '<span>B</span>'))
    expect(readHtmlAuthoringRecords(current.model.source)).toEqual({})
    expect(current.undoDepth).toBe(2)
    await host.internalAPI.save(initial.documentId)
    const cold = await reopened.open(filename)
    if (cold.model.kind !== 'text') throw new Error('Expected source')
    doc.open(); doc.write(cold.model.source); doc.close()
    expect(doc.getElementById(HTML_AUTHORING_CONSUMER_ID)).toBeNull()
    expect(doc.querySelector('p')!.textContent).toBe('B')
    expect(doc.querySelector('span')!.textContent).toBe('B')
    expect(Reflect.get(doc.defaultView!, '__cwHtmlAuthoringConsumer')).toBeUndefined()
  } finally {
    frame.remove()
    await closeTestDocuments(reopened)
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true })
  }
})
