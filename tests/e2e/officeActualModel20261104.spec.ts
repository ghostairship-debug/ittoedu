import { _electron as electron, test, expect, type Page, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import { expectXlsxPreservedParts } from './helpers/xlsxPreservation'
import { configureActualOfficeModel as configure, runActualOfficeCard } from './helpers/actualOfficeModel'

test.use({ trace: 'off', video: 'off' })
const originals = {
  docx: 'output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx',
  xlsx: 'output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.xlsx',
  pptx: 'output/office-coedit-20261103/native/powerpoint-authored.pptx',
}
const names = { docx: '年度计划.docx', xlsx: '项目预算.xlsx', pptx: '项目汇报.pptx' }
async function replaceTitle(page: Page, from: string, to: string) {
  const stage = page.getByTestId('pptx-edit-surface').filter({ visible: true })
  await expect(stage).toContainText(from, { timeout: 45000 })
  await stage.getByText(from, { exact: true }).first().dblclick()
  await expect(stage.locator('[contenteditable="true"]').filter({ visible: true }).first()).toBeVisible()
  await page.keyboard.press('Control+A'); await page.keyboard.insertText(to); await page.keyboard.press('Escape')
}
async function selectWord(page: Page, editor: Locator) {
  const first = editor.getByRole('textbox', { name: '第 1 段', exact: true })
  await first.click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
}

for (const format of ['docx', 'xlsx', 'pptx'] as const) test(`actual model ${format}: human → AI → human → candidate → shared History → save → cold process`, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_OFFICE_REAL_API !== '1', 'Explicit actual-provider acceptance')
  test.setTimeout(900000)
  const key = process.env.TEAMOROUTER_API_KEY || execFileSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('TEAMOROUTER_API_KEY','User')"], { encoding: 'utf8' }).trim()
  if (!key) throw new Error('Authorized test provider credential unavailable')
  const base = resolve('output/office-complete-20261104/actual-model'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, format + '-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = names[format], file = join(workspace, name)
  copyFileSync(resolve(originals[format]), file)
  writeFileSync(join(workspace, '参考要求.txt'), '本轮参考要求：Word 第一段写“AI整理年度计划”，页眉写“年度执行计划 · AI复核”；Excel Data!B2 改为25，深改新增名称 ReviewBudget=Data!$B$2 以及 F5:F10 的0至100数值验证；PPT 第一页标题写“AI阶段标题”，Revenue图表第二个数值改为97，深改将标题现有两个animEffect的cTn.dur均改为1250，保持触发关系。其他原件内容保留。', 'utf8')
  const originalBytes = readFileSync(file), originalParts = unzipSync(originalBytes)
  const facts: Record<string, any> = { directory, workspace, file, format, status: 'running', phase: 'launch', provider: 'teamorouter', model: 'deepseek-flash', nativeOriginal: originals[format], runs: [] }
  const persist = () => writeFileSync(join(directory, 'model-evidence.json'), JSON.stringify(facts, null, 2))
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => typeof value === 'string' && !['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ELECTRON_RUN_AS_NODE'].includes(name.toUpperCase())))
  const executable = process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE?.trim()
  if (executable && !existsSync(executable)) throw new Error('Requested executable absent')
  const launch = () => electron.launch({ cwd: executable ? directory : resolve('.'), args: [...(executable ? [] : ['.']), '--user-data-dir=' + f.profile],
    env: { ...childEnv, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '0', ...(executable ? { COURSEWARE_COMPONENTS_DIR: join(directory, 'missing-components') } : {}) },
    ...(executable ? { executablePath: resolve(executable), timeout: 45000 } : {}) })
  let app = await launch(), page = await app.firstWindow(); page.setDefaultTimeout(20000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000))
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  const current = async () => {
    return page.evaluate(async ({ path, format }) => {
      const value = format === 'pptx'
        ? await window.desktopAPI.pptxPreview!({ type: 'pptx-preview.open', path, draft: true })
        : await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
      if (!value?.inspection || !value.history) throw new Error('Current Office snapshot or History absent')
      return { ...value, inspection: value.inspection, history: value.history }
    }, { path: file, format })
  }
  const inspector = async () => (await current()).inspection
  const cell = async (sheet: string, address: string) => {
    const state = await inspector(); if (state.format !== 'xlsx') throw new Error('Expected XLSX')
    return state.sheets.find(s => s.name === sheet)!.cells.find(c => c.cell === address)
  }
  const sendCard = (prompt: string, expectedTool: string) => runActualOfficeCard(page, prompt, expectedTool, facts, persist)
  try {
    facts.runtime = await app.evaluate(({ app }) => ({ pid: process.pid, packaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath, userData: app.getPath('userData') })); persist()
    await configure(page, key); await chooseM20Workspace(app, page, workspace)
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click()
    await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await m20Row(page, name).dblclick()
    let editor = page.locator(format === 'docx' ? '.office-word-editor' : format === 'xlsx' ? '.office-sheet-editor' : '.pptx-editor').filter({ visible: true })
    await expect(editor.getByRole('switch', { name: '自动保存', exact: true })).not.toBeChecked()
    facts.phase = 'human-before-ai'; persist()
    if (format === 'docx') {
      const first = editor.getByRole('textbox', { name: '第 1 段', exact: true }); await expect(first).toHaveText('Editable body before.', { timeout: 45000 })
      await first.fill('人工起草年度计划'); await selectWord(page, editor)
    } else if (format === 'xlsx') {
      await editor.getByRole('button', { name: 'Data', exact: true }).click()
      const input = page.getByRole('textbox', { name: 'Data!B2', exact: true }); await expect(input).toHaveValue('10.00', { timeout: 45000 })
      expect((await cell('Data', 'B2'))?.value).toBe(10)
      await input.fill('21'); await input.press('Enter'); await expect(editor).toHaveAttribute('aria-busy', 'false')
      await expect.poll(async () => (await cell('Data', 'B3'))?.value).toBe(26); await input.click()
    } else await replaceTitle(page, 'Complex original title', '人工阶段标题')
    expect(readFileSync(file)).toEqual(originalBytes)
    facts.phase = 'ordinary-model-edit'; persist()
    const regular = await sendCard(`这是已授权的实际共编验收，请先读取“参考要求.txt”，用office.inspect理解当前人工草稿，然后直接用office.edit完成本文件的普通修改：${format === 'docx' ? '只将第一段改为参考中的AI整理年度计划。' : format === 'xlsx' ? '只将Data工作表B2改为25，软件应保留合计和跨表公式并重算。' : '将第1页标题改为AI阶段标题，Revenue图表第二个数值改为97；此轮不改动画。'}不要覆盖原件或显式保存，不调用外部模型/本地Agent，不改其他文件。为留证请直接调用所需工具。成功后简短结束。`, 'office.edit')
    expect(regular.tools.some((tool: any) => tool.name === 'file.read' && JSON.stringify(tool.result).includes('参考要求'))).toBe(true)
    expect(readFileSync(file)).toEqual(originalBytes)
    facts.phase = 'human-continues'; persist()
    if (format === 'docx') {
      const first = editor.getByRole('textbox', { name: '第 1 段', exact: true }); await expect(first).toHaveText('AI整理年度计划')
      await first.fill('人工定稿年度计划'); await selectWord(page, editor)
    } else if (format === 'xlsx') {
      await expect.poll(async () => (await cell('Data', 'B2'))?.value).toBe(25)
      await expect.poll(async () => (await cell('Unchanged', 'B1'))?.value).toBe(50)
      const input = page.getByRole('textbox', { name: 'Data!B2', exact: true }); await input.fill('31'); await input.press('Enter')
      await expect(editor).toHaveAttribute('aria-busy', 'false')
      await expect.poll(async () => (await cell('Data', 'B3'))?.value).toBe(36); await input.click()
    } else await replaceTitle(page, 'AI阶段标题', '人工定稿标题')
    // Opening the card drains the actual editor input into the common owner.
    facts.phase = 'native-candidate-model-edit'; persist()
    const deep = await sendCard(`继续同一文件的深度修改。先office.inspect读取当前原稿与相关packagePart版本。${format === 'docx' ? '将现有页眉中的“NATIVE HEADER preserve”改为“年度执行计划 · AI复核”，保留人工定稿正文、批注、修订、浮动图片、页脚页码字段和所有关系。' : format === 'xlsx' ? '新增工作簿名称ReviewBudget，内容为Data!$B$2；在Data的F5:F10新增decimal、between、0到100的数据验证（允许空白），保留既有规则、图表、批注、合并、人工B2=31和公式。' : '仅将第1页标题已有两个animEffect各自cTn的dur改为1250，保持cTn id及全部触发/次序关系，保留人工定稿标题、图表97和第2页。'}此次必须验证正式候选通道：直接compute.run，sources指定当前Office文件，由软件冻结当前草稿，Python使用os.environ['GUOLING_INPUT_DIR']和['GUOLING_OUTPUT_DIR']，复制ZIP全部部件并只改变需要的XML，生成candidate.${format}；等待ready后用office.acceptCandidate，source逐字采用回执，expectedVersion和changes中的partVersion采用本次inspect回执。只改声明部件，未目标部件字节保持一致。不要用代码打开或写原件路径，不调用local.run或任何外部模型/Agent，不另行保存，不使用office.deepEdit代替此次候选验收。完成后简短结束。`, 'office.acceptCandidate')
    expect(deep.tools.some((tool: any) => tool.name === 'compute.run')).toBe(true)
    const candidate = deep.tools.find((tool: any) => tool.name === 'office.acceptCandidate' && tool.result?.kind === 'read')
    expect(candidate.result.data.saved).toBe(false)
    expect(readFileSync(file)).toEqual(originalBytes)
    facts.phase = 'shared-history-before-undo'; persist()
    if (format !== 'pptx') await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect(editor.getByRole('button', { name: '撤销', exact: true })).toBeEnabled()
    const after = await current(); expect(after.history.undoDepth).toBeGreaterThan(0)
    facts.phase = 'shared-history-undo'; persist()
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeEnabled()
    if (format !== 'pptx') await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await current()).history.redoDepth).toBeGreaterThan(0)
    const undoneSnapshot = await current(), undone = undoneSnapshot.inspection, undoneParts = unzipSync(undoneSnapshot.bytes)
    if (undone.format === 'docx') {
      expect(undone.paragraphs[0].text).toBe('人工定稿年度计划')
      for (const part of Object.keys(originalParts).filter(p => /^word\/header\d+\.xml$/.test(p))) expect(undoneParts[part]).toEqual(originalParts[part])
    }
    if (undone.format === 'xlsx') {
      expect(undone.sheets.find(s => s.name === 'Data')!.cells.find(c => c.cell === 'B2')?.value).toBe(31)
      expect(strFromU8(undoneParts['xl/workbook.xml'])).not.toContain('ReviewBudget')
      expect(strFromU8(undoneParts[undone.sheets.find(s => s.name === 'Data')!.part!])).not.toContain('F5:F10')
    }
    if (undone.format === 'pptx') { expect(undone.slides[0].shapes.find(s => s.name === 'title')?.text).toBe('人工定稿标题'); expect(undone.slides[0].animations?.filter(a => a.kind === 'animEffect').every(a => a.duration === '500')).toBe(true) }
    facts.phase = 'shared-history-redo'; persist()
    await editor.getByRole('button', { name: '重做', exact: true }).click()
    await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeDisabled()
    if (format !== 'pptx') await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await current()).history.redoDepth).toBe(0)
    facts.phase = 'explicit-save'; persist()
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator(format === 'pptx' ? '.pptx-editor__status' : '.office-leaf-status')).toHaveText('已保存')
    await expect.poll(() => Buffer.compare(readFileSync(file), originalBytes)).not.toBe(0)
    await expect.poll(async () => (await current()).draftDirty).toBe(false)
    const saved = inspectOfficeContent(readFileSync(file), format), finalParts = unzipSync(readFileSync(file))
    if (saved.format === 'docx') {
      expect(saved.paragraphs[0].text).toBe('人工定稿年度计划')
      const header = Object.keys(originalParts).find(p => /^word\/header\d+\.xml$/.test(p) && strFromU8(originalParts[p]).includes('NATIVE HEADER preserve'))!
      expect(strFromU8(finalParts[header])).toContain('年度执行计划 · AI复核')
      for (const part of Object.keys(originalParts)) if (!['word/document.xml', header].includes(part)) expect(finalParts[part], part).toEqual(originalParts[part])
    } else if (saved.format === 'xlsx') {
      expect(saved.sheets.find(s => s.name === 'Data')!.cells.find(c => c.cell === 'B3')).toMatchObject({ value: 36, formula: 'SUM(B2,5)' })
      expect(saved.sheets.find(s => s.name === 'Unchanged')!.cells.find(c => c.cell === 'B1')?.value).toBe(62)
      expect(strFromU8(finalParts['xl/workbook.xml'])).toContain('ReviewBudget')
      const data = saved.sheets.find(s => s.name === 'Data')!; const xml = strFromU8(finalParts[data.part!])
      expect(xml).toContain('F5:F10'); expect(xml).toContain('dataValidation')
      expectXlsxPreservedParts(originalParts, finalParts, ['xl/workbook.xml', data.part!])
    } else {
      expect(saved.slides[0].shapes.find(s => s.name === 'title')?.text).toBe('人工定稿标题')
      expect(saved.slides[0].shapes.find(s => s.chart)?.chart?.series[0].values[1].value).toBe(97)
      expect(saved.slides[0].animations?.filter(a => a.kind === 'animEffect').map(a => a.duration)).toEqual(['1250', '1250'])
      for (const part of Object.keys(originalParts)) if (part !== 'ppt/slides/slide1.xml' && !/\/(?:charts|embeddings)\//.test(part)) expect(finalParts[part], part).toEqual(originalParts[part])
    }
    facts.savedInspection = saved; facts.phase = 'cold-process'; persist()
    await page.screenshot({ path: join(directory, 'coediting-saved.png'), fullPage: true })
    const pid = app.process().pid; await closeM20(app); app = await launch(); page = await app.firstWindow(); page.setDefaultTimeout(20000)
    expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    await expect.poll(async () => (await current()).inspection).toEqual(saved)
    expect((await current()).history.undoDepth).toBeGreaterThan(0)
    facts.metrics = await app.evaluate(({ app }) => app.getAppMetrics().map(p => ({ type: p.type, memory: p.memory })))
    expect(errors).toEqual([]); facts.errors = errors; facts.status = 'passed'; facts.phase = 'complete'; persist()
    await m20Evidence(info, f, page, facts)
  } catch (error) {
    const safe = new Error((error instanceof Error ? error.message : String(error)).replaceAll(key, '[redacted]'))
    facts.status = 'failed'; facts.errors = errors.map(s => s.replaceAll(key, '[redacted]')); facts.failure = safe.message
    facts.failureStack = (error instanceof Error ? error.stack : String(error))?.replaceAll(key, '[redacted]'); persist()
    await m20Evidence(info, f, page, facts, safe); throw safe
  } finally { await closeM20(app) }
})
