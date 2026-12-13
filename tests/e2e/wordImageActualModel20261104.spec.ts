import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { XMLSerializer } from '@xmldom/xmldom'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { configureActualOfficeModel, runActualOfficeCard } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

// Never retain credential-entry traces, videos or automatic failure screenshots.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
const alternativeText = 'AI确认的年度计划示意图'
const prompt = `只把当前选择的图片替代文字改为“${alternativeText}”，尺寸、位置及其他对象保持原样。请根据本条消息附带的图片对象引用定位，先用 office.inspect 核实当前共同草稿，再用 office.edit 完成修改。不要另行保存或写回磁盘，不修改其他文件，不调用外部模型、任何委派 Agent、local.run 或 compute.run。修改完成后简短结束。`
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const fixedSourceHash = 'b023450791165307c4a970ea68aae0a07bb6d30b3f77cdec64828606ea39bf77'
const fixedReceiptHash = '9e6525f8e2633bc030d39aad3cb65f2bb89bfefc64cdecd5809037d224bbbd57'
const imageName = 'word-image-direct-120x60.png', imagePart = 'word/media/guoling-image-1.png'
const imageHash = 'f7e7e2ad218d626e05c1f0122277b437b8c73efffa370b761a6256d9e515936a'

async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), load = createRequire(`${app.getAppPath()}/package.json`)
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    const buildInfoPath = path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json')
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'), buildInfo: BUILD_INFO,
      buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(buildInfoPath)).digest('hex') }
  })
}

