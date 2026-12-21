import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { chooseM20Workspace, closeM20, m20OpenFile } from './helpers/g20M20Harness'
import { filesFixture, frame, launchFiles } from './helpers/glxDesktopFiles'

test('measures responsive GLX and imported HTML controls in isolated views without touching the editor', async ({}, info) => {
  const fixture = filesFixture(info)
  const html = `<!doctype html><meta charset="utf-8">
    <style>.action{display:flex;align-items:center;gap:8px;width:200px;background:red}</style>
    <button class="action" id="go"><span></span><svg width="18" height="18"><circle cx="9" cy="9" r="8"/></svg></button>
    <dialog><button class="action">稍后</button></dialog>
    <script>document.querySelector('#go span').textContent='选座入场'</script>`
  const filename = join(fixture.workspace, '选座.glx'), external = join(fixture.workspace, '选座.html')
  await writeFile(filename, await createGlxBytes(createGlxModel({ title: '选座', files: { 'index.html': Buffer.from(html) } })))
  await writeFile(external, html)
  const { app, page } = await launchFiles(fixture)
  try {
    await chooseM20Workspace(app, page, fixture.workspace)
    await m20OpenFile(page, '选座.glx', 'course')
    await expect(frame(page).locator('#go span')).toHaveText('选座入场')
    const id = await page.locator('.glx-workspace[data-active="true"]').getAttribute('data-document-id')
    const result = await app.evaluate(async ({ app, BrowserWindow }, { id, external }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const { checkProgramLayout } = load('./dist-electron/main/workbench/workbenchToolServices.js')
      const { documentHost } = load('./dist-electron/main/workbench/documentHost.js')
      const { importGlxOriginal } = load('./dist-electron/main/workbench/glx/GlxInsert.js')
      const { modelToProjectData, projectDataToGlxModel } = load('./dist-electron/core/v2/glxDocumentModel.js')
      const host = documentHost()
      const before = await host.internalAPI.read(id)
      const snapshot = (source: DocumentSnapshot, css: string, extra = '') => {
        const project = modelToProjectData(source.model)
        const entry = project.manifest.entry
        project.files[entry] = project.files[entry].replace('</style>', css + '</style>').replace('<dialog>', extra + '<dialog>')
        return { ...source, revision: source.revision + 1, model: projectDataToGlxModel(project, source.model) }
      }
      const regression = '.action{background:teal}@media(max-width:500px){#go svg{transform:translateX(-17px)}}'
      const after = snapshot(before, regression)
      const windows = BrowserWindow.getAllWindows().length
      const report = await checkProgramLayout({ before, after, selector: '#go' })
      const ambiguous = await checkProgramLayout({ before, after, selector: '.action' })
      const pair = snapshot(before, '', '<button class="action" id="next">稍后</button>')
      const batch = await checkProgramLayout({ before: pair, after: snapshot(pair, '#go,#next{background:teal}'), selector: ['#go', '#next'] })
      const original = await importGlxOriginal(host, { path: external }, async (path: string) => {
        if (path !== external) throw new Error('Unexpected import path')
        return path
      })
      try {
        const imported = await checkProgramLayout({ before: original, after: snapshot(original, regression), selector: '#go' })
        return { report, ambiguous, batch, imported, extraWindows: BrowserWindow.getAllWindows().length - windows }
      } finally { await host.operate({ type: 'close', documentId: original.documentId, discardDirty: true }) }
    }, { id, external })
    expect(result).toMatchObject({
      report: { status: 'measured', viewports: [
        { width: 390, gapPx: [expect.closeTo(-9, 0)], peersCompared: 1, peersChanged: 1 },
        { width: 1280, gapPx: [expect.closeTo(8, 0)], peersCompared: 1, peersChanged: 1 },
      ], issues: [expect.stringContaining('390px')] },
      ambiguous: { status: 'unavailable', issues: [], viewports: [] },
      batch: { status: 'measured', issues: [], viewports: [390, 1280].flatMap(width => ['#go', '#next'].map(selector =>
        ({ width, selector, peersCompared: 1, peersChanged: 0 }))) },
      imported: { viewports: expect.arrayContaining([expect.objectContaining({ width: 1280, peersCompared: 1, peersChanged: 1 })]) },
      extraWindows: 0,
    })
    await expect(page.locator('.glx-workspace[data-active="true"]')).toHaveAttribute('data-revision', '0')
    await expect(frame(page).locator('#go span')).toHaveText('选座入场')
  } finally {
    await closeM20(app)
  }
})
