// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles } from '../../src/main/workbench/execution/directHtml'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { buildCompiledSingleHtml } from '../../src/core/publish/componentPlatform/buildSingleHtml'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { renderCompiledBuiltin } from '../../src/renderer/export/componentPlatform/renderCompiledBuiltin'

function trial() {
  return insertTableFigure(new HtmlSourceAnalysis('<!doctype html><meta charset="utf-8"><body></body>'), {
    label: '报名.xlsx · 原表!H1:I4', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
  }, { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', {
    input: 'C3', minimum: 23, maximum: 24, original: 23, cells: [
      { cell: 'I1', values: ['暂缓', '成行'] }, { cell: 'I2', values: ['90.0%', '90.0%'] },
      { cell: 'I3', values: ['57.5%', '60.0%'] }, { cell: 'I4', values: ['68.3%', '70.0%'] },
    ],
  })
}

it('keeps a selected Excel trial attachment interactive after a GLX cold open and offline single-page export', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-trial-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = new DocumentHostService(join(root, 'session'))
  const materials = new AttachmentService({ directory: join(root, 'materials') })
  const bytes = process.env.GLX_TEST_TRIAL_ATTACHMENT ? await readFile(process.env.GLX_TEST_TRIAL_ATTACHMENT) : Buffer.from(trial())
  const attachment = await materials.receiveBytes({ name: '试算-C3.html', bytes, source: { kind: 'paste' } })
  const refs = [{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'source' as const, role: 'reference' as const }]
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('试算'),
    resources: { assets: {}, components: {} } }, 'trial.glx')
  await host.tools.beginRun({ runId: 'trial', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    materialIds: [attachment.id], fileAccess: { permission: 'workspace', workspaceRoot: root } },
  async html => new Map(Object.entries((await collectPageFiles(html, refs, materials, true)).resources.assets)))
  const result = await host.tools.execute('trial', 'apply', { name: 'project.apply', input: {
    path: 'entry.html', intent: 'program.set', content: '<!doctype html><html><body><iframe width="720" height="600" src="试算-C3.html"></iframe></body></html>',
  } })
  expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  const saved = join(root, 'trial.glx')
  await host.internalAPI.save(initial.documentId, saved)
  await host.tools.stop('trial')
  const { model } = await new DocumentHostService(join(root, 'cold')).internalAPI.open(saved)
  if (model.kind !== 'course-v10') throw new Error('Expected GLX')
  const entry = model.project.instances[model.project.entry!.rootInstanceId]!
  expect(entry.data).toMatchObject({ html: expect.stringContaining('恢复原值') })
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const { payload } = await buildPublishedCourseV3({ project: model.project, assetBytes: model.resources.assets,
    componentFiles: model.resources.components }, { compilation, singleHtmlMode: 'offline-portable' })
  const dom = new JSDOM('<!doctype html><body></body>')
  onTestFinished(() => dom.window.close())
  const document = dom.window.document
  const artifact = await compileCoursePlayback(payload, { document, renderBuiltin: (instance, key, project) =>
    renderCompiledBuiltin(instance, key, project, document) })
  const player = await build({ stdin: { contents: 'export {mountCompiledCourse} from "./src/player/componentPlatform/compiledPlayer"', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', format: 'iife', globalName: 'CoursewareCompiledPlayer', write: false, loader: { '.css': 'empty' }, logLevel: 'silent' })
  const file = join(root, 'offline.html')
  await writeFile(file, buildCompiledSingleHtml(artifact, player.outputFiles[0]!.text))
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = [], url = pathToFileURL(file).href
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', req => { if (req.url() !== url && /^(file|https?):/.test(req.url())) errors.push(req.url()) })
  await page.goto(url)
  await expect.poll(async () => (await Promise.all(page.frames().map(f => f.locator('input[type=number]').count()))).some(Boolean),
    { timeout: 7000, message: 'Expected a trial control in the compiled player' }).toBe(true)
  const frame = (await Promise.all(page.frames().map(async f => await f.locator('input[type=number]').count() ? f : null))).find(Boolean)!
  const input = frame.locator('input[type=number]')
  const check = async (number: string, status: string, classRate: string, total: string) => {
    const displayed = await Promise.all([input.inputValue(), frame.locator('figcaption strong').innerText(),
      frame.locator('table tr').last().locator('td').last().innerText(), frame.locator('figcaption output').innerText(),
      frame.locator('[role=meter]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-valuetext')))])
    expect(displayed).toEqual([number, status, total, expect.stringContaining(total), ['90.0%', classRate, total]])
  }
  await check('23', '暂缓', '57.5%', '68.3%')
  await input.fill('24')
  await check('24', '成行', '60.0%', '70.0%')
  await frame.getByRole('button', { name: '恢复原值' }).click()
  await check('23', '暂缓', '57.5%', '68.3%')
  expect(errors).toEqual([])
}, 30000)
