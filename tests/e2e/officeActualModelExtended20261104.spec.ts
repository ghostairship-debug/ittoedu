import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'
import { configureActualOfficeModel, runActualOfficeCard } from './helpers/actualOfficeModel'
import { expectXlsxPreservedParts } from './helpers/xlsxPreservation'

test.use({ trace: 'off', video: 'off' })
const wordNS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const sources = {
  docx: 'output/office-complete-20261104/word-furniture-ui/run-Tx9YVk/workspace/页眉页脚与格式复用.docx',
  xlsx: 'output/office-complete-20261104/actual-model/xlsx-COstVS/workspace/项目预算.xlsx',
}
const commentText = 'AI复核：请核对下一季度的交付日期。'
function comments(bytes: Uint8Array) {
  return new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['word/comments.xml']), 'application/xml')
}
function commentValue(bytes: Uint8Array) {
  const first = comments(bytes).getElementsByTagNameNS(wordNS, 'comment')[0]
  return Array.from(first.getElementsByTagNameNS(wordNS, 't')).map(node => node.textContent).join('')
}
function canonical(node: Node): unknown {
  if (node.nodeType === 3 || node.nodeType === 4) return /^\s*$/.test(node.nodeValue ?? '') && (node.parentNode as Element | null)?.localName !== 't' ? null : ['text', node.nodeValue]
  if (node.nodeType !== 1 && node.nodeType !== 9) return null
  const element = node as Element
  return [element.namespaceURI ?? '', element.localName ?? 'document', node.nodeType === 1 ? Array.from(element.attributes)
    .filter(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/').map(attr => [attr.namespaceURI ?? '', attr.localName, attr.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : [],
    Array.from(node.childNodes).map(canonical).filter(value => value !== null)]
}

for (const format of ['docx', 'xlsx'] as const) test(`actual model extension ${format}: ${format === 'docx' ? 'native comment after manual page furniture' : 'COUNTIF with human and AI dependencies'}`, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_OFFICE_REAL_API !== '1')
  test.setTimeout(600000)
  const key = process.env.TEAMOROUTER_API_KEY || execFileSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('TEAMOROUTER_API_KEY','User')"], { encoding: 'utf8' }).trim()
  if (!key) throw new Error('Authorized test provider credential unavailable')
  const root = resolve('output/office-complete-20261104/actual-model-extended'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, format + '-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = format === 'docx' ? '批注复核.docx' : '条件统计预算.xlsx', file = join(workspace, name)
  copyFileSync(resolve(sources[format]), file)
  const original = readFileSync(file), originalParts = unzipSync(original)
  const facts: Record<string, any> = { directory, workspace, file, format, source: resolve(sources[format]), sourceSha256: createHash('sha256').update(original).digest('hex'), status: 'running', phase: 'launch', provider: 'teamorouter', model: 'deepseek-flash', runs: [] }
  const persist = () => writeFileSync(join(directory, 'model-evidence.json'), JSON.stringify(facts, null, 2))
  let { app, page } = await launchM20(f, { visible: true }); page.setDefaultTimeout(20000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), file)
    if (!result?.inspection || !result.history) throw new Error('Office snapshot absent')
    return result
  }
  const cell = async (sheet: string, address: string) => { const state = (await snapshot()).inspection; if (state.format !== 'xlsx') throw new Error('Expected XLSX'); return state.sheets.find(s => s.name === sheet)!.cells.find(c => c.cell === address) }
  const idle = () => expect(page.locator(format === 'docx' ? '.office-word-editor' : '.office-sheet-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  try {
    facts.runtime = await app.evaluate(({ app }) => {
      const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path')
      return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'), buildInfo: JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'dist-electron/main/build-info.json'), 'utf8')) }
    }); persist()
    await configureActualOfficeModel(page, key); await chooseM20Workspace(app, page, workspace)
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await m20Row(page, name).dblclick()
    let editor = page.locator(format === 'docx' ? '.office-word-editor' : '.office-sheet-editor').filter({ visible: true })
    await expect(editor.getByRole('switch', { name: '自动保存', exact: true })).not.toBeChecked()
    facts.phase = 'manual-start'; persist()
    if (format === 'docx') {
      const first = editor.getByRole('textbox', { name: '第 1 段', exact: true }); await expect(first).toHaveText('Editable body before.', { timeout: 45000 })
      await first.fill('人工补充年度计划'); await first.click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
    } else {
      await editor.getByRole('button', { name: 'Data', exact: true }).click()
      const b2 = editor.getByRole('textbox', { name: 'Data!B2', exact: true }); await expect(b2).toHaveValue('31.00', { timeout: 45000 })
      await b2.fill('21'); await b2.press('Enter'); await idle()
      const target = editor.getByRole('textbox', { name: '转到单元格', exact: true }); await target.fill('H2'); await target.press('Enter')
      const formula = editor.getByRole('textbox', { name: '单元格内容或公式', exact: true }); await formula.fill('=COUNTIF($B$2:$B$3,">=25")'); await formula.press('Enter'); await idle()
      expect(await cell('Data', 'H2')).toMatchObject({ formula: 'COUNTIF($B$2:$B$3,">=25")', value: 1 })
      await editor.getByRole('textbox', { name: 'Data!H2', exact: true }).click()
    }
    expect(readFileSync(file)).toEqual(original)
    facts.phase = 'actual-model-extension'; persist()
    const prompt = format === 'docx'
      ? `请继续当前共同草稿，只将原件中第一个已有批注的文字改为“${commentText}”。先office.inspect理解当前人工正文、页眉页脚和批注结构，再精确读取comments部件版本。不能移动批注锚点、更改作者/日期/id、删除其他批注或改正文。使用正式候选通道：compute.run的sources指定当前Office文件，软件冻结草稿；Python只读os.environ['GUOLING_INPUT_DIR']里的输入，复制ZIP全部部件，保留所有批注格式和属性，只替换目标w:t文本，输出os.environ['GUOLING_OUTPUT_DIR']下candidate.docx。等待ready后office.acceptCandidate，source和expectedVersion/partVersion逐字用回执。未目标部件字节一致，不用office.deepEdit，不写原件路径、不显式保存、不调用local.run或外部Agent。完成后简短结束。`
      : '当前选区H2是我人工建立的COUNTIF条件统计，作为本次上下文但不限制写范围。请先office.inspect理解COUNTIF及SUM和跨表依赖，再用office.edit只把Data!B2改为25，让软件统一重算；然后inspect检查Data!H2为2、Data!B3为30、Unchanged!B1为50。不要改公式、不显式保存、不写其他文件、不调用外部Agent。完成后简短结束。'
    const run = await runActualOfficeCard(page, prompt, format === 'docx' ? 'office.acceptCandidate' : 'office.edit', facts, persist)
    if (format === 'docx') expect(run.tools.some((tool: any) => tool.name === 'compute.run')).toBe(true)
    await idle()
    const changed = await snapshot()
    if (format === 'docx') expect(commentValue(changed.bytes)).toBe(commentText)
    else { expect(await cell('Data', 'H2')).toMatchObject({ value: 2 }); expect(await cell('Data', 'B3')).toMatchObject({ value: 30 }); expect(await cell('Unchanged', 'B1')).toMatchObject({ value: 50 }) }
    expect(readFileSync(file)).toEqual(original)
    facts.phase = 'shared-history'; persist()
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    if (format === 'docx') expect(unzipSync((await snapshot()).bytes)['word/comments.xml']).toEqual(originalParts['word/comments.xml'])
    else { expect(await cell('Data', 'B2')).toMatchObject({ value: 21 }); expect(await cell('Data', 'H2')).toMatchObject({ value: 1 }) }
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeDisabled(); await idle()
    facts.phase = 'manual-continue-save'; persist()
    if (format === 'docx') await editor.getByRole('textbox', { name: '第 1 段', exact: true }).fill('人工确认批注后的年度计划')
    else { const b2 = editor.getByRole('textbox', { name: 'Data!B2', exact: true }); await b2.fill('31'); await b2.press('Enter'); await idle(); expect(await cell('Data', 'H2')).toMatchObject({ value: 2 }) }
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const saved = await snapshot(), bytes = readFileSync(file), finalParts = unzipSync(bytes)
    expect(saved.draftDirty).toBe(false); expect(Buffer.from(saved.bytes)).toEqual(bytes)
    if (format === 'docx') {
      expect(commentValue(bytes)).toBe(commentText)
      const before = comments(original), after = comments(bytes)
      const texts = Array.from(before.getElementsByTagNameNS(wordNS, 'comment')[0].getElementsByTagNameNS(wordNS, 't'))
      texts.forEach((node, index) => { node.textContent = index === 0 ? commentText : '' })
      expect(canonical(after)).toEqual(canonical(before))
      for (const part of Object.keys(originalParts)) if (!['word/document.xml', 'word/comments.xml'].includes(part)) expect(finalParts[part], part).toEqual(originalParts[part])
      if (saved.inspection.format !== 'docx') throw new Error('Expected DOCX')
      expect(saved.inspection.paragraphs[0].text).toBe('人工确认批注后的年度计划')
    } else {
      const state = saved.inspection; if (state.format !== 'xlsx') throw new Error('Expected XLSX')
      expect(await cell('Data', 'H2')).toMatchObject({ formula: 'COUNTIF($B$2:$B$3,">=25")', value: 2 })
      expect(await cell('Data', 'B3')).toMatchObject({ formula: 'SUM(B2,5)', value: 36 }); expect(await cell('Unchanged', 'B1')).toMatchObject({ formula: 'Data!B2*2', value: 62 })
      expectXlsxPreservedParts(originalParts, finalParts, [state.sheets.find(s => s.name === 'Data')!.part!])
    }
    facts.savedInspection = saved.inspection; facts.phase = 'cold-open'; persist()
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    await expect.poll(async () => (await snapshot()).inspection).toEqual(saved.inspection)
    expect((await snapshot()).history.undoDepth).toBeGreaterThan(0); expect(readFileSync(file)).toEqual(bytes); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; persist(); await m20Evidence(info, f, page, facts)
  } catch (error) { const safe = new Error((error instanceof Error ? error.message : String(error)).replaceAll(key, '[redacted]')); facts.status = 'failed'; facts.failure = safe.message; facts.errors = errors.map(value => value.replaceAll(key, '[redacted]')); persist(); await m20Evidence(info, f, page, facts, safe); throw safe }
  finally { await closeM20(app) }
})
