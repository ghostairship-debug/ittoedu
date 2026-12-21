import ExcelJS from 'exceljs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { GlxWorkflowManuscript } from '../../src/core/tools/WorkflowIntent'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { prepareGlxWorkflowCreation, resolveGlxWorkflowSources } from '../../src/main/workbench/execution/creationWorkflow'
import { collectPageFiles } from '../../src/main/workbench/execution/directHtml'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { calculateXlsxTrialSeries } from '../../src/main/workbench/office/xlsxTrialSeries'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'
import { closeTestDocuments } from './closeTestDocuments'

export async function inlineProject() {
  const root = await mkdtemp(join(tmpdir(), 'glx-inline-'))
  const host = new DocumentHostService(join(root, 'session')), cold = new DocumentHostService(join(root, 'cold'))
  const directory = join(root, 'materials'), materials = new AttachmentService({ directory })
  const runId = 'inline'
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const reads: string[] = []
  async function begin(attachments: InputAttachmentReference[]) {
    await host.tools.beginRun({ runId, actor: 'agent', documents: [],
      materialIds: attachments.map(item => item.attachmentId), fileAccess: { permission: 'workspace', workspaceRoot: root } },
    async html => new Map(Object.entries((await collectPageFiles(html, attachments, materials, true)).resources.assets)),
    async id => { reads.push(id); return materials.readOriginal(id) })
    const resolve = resolveGlxWorkflowSources(host.tools, runId)
    return async (manuscript: GlxWorkflowManuscript, destination = '试算.glx') => {
      const draft = await prepareGlxWorkflowCreation({ mode: 'create', kind: 'glx-v2', destination, manuscript }, resolve)
      const initial = await host.createGlx(draft.model)
      const session = host.registry.get(initial.documentId)
      await applyProjectEditToSession(session, { expectedRevision: initial.revision, operationId: 'assemble', operations: draft.operations })
      return { session, diagnostics: draft.sourceDiagnostics, filename: join(root, destination) }
    }
  }
  async function reopen(documentId: string, filename: string) {
    await host.saveGlx(documentId, filename)
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    const snapshot = await cold.open(filename)
    return { snapshot, live: cold.registry.get(snapshot.documentId), project: modelToProjectData(snapshot.model) }
  }
  return { root, host, materials, reads, begin, reopen }
}

// Compute the actual series from a selected workbook range, then use the
// ordinary table editor to author the standalone trial page.
export async function registrationTrial() {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('报名')
  sheet.addRows([['班级', '人数', '报名'], ['甲班', 20, 18], ['乙班', 40, 23]])
  sheet.getCell('C3').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 40] }
  sheet.getCell('F1').value = .7
  sheet.getCell('H1').value = '班级'
  sheet.getCell('I1').value = { formula: 'IF(I4>=$F$1,"成行","暂缓")' }
  for (const [i, formula] of ['C2/B2', 'C3/B3', 'SUM(C2:C3)/SUM(B2:B3)'].entries()) {
    sheet.getCell('H' + (i + 2)).value = ['甲班', '乙班', '合计'][i]
    const rate = sheet.getCell('I' + (i + 2))
    rate.value = { formula }
    rate.numFmt = '0.0%'
  }
  const bytes = new Uint8Array(await book.xlsx.writeBuffer())
  const series = await calculateXlsxTrialSeries(new OfficePackage(bytes), { sheet: '报名', input: 'C3', range: 'H1:I4' })
  const rows = series.cells.map(({ cell, values }) => [sheet.getCell('H' + cell.slice(1)).text, values[series.original - series.minimum]])
  return insertTableFigure(new HtmlSourceAnalysis('<!doctype html><meta charset="utf-8"><body></body>'), {
    label: '报名.xlsx · 报名!H1:I4', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] }, rows,
  }, { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', series)
}
