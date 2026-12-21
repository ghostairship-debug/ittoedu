import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { inspectHtmlSource, type HtmlSourceNode } from '../../src/shared/html/htmlSourceStructure'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { active } from './helpers/glxDesktopFiles'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { activateObservedPage, author, diskProject, observePageOriginals } from './helpers/creationRemediationAuthoring20261111'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { resolveOAuthAcceptanceSelection } from './helpers/oauthLunaLaunch'

type Case = {
  route: string
  prompt: string
  outputName: string
  pages: number
  inputs?: { source: string; name: string }[]
}

const root = resolve(__dirname, '../..')
const directory = process.env.GUOLING_CREATION_CLOCK_OUTPUT
const mode = process.env.GUOLING_CREATION_CLOCK_MODE
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })

// Read original run records once, outside the product, at the terminal event.
async function observeRuns(profile: string, ids: string[]) {
  const store = new ExecutionRunStore(join(profile, 'workbench-v2/runs'))
  const records = await Promise.all(ids.map(id => store.read(id)))
  return records.flatMap(run => run ? [{
    runId: run.runId, parent: run.delegatedBy?.runId, status: run.status,
    createdAt: run.createdAt, updatedAt: run.updatedAt,
    selectedModel: run.input.selection.model, parameters: run.input.selection.parameters,
    finalReply: run.status === 'completed' ? run.messages.filter(message => message.role === 'assistant'
      && typeof message.content === 'string' && message.content.trim()).at(-1)?.content : undefined,
    requests: run.requests.map(request => ({
      state: request.state, kind: request.kind, model: request.actualModel, firstContentWaitMs: request.firstContentWaitMs,
      input: request.usage?.inputTokens, output: request.usage?.outputTokens,
      reasoning: request.usage?.reasoningTokens, failure: request.failure && {
        kind: request.failure.kind, code: request.failure.code, httpStatus: request.failure.httpStatus,
      },
    })),
    tools: run.tools.map(tool => {
      const input = tool.call.input as Record<string, unknown>
      const request = input?.request as Record<string, unknown> | undefined
      return { name: tool.call.name, state: tool.state, at: tool.receiptTime,
        result: tool.result?.kind, action: input?.action, intent: input?.intent,
        outputPath: tool.call.name === 'file.write' ? input?.path ?? input?.name : undefined,
        scope: input?.scope ?? request?.scope, requestKind: request?.kind,
        replacements: request?.replacements ? Object.keys(request.replacements).length : undefined,
        template: input?.templateId, pageCount: Array.isArray(input?.pages) ? input.pages.length : undefined,
        operations: Array.isArray(input?.operations) ? input.operations.map(item => item.op) : undefined,
        error: tool.result?.kind === 'error' ? { code: tool.result.code, message: tool.result.message } : undefined }
    }),
    failure: run.failure?.message,
  }] : [])
}

async function coldReview(app: ElectronApplication, page: Page, workspace: string, sample: Case, out: string) {
  await chooseM20Workspace(app, page, workspace)
  await m20Row(page, sample.outputName).dblclick()
  const editor = active(page)
  await expect(editor).toBeVisible({ timeout: 45000 })
  const documentId = await editor.getAttribute('data-document-id')
  if (!documentId) throw new Error('GLX editor did not identify its document')
  const doc = await author(page, documentId)
  const bytes = readFileSync(join(workspace, sample.outputName))
  const fileVersion = createHash('sha256').update(bytes).digest('hex')
  const disk = await diskProject(bytes)
  expect(doc.project).toEqual(disk.project)
  expect(doc.members).toEqual(disk.members)
  expect(doc).toMatchObject({ dirty: false, saving: false, locked: false, saveError: null,
    binding: { kind: 'file', version: fileVersion } })
  const pages = []
  for (const [index, item] of doc.project.deck.pages.entries()) {
    const meta = { id: item.id, name: item.title, path: item.path,
      childCount: doc.project.canvas.blocks.filter(block => block.pageId === item.id).length }
    if (sample.route === 'template' && ![0, Math.floor(doc.project.deck.pages.length / 2), doc.project.deck.pages.length - 1].includes(index)) {
      pages.push(meta)
      continue
    }
    const navigation = await activateObservedPage(editor, doc.project, item.id)
    const stage = editor.locator('.glx-surface-page')
    const originals = await observePageOriginals(stage, doc.project)
    const screenshot = join(out, 'page-' + String(index + 1).padStart(2, '0') + '.png')
    await stage.screenshot({ path: screenshot, timeout: 20000 })
    pages.push({ ...meta, navigation, visibleText: originals.map(file => file.visibleText).join('\n'),
      editableText: originals.flatMap(file => file.paint.filter(text => text.range)
        .map(text => ({ path: file.path, range: text.range, text: text.text }))), screenshot })
  }
  const after = await author(page, documentId)
  expect(after.revision).toBe(doc.revision)
  expect(after.dirty).toBe(false)
  return { pid: await app.evaluate(() => process.pid), revision: doc.revision, fileVersion, humanEditingBlocked: doc.locked,
    projectId: doc.project.manifest.projectId, resourceIds: doc.members.map(member => member.path), pages }
}

