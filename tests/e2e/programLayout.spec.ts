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
      const { createBlankProgramProject, createBlankCourseProjectV10 } = load('./dist-electron/core/course/createCourseProjectV10.js')
      const base = createBlankProgramProject()
      const snapshot = (revision: number, css: string, extra = '') => {
        const project = structuredClone(base)
        project.instances[project.entry.rootInstanceId].data = { html: `<!doctype html>
          <style>.action{display:flex;align-items:center;gap:8px;width:200px;background:red}${css}</style>
          <button class="action" id="go"><span></span><svg width="18" height="18"><circle cx="9" cy="9" r="8"/></svg></button>
          ${extra}<dialog><button class="action">稍后</button></dialog>
          <script>document.querySelector('#go span').textContent='选座入场'</script>` }
        return { documentId: 'desk', epoch: 'session', revision,
          model: { kind: 'course-v10', project, resources: { components: {}, assets: {} } } }
      }
      const before = snapshot(1, '')
      const after = snapshot(2, '.action{background:teal}@media(max-width:500px){#go svg{transform:translateX(-17px)}}')
      const windows = BrowserWindow.getAllWindows().length
      const report = await checkProgramLayout({ before, after, selector: '#go' })
      const ambiguous = await checkProgramLayout({ before, after, selector: '.action' })
      const extra = '<button class="action" id="next">稍后</button>'
      const batch = await checkProgramLayout({ before: snapshot(3, '', extra),
        after: snapshot(4, '#go,#next{background:teal}', extra), selector: ['#go', '#next'] })
      const slide = createBlankCourseProjectV10()
      const wrap = (input: ReturnType<typeof snapshot>) => {
        const project = structuredClone(slide), program = input.model.project, id = program.entry.rootInstanceId
        Object.assign(project.definitions, program.definitions)
        project.instances[project.entry.rootInstanceId].childIds = [id]
        project.instances[id] = { ...program.instances[id], frame: { width: 1280, height: 720, transform: [1, 0, 0, 1, 0, 0] } }
        return { ...input, model: { ...input.model, project } }
      }
      const imported = await checkProgramLayout({ before: wrap(before), after: wrap(after), selector: '#go' })
      return { report, ambiguous, batch, imported, extraWindows: BrowserWindow.getAllWindows().length - windows }
    })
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
  } finally {
    await closeM20(app)
  }
})
