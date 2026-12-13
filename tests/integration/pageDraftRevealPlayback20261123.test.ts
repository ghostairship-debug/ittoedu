// @vitest-environment node
// @requires-player-bundle
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { assembleMeasuredHtml, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import type { mountPublishedCourseV4 } from '../../src/player/componentPlatform/publishedPlayer'

type BrowserFixture = Window & {
  capture: { captureHtmlDesignViewport(interval: number): Promise<HtmlDesignCapture> }
  CoursewarePlayer: { mountPublishedCourseV4: typeof mountPublishedCourseV4 }
  player: Awaited<ReturnType<typeof mountPublishedCourseV4>>
}

let measurement: Page
// Supply the passive browser surface in Node. Labels, frames, native objects and states
// all come from the product's own capture, assembler and public apply path.
vi.mock('../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement.js', () => ({
  async measureHtmlAtDesignViewport(request: HtmlDesignMeasurementRequest) {
    const prepared = prepareMeasurementDocument(request)
    await measurement.setViewportSize(request.viewport)
    await measurement.setContent(prepared.html)
    const capture = await measurement.evaluate(() => (window as unknown as BrowserFixture).capture.captureHtmlDesignViewport(200))
    for (const element of capture.elements) {
      const original = prepared.originalElements.get(element.sourcePath.join('/'))
      if (original) { element.attributes = original.attributes; element.sourceHtml = original.sourceHtml }
    }
    return assembleMeasuredHtml(capture, { html: request.html }, request.framing)
  },
}))

it('reopens a two-step native reveal in the player and keeps a sibling with an unresolved label readable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'page-draft-reveals-'))
  const browser = await chromium.launch({ executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  const host = new DocumentHostService(path.join(directory, 'author'))
  const grant = { runId: randomUUID(), workspaceRoot: directory, permission: 'workspace' as const }
  try {
    await prepareMeasurement(browser)
    await host.tools.beginRun({ runId: grant.runId, actor: 'agent', documents: [], fileAccess: grant })
    const created = await host.agentFiles.execute(grant, 'file.create', { kind: 'course-v10', name: '逐步观察.glx' }, randomUUID())
    const opened = await host.tools.completeOpenedDocument(grant.runId, created.opened!, { selection: 'select', includeCourseSurfaces: true })
    const first = opened.course!.surfaces[0]!
    const intro = '<h1>观察提示</h1><p aria-label="气泡标签">看见了气泡</p><p aria-label="气味标签">闻到了气味</p>'
    const sibling = JSON.stringify({ kind: 'objects', objects: [
      { builtinKey: 'guoling.text', name: '气泡标签', inputs: { text: '写下结论' } },
    ] })
    const result = await host.tools.execute(grant.runId, randomUUID(), { name: 'project.apply', input: {
      project: opened.target, path: 'pages', intent: 'surface.add', firstPage: first.path, pages: [
        { kind: 'slide', title: '观察', content: intro, reveals: [
          { title: '第一条线索', show: ['气泡标签'] }, { title: '第二条线索', show: ['气味标签'] },
        ] },
        { kind: 'slide', title: '小结', content: sibling, reveals: [{ title: '待纠正', show: ['气味标签'] }] },
      ],
    } })
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed', usability: 'partial',
      playbackChecks: { reveal: { available: false }, choice: { available: false } },
      pageDiagnostics: expect.arrayContaining([expect.objectContaining({ code: 'page-reveal-unresolved', message: expect.stringContaining('气味标签') })]) } })
    expect(await host.saveToPath(opened.documentId)).toMatchObject({ dirty: false, undoDepth: 1 })
    const cold = await new DocumentHostService(path.join(directory, 'cold')).open(path.join(directory, '逐步观察.glx'))
    if (cold.model.kind !== 'course-v10') throw new Error('Expected a reopened GLX')
    const { project, resources } = cold.model
    const [firstId, secondId] = project.rootIds
    expect(firstId).toBe(first.surfaceId)
    expect(project.instances[firstId!]!.container!.presentation!.states.map(state => state.title)).toEqual(['第一条线索', '第二条线索'])
    expect(project.instances[secondId!]!.container!.presentation?.states ?? []).toEqual([])
    const { payload } = await buildPublishedCourseV4({ project, assetBytes: resources.assets, componentFiles: resources.components })
    const playback = await mountPlayer(browser, payload)
    const visible = (text: string) => playback.getByText(text, { exact: true }).isVisible()
    const state = async () => Promise.all(['观察提示', '看见了气泡', '闻到了气味', '写下结论'].map(visible))
    const next = () => playback.evaluate(() => (window as unknown as BrowserFixture).player.navigation.execute({ type: 'step.next' }))
    expect(await state()).toEqual([true, false, false, false])
    expect(await next()).toBe(true)
    expect(await state()).toEqual([true, true, false, false])
    expect(await next()).toBe(true)
    expect(await state()).toEqual([true, true, true, false])
    expect(await next()).toBe(true)
    expect(await state()).toEqual([false, false, false, true])
  } finally {
    await browser.close()
    await host.tools.stop(grant.runId)
    await host.settleSaveObservations()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}, 60_000)

async function prepareMeasurement(browser: Browser) {
  measurement = await browser.newPage()
  const capture = await build({ entryPoints: ['src/main/workbench/contentApply/measurement/browserCapture.ts'],
    platform: 'browser', bundle: true, write: false, format: 'iife', globalName: 'capture', target: 'es2022' })
  await measurement.addScriptTag({ content: capture.outputFiles[0]!.text })
}