// Source presence is an early measurement only. Reader content and editability
// are observed separately after a real cold open.
function populatedOriginals(project: ProjectData) {
  const substantive = (node: HtmlSourceNode): boolean => {
    if (['head', 'script', 'style', 'template', 'noscript'].includes(node.name)) return false
    if (node.kind === 'text') return !!node.value?.trim()
    return ['img', 'video', 'audio', 'canvas', 'svg', 'iframe'].includes(node.name) || node.children.some(substantive)
  }
  const populated = (path: string) => {
    const file = project.files[path]
    if (typeof file !== 'string') return !!file?.byteLength || project.manifest.media?.includes(path)
    return /\.html?$/i.test(path) ? inspectHtmlSource(file).roots.some(substantive) : !!file.trim()
  }
  return project.deck.pages.map(page => [page.path, ...project.canvas.blocks.filter(b => b.pageId === page.id).map(b => b.path)]
    .filter(populated).length)
}

test('normal creation request through persisted GLX and cold editor', async () => {
  test.skip(!directory || !['preflight', 'create', 'review'].includes(mode ?? ''), 'Explicit real-product sample or offline review only')
  const preflight = mode === 'preflight'
  const review = mode === 'review'
  const sample: Case = preflight ? { route: 'preflight', prompt: '', pages: 0, outputName: '' }
    : JSON.parse(readFileSync(process.env.GUOLING_CREATION_CLOCK_CASE!, 'utf8'))
  const base = resolve(directory!)
  mkdirSync(base, { recursive: true })
  const out = review ? resolve(process.env.GUOLING_CREATION_CLOCK_PRIOR!) : mkdtempSync(join(base, sample.route + '-'))
  const workspace = join(out, 'workspace'), fixture = { directory: out, workspace, profile: join(out, 'profile') }
  const runtimeRoot = resolve(process.env.GUOLING_CREATION_CLOCK_RUNTIME || root)
  const selection = resolveOAuthAcceptanceSelection(process.env.GUOLING_CREATION_CLOCK_MODEL || 'gpt-6-luna', 'high')
  const timeoutMs = Number(process.env.GUOLING_CREATION_CLOCK_TIMEOUT || 720000)
  test.setTimeout(timeoutMs + 300000)
  mkdirSync(workspace, { recursive: true })
  const evidence = join(out, 'evidence.json'), filename = join(workspace, sample.outputName)
  const facts: any = review ? JSON.parse(readFileSync(evidence, 'utf8'))
    : { route: sample.route, prompt: sample.prompt, targetPages: sample.pages, out, workspace, filename, ...selection, saves: [] }
  const persist = () => writeFileSync(evidence, JSON.stringify(facts, null, 2) + '\n')
  let app: ElectronApplication | undefined, page: Page | undefined
  try {
    if (!review) {
      for (const input of sample.inputs ?? []) {
        const destination = join(workspace, input.name)
        mkdirSync(dirname(destination), { recursive: true })
        copyFileSync(resolve(root, input.source), destination)
      }
      ;({ app, page } = await launchM20(fixture, { runtimeRoot, visible: true, oauthModel: selection.model,
        oauthEffort: selection.effort, oauthNativeConcurrency: 'owner', windowTimeoutMs: 60000 }))
      facts.creationPid = await app.evaluate(() => process.pid)
      facts.build = JSON.parse(readFileSync(join(runtimeRoot, 'dist-electron/main/build-info.json'), 'utf8'))
      await chooseM20Workspace(app, page, workspace)
      facts.configuration = await configureActualOfficeModel(page, selection.effort, selection.model)
      const assistant = page.getByRole('region', { name: '创作助手', exact: true })
      const config = assistant.getByRole('button', { name: '配置', exact: true })
      if (await config.isVisible()) await config.click()
      await page.getByRole('button', { name: /^权限：/ }).click()
      await page.getByRole('menu', { name: '权限模式', exact: true })
        .getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
      const input = assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
      await expect(input).toBeVisible()
      if (preflight) { facts.status = 'ready-without-submission'; return }
      const logPath = join(out, 'host-events.jsonl')
      writeFileSync(logPath, '')
      await app.evaluate(async ({ app }, filename) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        const fs = process.getBuiltinModule('node:fs')
        const add = (value: unknown) => fs.appendFileSync(filename, JSON.stringify(value) + '\n')
        const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
        const last = new Map<string, boolean>()
        const execution = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
        execution.events.subscribe((event: any) => {
          if (['tool', 'run.state', 'run.end'].includes(event.type)) add({
            type: event.type, runId: event.runId, at: event.time, status: event.data?.status, name: event.data?.toolName,
            response: event.type === 'run.end' ? event.data?.text : undefined })
        })
        host.subscribeEvents((event: any) => {
          const head = event.head ?? event.snapshot
          if (!head) return
          const locked = head.humanEditingBlocked === true
          if (last.get(head.documentId) !== locked) {
            last.set(head.documentId, locked)
            add({ type: 'lock', documentId: head.documentId, revision: head.revision, locked, at: Date.now() })
          }
        })
        host.subscribeSaves((save: any) => {
          if (save.status === 'saved' && save.savedBinding?.path) add({ type: 'save', at: save.time, path: save.savedBinding.path,
            revision: save.savedRevision, currentRevision: save.currentRevision, documentId: save.documentId, saveId: save.saveId,
            projectId: save.savedBinding.projectId, fileVersion: save.savedBinding.fileVersion })
        })
      }, logPath)
      await input.fill(sample.prompt)
      const send = assistant.getByRole('button', { name: '发送', exact: true })
      await send.evaluate(button => button.addEventListener('click', () => {
        ;(window as any).__clockSubmittedAt = Date.now()
      }, { capture: true, once: true }))
      await send.click()
      facts.submittedAt = await page.evaluate(() => (window as any).__clockSubmittedAt)
      facts.status = 'running'; persist()
      const events = () => readFileSync(logPath, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line))
      const checkedSaves = new Set<string>()
      const rootEnded = async () => {
        const rows = events()
        const pending = rows.filter(event => event.type === 'save' && resolve(event.path).toLowerCase() === filename.toLowerCase()
          && !checkedSaves.has(event.saveId))
        const latestSave = pending.at(-1)
        if (sample.route === 'freeform' && !facts.firstFullSave && latestSave) {
          for (const event of pending) checkedSaves.add(event.saveId)
          const bytes = readFileSync(filename)
          // Revision belongs to the Session, not the container manifest. Only
          // attribute the captured bytes to their own published save receipt.
          const version = createHash('sha256').update(bytes).digest('hex')
          const current = version === latestSave.fileVersion ? await diskProject(bytes) : undefined
          const project = current?.project
          const missed = current ? pending.slice(0, -1) : pending
          if (missed.length) {
            facts.unobservedSaveIds = [...facts.unobservedSaveIds ?? [], ...missed.map(event => event.saveId)]
            persist()
          }
          if (project && project.deck.pages.length === sample.pages && project.manifest.projectId === latestSave.projectId) {
            const savedCopy = join(out, 'first-saved-r' + latestSave.revision + '-' + version.slice(0, 12) + '.glx')
            if (!existsSync(savedCopy)) writeFileSync(savedCopy, bytes, { flag: 'wx' })
            const pageObjectCounts = populatedOriginals(project)
            const snapshot = { ...latestSave, pages: project.deck.pages.length, pageObjectCounts, savedCopy,
              basis: 'Observed published source files and placed originals. Dynamic-only content requires cold review.' }
            facts.firstPageCountMatch ??= snapshot
            // A page count and a partial draft are useful observations but do not establish six populated slides.
            if (pageObjectCounts.some((count: number) => count > 0)) facts.firstContentSave ??= snapshot
            if (pageObjectCounts.every((count: number) => count > 0)) facts.firstFullSave = snapshot
            persist()
          }
        }
        const rootId = rows.find(event => event.runId)?.runId
        return rows.some(event => event.runId === rootId && event.type === 'run.end')
      }
      try {
        const deadline = facts.submittedAt + timeoutMs
        while (!await rootEnded() && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, Math.min(1000, deadline - Date.now())))
        }
        if (!await rootEnded()) {
          const rootId = events().find(event => event.runId)?.runId
          if (rootId) {
            facts.stopRequestedAt = Date.now(); persist()
            await page.evaluate(id => window.desktopAPI.execution!.stop(id), rootId).catch(() => undefined)
            await expect.poll(rootEnded, { timeout: 10000, intervals: [100, 500] }).toBe(true).catch(() => undefined)
          }
          throw new Error('Observation deadline reached before natural model handoff')
        }
        const finalSave = events().filter(event => event.type === 'save' && resolve(event.path).toLowerCase() === filename.toLowerCase()).at(-1)
        if (finalSave) {
          await expect.poll(() => events().filter(event => event.type === 'lock' && event.documentId === finalSave.documentId).at(-1)?.locked,
            { timeout: 15000, intervals: [100, 500] }).toBe(false)
        }
      } finally {
        const rows = events()
        facts.saves = rows.filter(event => event.type === 'save')
        facts.locks = rows.filter(event => event.type === 'lock')
        facts.ends = rows.filter(event => event.type === 'run.end')
        const ids = [...new Set<string>(rows.map(event => event.runId).filter(Boolean))]
        facts.runs = await observeRuns(fixture.profile, ids)
        persist()
      }
      facts.terminalObservedAt = Date.now()
      facts.modelTerminalStatus = facts.runs.find((run: any) => !run.parent)?.status
      facts.status = facts.modelTerminalStatus
      persist()
      expect(existsSync(filename), 'Actual requested deliverable').toBe(true)
      const matching = facts.saves.filter((save: any) => resolve(save.path).toLowerCase() === filename.toLowerCase())
      const receipt = matching.at(-1)
      facts.savedAt = receipt?.at ?? statSync(filename).mtimeMs
      facts.savedAtSource = receipt ? 'document owner final save' : 'final generated file mtime'
      facts.requestToSavedMs = facts.savedAt - facts.submittedAt
      if (receipt) {
        const unlock = facts.locks.filter((event: any) => event.documentId === receipt.documentId).at(-1)
        facts.editabilityAtHandoff = unlock
        if (unlock && !unlock.locked) facts.requestToEditableMs = Math.max(facts.savedAt, unlock.at) - facts.submittedAt
      }
      expect(facts.requestToSavedMs).toBeGreaterThanOrEqual(0)
      persist()
      await closeM20(app); app = undefined; page = undefined
    }
    ;({ app, page } = await launchM20(fixture, { runtimeRoot, visible: true }))
    facts.coldBuild = JSON.parse(readFileSync(join(runtimeRoot, 'dist-electron/main/build-info.json'), 'utf8'))
    expect(await app.evaluate(() => process.pid)).not.toBe(facts.creationPid)
    facts.cold = await coldReview(app, page, workspace, sample, out)
    facts.coldReviewedAt = Date.now()
    const saved = facts.saves?.filter((save: any) => resolve(save.path).toLowerCase() === filename.toLowerCase()).at(-1)
    if (saved?.fileVersion) expect(facts.cold, 'Cold editor opened the published owner revision').toMatchObject({
      revision: saved.revision, projectId: saved.projectId, fileVersion: saved.fileVersion,
    })
    expect(facts.cold.pages).toHaveLength(sample.pages)
    facts.status = 'cold-opened-awaiting-content-review'
    const rootRun = facts.runs?.find((run: any) => !run.parent)
    if (rootRun) {
      const summary = { revision: facts.cold.revision, creationPid: facts.creationPid, coldPid: facts.cold.pid,
        creationBuild: facts.build?.buildId, coldBuild: facts.coldBuild?.buildId,
        firstFullSave: facts.firstFullSave, firstContentSave: facts.firstContentSave, firstPageCountMatch: facts.firstPageCountMatch,
        pages: facts.cold.pages.length, submittedAt: facts.submittedAt, savedAt: facts.savedAt,
        unlockedAt: facts.editabilityAtHandoff?.at, rootEndedAt: facts.ends.find((event: any) => event.runId === rootRun.runId)?.at,
        requestToSavedMs: facts.requestToSavedMs, requestToEditableMs: facts.requestToEditableMs,
        finalReply: rootRun.finalReply, naturalStatus: rootRun.status }
      writeFileSync(join(out, 'measurement-summary.json'), JSON.stringify(summary, null, 2) + '\n')
    }
  } catch (error) {
    facts.observationError = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    persist()
    if (app) await closeM20(app)
  }
})
