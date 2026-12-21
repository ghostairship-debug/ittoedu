import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { chooseM20Workspace, closeM20, m20Tree } from './helpers/g20M20Harness'
import { edit, filesFixture, html, launchFiles, projectFile, save, showAssistant } from './helpers/glxDesktopFiles'
import { searchHistory, seedHistory } from './helpers/glxHistory'

const eventCount = 10_000, sceneCount = 40, markdownBytes = 256 * 1024, rounds = 10
const earlyPhrase = '早期唯一历史记录', toolHeading = '性能工具详情', toolBody = '工具详情开头'

function fixedMarkdown() {
  const head = '# 长文本性能样本\n\n'
  const line = '课堂观察记录：学生先预测，再操作、观察并解释所得证据。\n'
  const count = Math.floor((markdownBytes - Buffer.byteLength(head)) / Buffer.byteLength(line))
  const source = head + line.repeat(count)
  return source + 'x'.repeat(markdownBytes - Buffer.byteLength(source))
}

async function courseFacts(filename: string) {
  const model = await readGlxModel(filename)
  return { scenes: modelToProjectData(model).deck.pages.length, source: Buffer.from(model.resources.assets['p0.html']).toString() }
}

function summary(values: number[]) {
  const ordered = [...values].sort((left, right) => left - right)
  const percentile = (fraction: number) => ordered[Math.max(0, Math.ceil(ordered.length * fraction) - 1)] ?? null
  return { count: ordered.length, p50Ms: percentile(.5), p95Ms: percentile(.95), maxMs: ordered.at(-1) ?? null }
}

/** Both timestamps live in the renderer's performance.now clock; Playwright scheduling is excluded. */
async function armLatency(trigger: Locator, input: { event: 'beforeinput' | 'click' | 'dblclick'; kind: 'value' | 'text' | 'visible'; marker?: string; selector?: string; finalInput?: string }) {
  await trigger.evaluate((element, options) => {
    const root = document.documentElement
    delete root.dataset.g20S11Latency
    const onTrigger = (event: Event) => {
      if (options.finalInput && (event as InputEvent).data !== options.finalInput) return
      element.removeEventListener(options.event, onTrigger)
      const started = performance.now()
      const tick = () => {
        const target = options.selector ? document.querySelector<HTMLElement>(options.selector) : element as HTMLElement
        const rect = target?.getBoundingClientRect()
        const visible = Boolean(target && rect && rect.width > 0 && rect.height > 0)
        const content = options.kind === 'value' ? (target as HTMLTextAreaElement | null)?.value : target?.textContent
        const observed = visible && (options.kind === 'visible' ? !options.marker || Boolean(content?.includes(options.marker))
          : options.kind === 'value' ? Boolean(content?.endsWith(options.marker ?? '')) : Boolean(content?.includes(options.marker ?? '')))
        if (observed || performance.now() - started >= 15_000) {
          requestAnimationFrame(() => requestAnimationFrame(() => {
            root.dataset.g20S11Latency = JSON.stringify({ ms: performance.now() - started, observed })
          }))
        } else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }
    element.addEventListener(options.event, onTrigger)
  }, input)
}

async function readLatency(page: Page, name: string, round: number | null, samples: { name: string; round: number | null; ms: number; observed: boolean }[]) {
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.g20S11Latency), null, { timeout: 20_000 })
  const result = await page.evaluate(() => JSON.parse(document.documentElement.dataset.g20S11Latency!) as { ms: number; observed: boolean })
  samples.push({ name, round, ...result })
  if (!result.observed) {
    const editor = await page.evaluate(() => {
      const node = document.querySelector<HTMLElement>('[aria-label="正文源文编辑"]')
      return { activeTag: document.activeElement?.tagName, activeClass: document.activeElement?.className,
        sourceTag: node?.tagName, editable: node?.getAttribute('contenteditable'), sourceTail: node?.textContent?.slice(-100),
        visibleMarker: Boolean(node?.textContent?.includes('S11PERF')) }
    })
    throw new Error(`${name} did not echo visibly: ${JSON.stringify(editor)}`)
  }
  expect(Number.isFinite(result.ms) && result.ms >= 0).toBe(true)
}