async function mountPlayer(browser: Browser, payload: unknown) {
  const playback = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await playback.setContent('<main style="width:1280px;height:720px"></main>')
  await playback.addScriptTag({ path: path.resolve('dist-player/player.iife.js') })
  await playback.evaluate<void, unknown>(async source => {
    const fixture = window as unknown as BrowserFixture
    fixture.player = await fixture.CoursewarePlayer.mountPublishedCourseV4(source, document.querySelector('main')!)
  }, payload)
  return playback
}

it('adopts the author’s Markdown pages, media and native reveal into a cold, clickable presentation', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'presentation-script-pages-'))
  const browser = await chromium.launch({ executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  const host = new DocumentHostService(path.join(directory, 'author'))
  const grant = { runId: randomUUID(), workspaceRoot: directory, permission: 'workspace' as const }
  const imageFile = path.join(directory, '素材', '试纸.png')
  try {
    await mkdir(path.join(directory, '作品'))
    await mkdir(path.join(directory, '素材'))
    await sharp({ create: { width: 31, height: 13, channels: 3, background: '#3a8c76' } }).png().toFile(imageFile)
    const scriptPath = '作品/02-呈现脚本.md'
    const speakerNote = '请讲者在观众完成判断后再揭示读数。'
    const unfinishedNote = '未定讲稿，请暂缓上屏。'
    await writeFile(path.join(directory, scriptPath), [
      '# 试纸读数', '', '```css', '.specimen { width: 124px; height: 52px; }', '```', '',
      '## 观察样本', speakerNote, '',
      '```html', '<h1>试纸变色了吗？</h1>', '<img class="specimen" alt="试纸样本" src="试纸.png">',
      '<p data-guoling-reveal="显色判读" aria-label="实验读数">试纸呈绿色</p>',
      '<button data-guoling-nav="step.next">检查记录</button>', '```', '',
      '## 对照结果', '讲者留出讨论时间。', '', '```html', '<h2>比较你的结论</h2>', '```',
      '', '## 待补记录', '', '```html', '<p>未确认观察</p>', unfinishedNote,
    ].join('\n'), 'utf8')

    await prepareMeasurement(browser)
    await host.tools.beginRun({ runId: grant.runId, actor: 'agent', documents: [], fileAccess: grant })
    const created = await host.agentFiles.execute(grant, 'file.create', { kind: 'course-v10', name: '试纸读数.glx' }, randomUUID())
    const opened = await host.tools.completeOpenedDocument(grant.runId, created.opened!, { selection: 'select', includeCourseSurfaces: true })
    const first = opened.course!.surfaces[0]!
    const result = await host.tools.execute(grant.runId, randomUUID(), { name: 'project.apply', input: {
      project: opened.target, path: 'pages', intent: 'surface.add', firstPage: first.path, pagesFrom: scriptPath, assetBase: '素材',
    } })
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { commit: 'committed', usability: 'partial',
      playbackChecks: { choice: { available: false }, reveal: { available: true, mode: 'reveal', input: {
        project: opened.target, purpose: 'diagnostic', steps: [
          { action: 'click', target: { label: '检查记录', role: 'button' }, expect: { locationId: first.surfaceId, stateId: expect.any(String) } },
          { action: 'click', target: { label: '检查记录', role: 'button' }, expect: { locationId: expect.any(String) } },
        ],
      } } },
      pageDiagnostics: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('未闭合') })]), targets: [
        { surfaceId: first.surfaceId, title: '观察样本' }, { title: '对照结果' }, { title: '待补记录' },
      ] } })
    expect(await host.saveToPath(opened.documentId)).toMatchObject({ dirty: false, undoDepth: 1 })
    await rm(imageFile)
    const cold = await new DocumentHostService(path.join(directory, 'cold')).open(path.join(directory, '试纸读数.glx'))
    if (cold.model.kind !== 'course-v10') throw new Error('Expected a reopened GLX')
    const { project, resources } = cold.model
    expect(project.rootIds).toHaveLength(3)
    expect(project.instances[project.rootIds[2]!]!.childIds).toEqual([])
    expect(project.instances[first.surfaceId]!.container!.presentation!.states.map(state => state.title)).toEqual(['显色判读'])
    expect(JSON.stringify(project.instances)).not.toContain(speakerNote)
    expect(JSON.stringify(project.instances)).not.toContain(unfinishedNote)
    const { payload } = await buildPublishedCourseV4({ project, assetBytes: resources.assets, componentFiles: resources.components })
    const playback = await mountPlayer(browser, payload)
    const photo = playback.locator('main img').first()
    await photo.waitFor({ state: 'visible' })
    expect(await photo.evaluate(async node => {
      const image = node as HTMLImageElement
      await image.decode()
      return [image.naturalWidth, image.naturalHeight, image.getBoundingClientRect().width]
    })).toEqual([31, 13, 124])
    const answer = playback.getByText('试纸呈绿色', { exact: true })
    const clickNext = async () => {
      // Local Web objects may mount in independent browsing contexts.
      const controls = () => playback.frames().map(frame => frame.getByRole('button', { name: '检查记录', exact: true }))
      await expect.poll(async () => (await Promise.all(controls().map(button => button.isVisible()))).includes(true)).toBe(true)
      for (const button of controls()) if (await button.isVisible()) { await button.click(); return }
      throw new Error('Author control disappeared before click')
    }
    expect(await answer.isVisible()).toBe(false)
    await clickNext()
    await answer.waitFor({ state: 'visible' })
    await clickNext()
    await playback.getByText('比较你的结论', { exact: true }).waitFor({ state: 'visible' })
    expect(await answer.isVisible()).toBe(false)
  } finally {
    await browser.close()
    await host.tools.stop(grant.runId)
    await host.settleSaveObservations()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}, 60_000)
