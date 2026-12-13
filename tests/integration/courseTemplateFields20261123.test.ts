// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

function projectOf(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') throw new Error('Expected a native GLX course')
  return snapshot.model.project
}

interface ObservedField { id: string; owner: string; original: string }

function replaceExpectedText(data: unknown, original: string, replacement: string) {
  expect(data).toMatchObject({ content: { inlines: [{ type: 'text', text: original }] } })
  const content = (data as { content: { inlines: { text: string }[] } }).content
  content.inlines[0]!.text = replacement
}

it('fills selected fields on three pages of a copied interactive template in one edit and reopens the result', async () => {
  const source = path.resolve('docs/creative-production/templates/interactive-slides/controlled-experiment/控制变量实验.glx')
  const testResults = path.resolve('test-results')
  await fs.mkdir(testResults, { recursive: true })
  const directory = await fs.mkdtemp(path.join(testResults, 'guoling-template-fields-'))
  const workspace = path.join(directory, 'workspace')
  const host = new DocumentHostService(path.join(directory, 'session'), {}, { readOnlyFileRoots: [path.dirname(source)] })
  const runId = 'fill-template'
  const pageRun = 'edit-first-page'
  const inspectFields = async (run: string, target: string) => {
    const reply = await host.tools.execute(run, randomUUID(), { name: 'surface.remix.inspect', input: { target, scope: 'course' } })
    if (reply.kind !== 'read') throw new Error(JSON.stringify(reply))
    return reply.data as { target: string; fields: ObservedField[] }
  }
  const fillFields = (run: string, target: string, replacements: Record<string, string>) =>
    host.tools.execute(run, randomUUID(), { name: 'course.productivity',
      input: { target, request: { kind: 'fields', scope: 'course', replacements } } })
  try {
    await fs.mkdir(workspace)
    const grant = { runId, workspaceRoot: workspace, permission: 'workspace' as const }
    await host.agentFiles.execute(grant, 'file.copy', { sources: [source], destination: workspace }, randomUUID())
    const copy = path.join(workspace, path.basename(source))
    const initial = await host.open(copy)
    const before = projectOf(initial)
    await host.tools.beginRun({ runId, actor: 'agent', fileAccess: grant,
      documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }] })
    const target = await host.tools.issueTarget(runId, initial.documentId, { kind: 'document' })
    const view = await inspectFields(runId, target)
    const pages = componentSurfaces(before)
    const choices = [
      { owner: pages[0]!.title, original: '同一束光，怎样公平比较？', replacement: '固定距离后，滤片怎样改变读数？' },
      { owner: pages[1]!.title, original: '实验笔记   /   LAB NOTES', replacement: '观测记录   /   OBSERVATIONS' },
      { owner: pages[2]!.title + ' · 摄影滤镜', original: '比较两块滤镜对画面亮度的影响', replacement: '哪块滤镜能让同一画面更暗？' },
    ]
    const replacements = Object.fromEntries(choices.map(choice => {
      const matches = view.fields.filter(field => field.owner === choice.owner && field.original === choice.original)
      expect(matches, choice.owner).toHaveLength(1)
      return [matches[0]!.id, choice.replacement]
    }))
    const firstPage = { kind: 'course-surface' as const, surfaceId: pages[0]!.id }
    await host.tools.beginRun({ runId: pageRun, actor: 'agent',
      documents: [{ documentId: initial.documentId, writable: [firstPage] }] })
    const pageView = await inspectFields(pageRun, await host.tools.issueTarget(pageRun, initial.documentId, firstPage))
    const secondPageField = pageView.fields.find(field => field.owner === choices[1]!.owner && field.original === choices[1]!.original)!
    expect(await fillFields(pageRun, pageView.target, { [secondPageField.id]: '未授权的第二页修改' }))
      .toMatchObject({ kind: 'error', code: 'not-authorized' })
    const result = await fillFields(runId, view.target, replacements)
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const firstPageField = view.fields.find(field => field.owner === choices[0]!.owner && field.original === choices[0]!.original)!
    expect(await fillFields(runId, view.target, { [firstPageField.id]: '依据过期观察写入的标题' })).toMatchObject({ kind: 'error' })
    const saved = await host.saveToPath(initial.documentId)
    expect(saved.undoDepth).toBe(initial.undoDepth + 1)
    const cold = new DocumentHostService(path.join(directory, 'cold'))
    const reopened = await cold.open(copy)
    expect(reopened.dirty).toBe(false)
    const expected = structuredClone(before)
    expected.revision = projectOf(saved).revision
    for (const [index, objectName] of ['页标题', '系列标题'].entries()) {
      const instance = pages[index]!.childIds.map(id => expected.instances[id]!).find(item => item.name === objectName)!
      replaceExpectedText(instance.data, choices[index]!.original, choices[index]!.replacement)
    }
    const filterState = expected.instances[pages[2]!.id]!.container!.presentation!.states.find(state => state.title === '摄影滤镜')!
    const heading = Object.entries(filterState.overrides).find(([id]) => expected.instances[id]!.name === '应用标题')![1]
    replaceExpectedText(heading.data, choices[2]!.original, choices[2]!.replacement)
    // Also verifies the other copies of the series label, the base text under the state,
    // page/layout identities and the shared experiment program against the actual source.
    expect(projectOf(reopened)).toEqual(expected)
    expect(projectOf(await cold.open(source))).toEqual(before)
  } finally {
    await host.tools.stop(pageRun)
    await host.tools.stop(runId)
    await host.settleSaveObservations()
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 30_000)