test('S11-T04 records long-history input, echo, expansion, switching and memory without dropping facts', async ({}, info) => {
  test.setTimeout(360_000)
  const fixture = filesFixture(info), { directory, workspace } = fixture
  const markdownName = '长文本.md', courseName = '四十场景.glx'
  const markdownPath = join(workspace, markdownName), coursePath = join(workspace, courseName)
  let expectedMarkdown = fixedMarkdown()
  let initialCourse: { scenes: number; source: string } | null = null
  const samples: { name: string; round: number | null; ms: number; observed: boolean }[] = []
  const memory: { checkpoint: string; metrics: unknown[] }[] = [], pageErrors: string[] = []
  let status = 'running', failure: string | null = null, observedFacts: number | null = null, reopenedFacts: number | null = null
  let windowVisible = false, rendererVisibility = 'unknown'
  let app: ElectronApplication | null = null, page: Page | null = null
  const evidencePath = join(directory, 'evidence.json')
  const persist = async () => {
    const grouped = Object.fromEntries([...new Set(samples.map(sample => sample.name))].map(name => [name, summary(samples.filter(sample => sample.name === name).map(sample => sample.ms))]))
    const comparableMemory = memory.filter(sample => sample.checkpoint !== 'reopened')
    const memoryTrend = ['Browser', 'Tab'].map(type => {
      const values = comparableMemory.map(sample => {
        const matches = (sample.metrics as { type: string; memory: { workingSetSize: number } }[]).filter(metric => metric.type === type)
        return { checkpoint: sample.checkpoint, workingSetSize: matches.length
          ? matches.reduce((total, metric) => total + metric.memory.workingSetSize, 0) : null }
      })
      return { type, values, delta: values.length && values[0]!.workingSetSize !== null && values.at(-1)!.workingSetSize !== null
        ? values.at(-1)!.workingSetSize! - values[0]!.workingSetSize! : null }
    })
    let finalCourse: { scenes: number; source: string } | null = null
    try { finalCourse = await courseFacts(coursePath) } catch { /* Keep the original failure evidence if the file is damaged. */ }
    writeFileSync(evidencePath, JSON.stringify({ caseId: 'S11-T04', status, failure, machine: { platform: process.platform, arch: process.arch,
      cpu: os.cpus()[0]?.model, cpuCount: os.cpus().length, memoryBytes: os.totalmem() },
      workload: { events: eventCount, scenes: sceneCount, markdownBytes, rounds, providerRequests: 0 }, initialCourse,
      samples, summary: grouped, memory, memoryTrend, windowVisible, rendererVisibility, observedFacts, reopenedFacts,
      finalMarkdownBytes: Buffer.byteLength(expectedMarkdown), finalCourse, pageErrors }, null, 2))
  }
  const sampleMemory = async (checkpoint: string) => {
    if (!app) throw new Error('Electron not running')
    memory.push({ checkpoint, metrics: await app.evaluate(({ app }) => app.getAppMetrics().map(metric => ({ pid: metric.pid, type: metric.type,
      memory: metric.memory, cpu: metric.cpu }))) })
  }
  try {
    writeFileSync(markdownPath, expectedMarkdown)
    await projectFile(coursePath, '四十页工程', Array.from({ length: sceneCount }, (_, index) => '第 ' + (index + 1) + ' 页'))
    const fixtureCourse = await courseFacts(coursePath)
    initialCourse = fixtureCourse
    expect(Buffer.byteLength(expectedMarkdown)).toBe(markdownBytes)
    expect(fixtureCourse.scenes).toBe(sceneCount)
    ;({ app, page } = await launchFiles(fixture))
    page.on('pageerror', error => pageErrors.push(error.message))
    windowVisible = await (await app.browserWindow(page)).evaluate(win => win.isVisible())
    rendererVisibility = await page.evaluate(() => document.visibilityState)
    await chooseM20Workspace(app, page, workspace)
    const active = await page.evaluate(async folder => {
      const execution = window.desktopAPI!.execution!
      const state = await execution.workspace(folder)
      const conversation = state.conversations[0] ?? await execution.createConversation(state.workspace.workspaceId)
      await execution.draft({ workspaceId: state.workspace.workspaceId, conversationId: conversation.conversationId,
        expectedRevision: conversation.revision, text: '长记录性能草稿', documents: [], attachments: [] })
      return { workspaceId: state.workspace.workspaceId, conversationId: conversation.conversationId }
    }, workspace)
    await seedHistory(app, active.conversationId, earlyPhrase, { heading: toolHeading, text: toolBody })
    await page.reload()
    await expect(page.getByLabel('给果铃AI发消息')).toHaveValue('长记录性能草稿')
    await expect(page.locator('[data-execution-item]')).toHaveCount(100)
    await sampleMemory('seeded')

    const composer = page.getByLabel('给果铃AI发消息')
    await composer.focus(); await composer.press('End')
    await armLatency(composer, { event: 'beforeinput', kind: 'value', marker: '测' })
    await page.keyboard.insertText('测')
    await readLatency(page, 'composer-input-echo', null, samples)

    const tree = m20Tree(page)
    for (let round = 0; round < rounds; round++) {
      const courseButton = tree.getByRole('button', { name: courseName, exact: true })
      await armLatency(courseButton, { event: 'dblclick', kind: 'visible', selector: '.glx-workspace[data-active="true"] .glx-surface-page iframe.glx-frame' })
      await courseButton.dblclick()
      await readLatency(page, 'course-switch-visible', round, samples)
      const revisionTitle = '第 ' + (round + 1) + ' 次修订'
      await edit(page, revisionTitle)
      await save(page)
      expect(await courseFacts(coursePath)).toEqual({ scenes: sceneCount, source: html(revisionTitle) })

      const markdownButton = tree.getByRole('button', { name: markdownName, exact: true })
      await armLatency(markdownButton, { event: 'dblclick', kind: 'visible', selector: `section[aria-label="教学文档 ${markdownName}"]` })
      await markdownButton.dblclick()
      await readLatency(page, 'markdown-switch-visible', round, samples)
      const editor = page.getByRole('region', { name: `教学文档 ${markdownName}`, exact: true })
      const sourceToggle = editor.getByRole('button', { name: '源码', exact: true })
      if (await sourceToggle.count()) await sourceToggle.click()
      const source = editor.getByLabel('正文源文编辑')
      await source.click()
      const marker = `S11PERF${round}`
      await armLatency(source, { event: 'beforeinput', kind: 'text', marker, finalInput: marker.at(-1) })
      await source.pressSequentially(marker)
      await readLatency(page, 'markdown-input-echo', round, samples)
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await expect.poll(() => readFileSync(markdownPath, 'utf8').includes(marker)).toBe(true)
      const savedMarkdown = readFileSync(markdownPath, 'utf8')
      expect(savedMarkdown.split(marker)).toHaveLength(2)
      expect(savedMarkdown.replace(marker, '')).toBe(expectedMarkdown)
      expectedMarkdown = savedMarkdown
      await sampleMemory(`round-${round + 1}`)
    }

    await showAssistant(page)
    const group = page.getByRole('article', { name: '工具组', exact: true }).filter({ hasText: '1 次工具调用' })
    await group.getByText('1 次工具调用', { exact: true }).click()
    const tool = group.locator('.execution-timeline__card--tool').filter({ hasText: toolHeading })
    const toolSummary = tool.locator('summary')
    await armLatency(toolSummary, { event: 'click', kind: 'visible', selector: '.execution-timeline__card--tool .execution-timeline__blob' })
    await toolSummary.click()
    await readLatency(page, 'tool-expand-visible', null, samples)
    const readFull = tool.getByRole('button', { name: /读取完整内容/ })
    await armLatency(readFull, { event: 'click', kind: 'visible', marker: toolBody, selector: '.execution-timeline__card--tool .execution-timeline__content' })
    await readFull.click()
    await readLatency(page, 'tool-blob-visible', null, samples)

    const search = await searchHistory(page, earlyPhrase)
    await armLatency(search, { event: 'click', kind: 'visible', marker: '历史事件 14', selector: '.execution-timeline__search details summary' })
    await search.click()
    await readLatency(page, 'history-search-visible', null, samples)
    await expect(page.getByText(/历史事件 14/)).toBeVisible()

    const earlier = page.getByRole('button', { name: /读取更早记录/ })
    await armLatency(earlier, { event: 'click', kind: 'text', marker: '历史内容 9800',
      selector: '[data-execution-item="long-record-run:item-9800"]' })
    await earlier.click()
    await readLatency(page, 'history-earlier-page-visible', null, samples)
    await expect(page.locator('[data-execution-item="long-record-run:item-9800"]')).toBeVisible()
    observedFacts = (await page.evaluate(async id => window.desktopAPI!.execution!.timeline(id), active.conversationId)).cursor
    expect(observedFacts).toBe(eventCount)
    expect(await page.locator('[data-execution-item]').count()).toBeLessThanOrEqual(100)
    expect(await courseFacts(coursePath)).toEqual({ scenes: sceneCount, source: html('第 ' + rounds + ' 次修订') })
    await sampleMemory('before-reopen')
    await closeM20(app)
    ;({ app, page } = await launchFiles(fixture))
    page.on('pageerror', error => pageErrors.push(error.message))
    await chooseM20Workspace(app, page, workspace)
    const reopened = await page.evaluate(async input => {
      const api = window.desktopAPI!
      const markdown = await api.documents!.open(input.markdownPath)
      const course = await api.documents!.open(input.coursePath)
      const history = await api.execution!.timeline(input.conversationId)
      return { markdown, course, cursor: history.cursor }
    }, { markdownPath, coursePath, conversationId: active.conversationId })
    expect(reopened.markdown.model).toMatchObject({ kind: 'markdown', source: expectedMarkdown })
    expect(reopened.course.model.resources.glx).toBeDefined()
    expect(Buffer.from(reopened.course.model.resources.assets['p0.html']).toString()).toBe(html('第 ' + rounds + ' 次修订'))
    reopenedFacts = reopened.cursor
    expect(reopenedFacts).toBe(eventCount)
    await sampleMemory('reopened')
    expect(pageErrors).toEqual([])
    status = 'measured-and-correct'
    await persist()
    await info.attach('s11-long-record-performance', { path: evidencePath, contentType: 'application/json' })
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    status = 'failed'
    if (page) await page.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined)
    await persist()
    throw error
  } finally {
    if (app) await closeM20(app)
  }
})