test('actual model uses the selected Word image reference, changes only its alternative text, then shares History, manual sizing and save/cold', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_OFFICE_REAL_API !== '1', 'Explicit authorized actual-provider acceptance')
  test.setTimeout(600000)
  const source = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/workspace/行内图片拖动与页面缩放.docx')
  const receiptPath = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/evidence.json')
  const original = readFileSync(source), receiptBytes = readFileSync(receiptPath)
  expect(hash(original)).toBe(fixedSourceHash); expect(hash(receiptBytes)).toBe(fixedReceiptHash)
  expect(JSON.parse(receiptBytes.toString('utf8'))).toMatchObject({ status: 'passed', phase: 'complete', file: source })
  const root = resolve('output/office-complete-20261104/word-image-actual-model'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const fixture = { directory, workspace, profile: join(directory, 'profile') }, name = '图片对象引用实际模型.docx', file = join(workspace, name)
  copyFileSync(source, file)
  const sourcePackage = new OfficePackage(original), mainPart = sourcePackage.main(), serializer = new XMLSerializer()
  const sourceXml = sourcePackage.xml(mainPart), sourceDrawings = descendants(sourceXml, NS.word, 'drawing')
  expect(sourceDrawings).toHaveLength(2); expect(descendants(sourceDrawings[0], WP, 'anchor')).toHaveLength(1); expect(descendants(sourceDrawings[1], WP, 'inline')).toHaveLength(1)
  expect(hash(sourcePackage.parts[imagePart])).toBe(imageHash)
  const expected = {
    newImage: { index: 1, name: imageName, alternativeText, inline: true, sourcePart: imagePart, sourceSha256: imageHash,
      pixelWidth: 120, pixelHeight: 60, inspectionParagraphIndex: 5, nativeParagraphIndex: 6, afterText: 'Table below.', textOffset: 0,
      widthMillimeters: 50, heightMillimeters: 25, widthPoints: 50 * 72 / 25.4, heightPoints: 25 * 72 / 25.4, nativePointTolerance: 0.05 },
    originalInlineDrawingCount: 1, expectedInlineDrawingCount: 1, originalFloatingDrawingCount: 1, expectedFloatingDrawingCount: 1,
    onlyMainPartChanged: true, imageMediaUnchanged: true, imagePositionUnchanged: true,
  }
  const facts: Record<string, unknown> = { directory, workspace, file, format: 'docx', source, sourceSha256: fixedSourceHash, sourceReceipt: receiptPath, sourceReceiptSha256: fixedReceiptHash,
    provider: 'openai', model: 'gpt-6-luna', oauth: true, reasoningEffort: 'low', prompt, expected, runs: [], status: 'running', phase: 'launch', modelRequestSent: false }
  const redact = (value: unknown) => JSON.stringify(value, null, 2)
  const evidencePath = join(directory, 'model-evidence.json'), persist = () => writeFileSync(evidencePath, redact(facts) + '\n', 'utf8')
  const launch = async () => {
    const names = ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ELECTRON_RUN_AS_NODE'], withheld = names.map(name => [name, process.env[name]] as const)
    for (const name of names) delete process.env[name]
    try { return await launchM20(fixture, { visible: true, oauthEffort: 'low' }) }
    finally { for (const [name, value] of withheld) if (value !== undefined) process.env[name] = value }
  }
  let app: ElectronApplication | undefined, page: Page | undefined, settingsClosed = false, runId = ''
  const errors: string[] = []
  const editor = () => { if (!page) throw new Error('Desktop page absent'); return page.locator('.office-word-editor').filter({ visible: true }) }
  const picture = () => editor().locator('[data-word-image-index="1"] img')
  const idle = () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const current = async () => {
    if (!page) throw new Error('Desktop page absent')
    return page.evaluate(async path => {
      const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
      if (!state || state.inspection.format !== 'docx') throw new Error('Expected current DOCX snapshot')
      return { binding: state.binding, inspection: state.inspection, history: state.history, draftDirty: state.draftDirty, bytes: Array.from(state.bytes) }
    }, file)
  }
  type Snapshot = Awaited<ReturnType<typeof current>>
  const imageOf = (state: Snapshot) => {
    const paragraph = state.inspection.paragraphs.find(paragraph => paragraph.images?.some(image => image.index === 1))
    if (!paragraph) throw new Error('Selected original image is absent from the current inspection')
    const image = paragraph.images!.find(image => image.index === 1)!
    expect(paragraph.index).toBe(5); expect(image).toMatchObject({ name: imageName, part: imagePart, offset: 0 })
    return image
  }
  function preserved(bytes: Uint8Array, dimensions: 'original' | 'manual') {
    const actual = new OfficePackage(bytes), expectedPackage = new OfficePackage(original), expectedXml = expectedPackage.xml(mainPart)
    const target = descendants(expectedXml, NS.word, 'drawing')[1], inline = descendants(target, WP, 'inline')[0]
    descendants(inline, WP, 'docPr')[0].setAttribute('descr', alternativeText)
    if (dimensions === 'manual') {
      const transform = descendants(inline, NS.drawing, 'xfrm')[0]
      for (const extent of [descendants(inline, WP, 'extent')[0], children(transform, NS.drawing, 'ext')[0]]) {
        expect(extent).toBeDefined(); extent.setAttribute('cx', String(50 * 36000)); extent.setAttribute('cy', String(25 * 36000))
      }
    }
    // Only the target's description, and subsequently its two geometry fields,
    // may differ. Every other body node/attribute and every other part must match.
    expect(serializer.serializeToString(actual.xml(mainPart))).toBe(serializer.serializeToString(expectedXml))
    expect(Object.keys(actual.parts).sort()).toEqual(Object.keys(sourcePackage.parts).sort())
    for (const part of Object.keys(sourcePackage.parts).filter(part => part !== mainPart)) expect(actual.parts[part], part).toEqual(sourcePackage.parts[part])
    expect(descendants(actual.xml(mainPart), WP, 'inline')).toHaveLength(1); expect(descendants(actual.xml(mainPart), WP, 'anchor')).toHaveLength(1)
    expect(hash(actual.parts[imagePart])).toBe(imageHash)
  }
  const captureRun = async (): Promise<ExecutionRunRecord | undefined> => {
    if (!page) return undefined
    if (!runId && Array.isArray(facts.runs)) {
      const item: unknown = facts.runs[0]
      if (item && typeof item === 'object' && 'runId' in item && typeof item.runId === 'string') runId = item.runId
    }
    if (!runId) return undefined
    const run = await page.evaluate(id => window.desktopAPI.execution!.run(id), runId)
    if (run) {
      facts.run = run; facts.runId = run.runId; facts.modelElapsedMs = run.updatedAt - run.createdAt
      facts.toolCalls = run.tools.map(tool => ({ callId: tool.callId, requestId: tool.requestId, name: tool.call.name, input: tool.call.input, state: tool.state, result: tool.result, receiptTime: tool.receiptTime }))
      facts.requests = run.requests; persist()
    }
    return run ?? undefined
  }
  try {
    persist(); ({ app, page } = await launch()); page.on('pageerror', error => errors.push(error.message))
    const runtime = await runtimeIdentity(app); facts.runtime = runtime; expect(runtime.buildInfo.buildId).not.toBe('source-unbuilt'); persist()
    facts.modelConfiguration = await configureActualOfficeModel(page, 'low'); settingsClosed = true
    await chooseM20Workspace(app, page, workspace)
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await m20Row(page, name).dblclick(); await expect(picture()).toBeVisible({ timeout: 45000 })
    await expect(editor().getByRole('switch', { name: '自动保存', exact: true })).not.toBeChecked(); await idle()
    const before = await current(), initialImage = imageOf(before), beforeDepth = before.history.undoDepth
    expect(initialImage).toMatchObject({ width: 47.63, height: 23.82, alt: imageName }); expect(Uint8Array.from(before.bytes)).toEqual(Uint8Array.from(original))
    facts.initial = { binding: before.binding, history: before.history, paragraph: 5, image: initialImage }

    facts.phase = 'gui-image-reference'; persist()
    await editor().getByRole('tab', { name: '插入', exact: true }).click()
    await picture().scrollIntoViewIfNeeded(); await picture().click()
    await expect(editor().getByLabel('文档图片', { exact: true })).toHaveValue('1')
    const tools = page.getByRole('toolbar', { name: '选中内容快捷工具', exact: true })
    await tools.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: /^AI 修改：图片 2 ·/ })
    await expect(card).toBeVisible(); const restriction = card.getByRole('checkbox', { name: '仅修改此选区', exact: true })
    await expect(restriction).not.toBeChecked(); await expect(restriction).toBeDisabled()
    facts.card = { label: await card.getAttribute('aria-label'), strictDefault: await restriction.isChecked(), strictAvailable: await restriction.isEnabled() }
    await page.screenshot({ path: join(directory, 'selected-image-ai-card.png'), fullPage: true })
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    expect((await current()).history).toEqual(before.history); expect(readFileSync(file)).toEqual(original)

    facts.phase = 'actual-model-image-edit'; facts.modelRequestSent = true; persist()
    // The helper reopens the actual GUI card. The prompt deliberately supplies
    // neither image index nor name; those must come from the captured reference.
    const receipt = await runActualOfficeCard(page, prompt, 'office.edit', facts, persist)
    runId = String(receipt.runId)
    const run: ExecutionRunRecord | undefined = await captureRun()
    if (!run) throw new Error('Actual model run receipt missing')
    expect(run.status).toBe('completed'); expect(run.input.permission).toBe('workspace'); expect(run.requests.length).toBeGreaterThan(0)
    expect(run.input.selection.connection).toMatchObject({ provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } }); expect(run.input.selection.model).toBe('gpt-6-luna')
    expect(run.input.selection.parameters).toEqual({ reasoning: { effort: 'low' } })
    expect(run.requests.every(request => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    const context = run.input.fileContext, reference = context?.references.find(reference => resolve(reference.path) === file)
    expect(reference).toMatchObject({ scope: 'object', pinned: true, fileVersion: before.binding.fileVersion, bindingVersion: before.binding.bindingVersion,
      focus: { image: 1, paragraph: 5, part: imagePart, imageName } })
    expect(context?.officeCard).toMatchObject({ path: file, fileVersion: before.binding.fileVersion, bindingVersion: before.binding.bindingVersion, restrictToSelection: false })
    expect(context?.officeCard?.selection).toBeUndefined()
    expect(context?.openFiles.find(open => open.active && resolve(open.path) === file)?.focus).toMatchObject({ image: 1, paragraph: 5, part: imagePart })
    expect(reference?.fileVersion).toMatch(/^office-draft:/)
    const successfulEdits = run.tools.filter(tool => tool.call.name === 'office.edit' && tool.result?.kind === 'read')
    expect(successfulEdits).toHaveLength(1)
    const editInput = successfulEdits[0].call.input
    expect(editInput).toMatchObject({ content: { format: 'docx', edits: [{ type: 'imageSize', image: 1, width: 47.63, height: 23.82, alt: alternativeText }] } })
    if (!editInput || typeof editInput !== 'object' || !('path' in editInput) || typeof editInput.path !== 'string') throw new Error('The actual image edit has no file path')
    expect(resolve(workspace, editInput.path)).toBe(file)
    const inspectIndex = run.tools.findIndex(tool => tool.call.name === 'office.inspect' && tool.result?.kind === 'read'), editIndex = run.tools.indexOf(successfulEdits[0])
    expect(inspectIndex).toBeGreaterThanOrEqual(0); expect(inspectIndex).toBeLessThan(editIndex)
    expect(run.tools.filter(tool => ['local.run', 'compute.run', 'office.deepEdit', 'office.acceptCandidate', 'delegate.agent', 'delegate.readonly', 'delegate.resume', 'delegate.start'].includes(tool.call.name))).toEqual([])
    facts.capturedContext = context; persist()
    await expect(picture()).toHaveAttribute('alt', alternativeText); await idle()
    const applied = await current(); expect(imageOf(applied)).toEqual({ ...initialImage, alt: alternativeText }); expect(applied.history.undoDepth).toBe(beforeDepth + 1)
    preserved(Uint8Array.from(applied.bytes), 'original'); expect(readFileSync(file)).toEqual(original)
    facts.applied = { binding: applied.binding, history: applied.history, image: imageOf(applied), draftSha256: hash(Uint8Array.from(applied.bytes)), diskUnchanged: true }

    facts.phase = 'shared-history'; persist()
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(picture()).toHaveAttribute('alt', imageName); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    const undone = await current(); expect(undone.bytes).toEqual(before.bytes); expect(undone.history.undoDepth).toBe(beforeDepth)
    await editor().getByRole('button', { name: '重做', exact: true }).click(); await expect(picture()).toHaveAttribute('alt', alternativeText); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeDisabled(); await idle()
    const redone = await current(); expect(redone.bytes).toEqual(applied.bytes); expect(redone.history.undoDepth).toBe(beforeDepth + 1)
    facts.history = { before: before.history, applied: applied.history, undone: undone.history, redone: redone.history }

    facts.phase = 'manual-image-size'; persist()
    await editor().getByRole('tab', { name: '插入', exact: true }).click()
    await picture().click(); await expect(editor().getByLabel('文档图片', { exact: true })).toHaveValue('1')
    await editor().getByRole('tab', { name: '图片格式', exact: true }).click()
    await editor().getByRole('checkbox', { name: '锁定比例', exact: true }).uncheck()
    await editor().getByLabel('图片宽（毫米）', { exact: true }).fill('50'); await editor().getByLabel('图片高（毫米）', { exact: true }).fill('25')
    await expect(editor().getByLabel('图片替代文字', { exact: true })).toHaveValue(alternativeText)
    await editor().getByRole('button', { name: '应用图片尺寸', exact: true }).click()
    await expect.poll(() => picture().evaluate(element => {
      if (!(element instanceof HTMLImageElement)) throw new Error('Expected the real image element')
      return { width: element.style.width, height: element.style.height }
    })).toEqual({ width: '50mm', height: '25mm' }); await idle()
    const manual = await current(); expect(imageOf(manual)).toEqual({ ...initialImage, alt: alternativeText, width: 50, height: 25 }); expect(manual.history.undoDepth).toBe(beforeDepth + 2)
    preserved(Uint8Array.from(manual.bytes), 'manual'); expect(readFileSync(file)).toEqual(original)
    facts.manual = { binding: manual.binding, history: manual.history, image: imageOf(manual), draftSha256: hash(Uint8Array.from(manual.bytes)) }

    facts.phase = 'gui-save'; persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存')
    const saved = readFileSync(file), savedState = await current(); expect(savedState.draftDirty).toBe(false); expect(Uint8Array.from(savedState.bytes)).toEqual(Uint8Array.from(saved)); preserved(saved, 'manual')
    expect(hash(saved)).not.toBe(fixedSourceHash); expect(hash(readFileSync(source))).toBe(fixedSourceHash)
    facts.savedSha256 = hash(saved); facts.savedInspection = savedState.inspection; facts.preservedParts = Object.keys(sourcePackage.parts).filter(part => part !== mainPart)
    await page.screenshot({ path: join(directory, 'model-image-and-manual-size-saved.png'), fullPage: true })

    facts.phase = 'new-pid-cold-open'; persist()
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launch()); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    const coldRuntime = await runtimeIdentity(app); facts.coldRuntime = coldRuntime
    for (const property of ['packaged', 'execPath', 'appPath', 'userData', 'buildInfo', 'buildInfoSha256'] as const) expect(coldRuntime[property]).toEqual(runtime[property])
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(picture()).toBeVisible({ timeout: 45000 }); await expect(picture()).toHaveAttribute('alt', alternativeText)
    const cold = await current(); expect(cold.inspection).toEqual(savedState.inspection); expect(imageOf(cold)).toMatchObject({ width: 50, height: 25, alt: alternativeText }); expect(cold.history.undoDepth).toBe(beforeDepth + 2)
    expect(Uint8Array.from(cold.bytes)).toEqual(Uint8Array.from(saved)); preserved(Uint8Array.from(cold.bytes), 'manual'); expect(readFileSync(source)).toEqual(original); expect(errors).toEqual([])
    await picture().click()
    await editor().getByRole('tab', { name: '图片格式', exact: true }).click()
    await expect(editor().getByLabel('图片宽（毫米）', { exact: true })).toHaveValue('50'); await expect(editor().getByLabel('图片高（毫米）', { exact: true })).toHaveValue('25')
    await page.screenshot({ path: join(directory, 'model-image-cold.png'), fullPage: true })
    facts.cold = { binding: cold.binding, history: cold.history, image: imageOf(cold), bytesSha256: hash(Uint8Array.from(cold.bytes)) }
    facts.nativePlan = join(directory, 'native-plan.json'); facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; persist()
    writeFileSync(join(directory, 'native-plan.json'), redact({ version: 1, sourcePath: file, sourceSha256: hash(saved), expected }) + '\n', 'utf8')
    await m20Evidence(info, fixture, page, JSON.parse(redact(facts)) as Record<string, unknown>)
  } catch (error) {
    await captureRun().catch(() => undefined)
    const safe = new Error(error instanceof Error ? error.message : String(error))
    facts.status = 'failed'; facts.failure = safe.message; facts.failureStack = error instanceof Error ? error.stack : String(error); facts.errors = errors; facts.sourceUnchanged = hash(readFileSync(source)) === fixedSourceHash; persist()
    if (page && settingsClosed) await m20Evidence(info, fixture, page, JSON.parse(redact(facts)) as Record<string, unknown>, safe)
    await info.attach('Word image actual model evidence (redacted)', { path: evidencePath, contentType: 'application/json' })
    throw safe
  } finally { if (app) await closeM20(app) }
})
