import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { prepareGlxWorkflowCreation, resolveGlxWorkflowSources } from '../../src/main/workbench/execution/creationWorkflow'
import type { GlxWorkflowManuscript } from '../../src/core/tools/WorkflowIntent'
import { launchTestChromium } from './launchTestChromium'
import { closeTestDocuments } from './closeTestDocuments'

/** An ordinary author document and an independent host for the saved file. */
export async function htmlGlxFixture(html: string, attachments?: ReadonlyMap<string, Uint8Array>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-to-glx-'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  const workspace = path.join(root, 'workspace')
  const runId = randomUUID()
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const file = (name: string) => path.join(workspace, name)
  const sourcePath = file('entry.html')
  await fs.mkdir(workspace)
  await fs.writeFile(sourcePath, html)
  await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { workspaceRoot: workspace, permission: 'workspace' } },
    attachments && (async () => attachments))
  const resolve = resolveGlxWorkflowSources(host.tools, runId)
  const desktop = () => importGlxOriginal(host, { path: sourcePath }, async filename => {
    expect(filename).toBe(sourcePath)
    return filename
  })
  const workflow = async (manuscript: GlxWorkflowManuscript) => {
    const draft = await prepareGlxWorkflowCreation({ mode: 'create', kind: 'glx-v2', destination: '作品.glx', manuscript }, resolve)
    const opened = await host.createGlx(draft.model)
    const session = host.registry.get(opened.documentId)
    await applyProjectEditToSession(session, { operationId: randomUUID(), expectedRevision: opened.revision, operations: draft.operations }, { actor: 'human' })
    return session.read()
  }
  const edit = async (documentId: string) => {
    await host.tools.attachRunDocument(runId, documentId, true)
    return (name: 'file.read' | 'file.write' | 'file.grep' | 'file.patch' | 'file.list', input: Record<string, unknown>) =>
      host.tools.execute(runId, randomUUID(), { name, input: { source: 'project', project: documentId, ...input } })
  }
  const reopen = async (documentId: string) => {
    const filename = path.join(root, '作品.glx')
    await host.saveGlx(documentId, filename)
    await host.operate({ type: 'close', documentId })
    const snapshot = await cold.open(filename)
    expect(snapshot.dirty).toBe(false)
    return modelToProjectData(snapshot.model)
  }
  const offline = async (project: ReturnType<typeof modelToProjectData>) => {
    const reader = await compileDelivery(project)
    const filename = path.join(root, '读者.html')
    await fs.writeFile(filename, reader.html)
    const browser = await launchTestChromium()
    onTestFinished(() => browser.close())
    const page = await browser.newPage()
    await page.context().setOffline(true)
    page.setDefaultTimeout(5000)
    await page.goto(pathToFileURL(filename).href, { timeout: 20_000 })
    return page
  }
  return { root, file, workspace, sourcePath, host, runId, workflow, desktop, resolve, edit, reopen, offline }
}
