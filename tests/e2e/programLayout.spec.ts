import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { closeM20, launchM20 } from './helpers/g20M20Harness'

test('the local Player measures responsive control changes without interacting with the editor', async ({}, info) => {
  const directory = info.outputPath('session'), workspace = join(directory, 'workspace')
  await mkdir(workspace, { recursive: true })
  const { app } = await launchM20({ directory, workspace, profile: join(directory, 'profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  try {
    const result = await app.evaluate(async ({ app, BrowserWindow }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const { checkProgramLayout } = load('./dist-electron/main/workbench/workbenchToolServices.js')
      await load('./dist-electron/core/components/source/builtinSources.js').loadBuiltinComponentSource('guoling.html-program')
      const base = load('./dist-electron/core/course/createCourseProjectV10.js').createBlankProgramProject()
      const snapshot = (revision: number, css: string) => {
        const project = structuredClone(base)
        project.instances[project.entry.rootInstanceId].data = { html: `<!doctype html>
          <style>.action{display:flex;align-items:center;gap:8px;width:200px;background:red}${css}</style>
          <button class="action" id="go"><span></span><svg width="18" height="18"><circle cx="9" cy="9" r="8"/></svg></button>
          <dialog><button class="action">稍后</button></dialog>
          <script>document.querySelector('#go span').textContent='选座入场'</script>` }
        return { documentId: 'desk', epoch: 'session', revision,
          model: { kind: 'course-v10', project, resources: { components: {}, assets: {} } } }
      }
      const before = snapshot(1, '')
      const after = snapshot(2, '.action{background:teal}@media(max-width:500px){#go svg{transform:translateX(-17px)}}')
      const windows = BrowserWindow.getAllWindows().length
      const report = await checkProgramLayout({ before, after, selector: '#go' })
      const ambiguous = await checkProgramLayout({ before, after, selector: '.action' })
      return { report, ambiguous, extraWindows: BrowserWindow.getAllWindows().length - windows }
    })
    expect(result).toMatchObject({
      report: { status: 'measured', viewports: [
        { width: 390, gapPx: [expect.closeTo(-9, 0)], peersCompared: 1, peersChanged: 1 },
        { width: 1280, gapPx: [expect.closeTo(8, 0)], peersCompared: 1, peersChanged: 1 },
      ], issues: [expect.stringContaining('390px')] },
      ambiguous: { status: 'unavailable', issues: [], viewports: [] },
      extraWindows: 0,
    })
  } finally {
    await closeM20(app)
  }
})
