import { _electron as electron, expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { launchTestChromium } from '../helpers/launchTestChromium'

test('one frozen task region drives candidate preview and the parent places it on the selected GLX page', async () => {
  test.setTimeout(90_000)
  const root = path.resolve(__dirname, '../..')
  const directory = await mkdtemp(path.join(process.env.AI_SCRATCH ?? tmpdir(), 'region-handoff-'))
  const profile = path.join(directory, 'profile')
  await mkdir(profile)
  await build({ entryPoints: [path.join(root, 'src/shared/html/preview/htmlPreviewAgent.ts')],
    outfile: path.join(directory, 'html-preview-agent.iife.js'), bundle: true, platform: 'browser', format: 'iife', target: 'es2022' })
  await build({ entryPoints: { main: path.join(__dirname, 'helpers/taskRegionHandoffMain20261019.ts'),
    htmlResourceAnalysisWorker: path.join(root, 'src/main/workbench/htmlImport/htmlResourceAnalysisWorker.ts') },
    outdir: directory, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', packages: 'external',
    banner: { js: 'module.paths.unshift(process.env.TASK_REGION_MODULES)' } })
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [path.join(directory, 'main.cjs'), '--user-data-dir=' + profile], env: { ...env,
    TASK_REGION_FIXTURE_DIR: directory, TASK_REGION_FIXTURE_ROOT: root, TASK_REGION_MODULES: path.join(root, 'node_modules') } })
  try {
    const facts = await app.evaluate(async () => Reflect.get(globalThis, 'runTaskRegionHandoff')())
    expect(facts.geometry).toEqual({ viewport: { width: 640, height: 360 }, stage: { width: 640, height: 360 }, vw: { width: 320, height: 72 } })
    expect(facts.feedback).toBe('运行完成，反馈可见')
    expect(facts.source).toBe('isolated-html-preview')
    const block = { id: 'candidate', path: 'candidate.html', pageId: 'lesson', frame: { x: 320, y: 180, w: 640, h: 360, z: 1 } }
    expect(facts.formalBlock).toMatchObject(block)
    expect(facts.reopenedBlock).toMatchObject(block)
    expect(facts.receipt).toEqual({ status: 'applied', before: 0, revision: 1, outOfBounds: [] })
    expect(facts.preservedHeading).toBe(true)
    expect(facts.undoDepth).toBe(1)
    expect(facts.undo).toBe('applied')
    expect(facts.undoRestoredPage).toBe(true)
    expect(facts.windowsRestored).toBe(true)
    expect(facts.resizeFacts).toEqual({ viewport: { width:400,height:300 }, repeatedViewport: { width:400,height:300 },
      actual: { width:400,height:300,feedback:'运行完成，反馈可见' }, oldHandleRejected:true,spentRejected:true,sameContext:true })
    expect(facts.tallClick.top).toBeGreaterThan(2000)
    expect(facts.tallClick).toMatchObject({ clicks: [true], feedback: '运行完成，反馈可见' })
    expect(facts.viewportRecovery).toEqual({ resizeFailureRetired:true, recovered:{width:500,height:320}, afterRevision:{width:500,height:320} })
  } finally { await app.close() }

  const reopened = await readGlxModel(await readFile(path.join(directory, 'adopted.glx')))
  const reader = await compileDelivery(modelToProjectData(reopened))
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 830 } })
    page.setDefaultTimeout(6000)
    await page.setContent(reader.html)
    const canvas = page.locator('[data-page="lesson"]')
    const frame = canvas.locator('[data-block="candidate"] iframe')
    expect(await frame.isVisible()).toBe(false)
    await page.getByRole('button', { name: '下一页' }).click()
    await frame.waitFor()
    const bounds = (await canvas.boundingBox())!
    expect(await frame.boundingBox()).toEqual({ x: bounds.x + 320, y: bounds.y + 180, width: 640, height: 360 })
    const contents = frame.contentFrame()
    expect(await contents.locator('#vw').evaluate(el => [innerWidth, innerHeight, el.clientWidth, el.clientHeight])).toEqual([640, 360, 320, 72])
    await contents.getByRole('button', { name: '运行' }).click()
    expect(await contents.locator('#feedback').innerText()).toBe('运行完成，反馈可见')
  } finally { await browser.close() }
})
