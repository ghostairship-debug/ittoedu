import { expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { addExcelTrial } from './helpers/acceptanceExcel'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('time Excel trial preparation through the filled unsent draft', async ({}, info) => {
  const base = process.env.ACC_BASE, label = process.env.TRIAL_TIMING
  if (!base || !label || !['before', 'after'].includes(label)) return test.skip()
  test.setTimeout(120_000)
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'empty.txt'), '')
  copyFileSync(join(base, 'inputs', '报名.xlsx'), join(workspace, '报名.xlsx'))
  const prompt = JSON.parse(readFileSync(join(base, 'cases.json'), 'utf8')).trial.prompt
  const built = statSync(resolve(__dirname, '../../dist-electron/main/workbench/office/xlsxTrialSeries.js')).mtime.toISOString()
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  try {
    await chooseM20Workspace(app, page, workspace)
    const message = page.getByRole('region', { name: '创作助手', exact: true })
      .getByRole('textbox', { name: '给果铃AI发消息', exact: true })
    await expect(message).toBeEditable({ timeout: 20_000 })
    await expect(message).toHaveValue('')
    const startedAt = new Date().toISOString()
    const watch = await page.evaluateHandle(() => {
      const start = performance.now()
      const marks: Record<string, number> = { ready: 0 }
      const mark = (key: string) => { marks[key] ??= Math.round((performance.now() - start) * 10) / 10 }
      const observe = new MutationObserver(() => {
        if (!marks.opened && document.querySelector<HTMLInputElement>('[aria-label="原表!C3"]')?.value === '23') mark('opened')
        if (!marks.selected && document.querySelector('.office-xlsx-selection-status[title="H1:I4"]')) mark('selected')
        if (marks.clicked && document.querySelector('button[aria-label^="查看引用与附件 · 试算-C3.html"]')
          && document.querySelector<HTMLTextAreaElement>('textarea[aria-label="给果铃AI发消息"]')?.value.includes('试算-C3.html')) {
          mark('attached')
          observe.disconnect()
        }
      })
      observe.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'aria-label', 'value'] })
      document.addEventListener('click', event => {
        if ((event.target as Element).closest('button')?.textContent?.trim() === '放入消息') mark('clicked')
      }, true)
      return { marks, mark }
    })
    const text = readFileSync(join(base, 'inputs', 'workbook.txt'), 'utf8').trimEnd()
    const trial = await addExcelTrial(app, page, workspace)
    const full = [prompt, text, trial.draft].join('\n\n')
    await message.fill(full)
    const marksMs = await watch.evaluate(({ marks, mark }) => { mark('filled'); return marks })
    await expect(message).toHaveValue(full)
    const keys = ['ready', 'opened', 'selected', 'clicked', 'attached', 'filled']
    const intervalsMs = Object.fromEntries(keys.slice(1).map((name, i) =>
      [keys[i] + 'To' + name[0].toUpperCase() + name.slice(1), Math.round((marksMs[name] - marksMs[keys[i]]) * 10) / 10]))
    const result = { label, startedAt, seriesBuildTime: built, oauth: false, sent: false, marksMs, intervalsMs,
      elapsedMs: marksMs.filled, draftLength: full.length, actions: [...trial.actions, '填入题面和原表逐格文本'], referenceSummary: trial.referenceSummary }
    console.log(result)
    expect(Object.keys(marksMs)).toEqual(keys)
    writeFileSync(join(base, 'timing', 'ui-' + label + '.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
  } finally { await closeM20(app) }
})

test('export the labelled Excel trial from the unsent draft for revision 7969', async ({}, info) => {
  const base = process.env.ACC_BASE
  if (!base || process.env.TRIAL_TIMING !== 'export') return test.skip()
  test.setTimeout(120_000)
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  copyFileSync(join(base, 'inputs', '报名.xlsx'), join(workspace, '报名.xlsx'))
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  try {
    await chooseM20Workspace(app, page, workspace)
    const readerLabel = '乙班人数'
    const trial = await addExcelTrial(app, page, workspace, readerLabel)
    await page.getByRole('button', { name: trial.referenceSummary, exact: true }).click()
    const panel = page.getByRole('dialog', { name: '引用与附件', exact: true })
    await expect(panel.getByText(trial.attachment, { exact: true })).toBeVisible()

    // Read the actual persisted selection, including the representation chosen by the composer.
    const reference = () => page.evaluate(async ({ folder, draft }) => {
      const api = window.desktopAPI.execution!
      const { workspace } = await api.workspace(folder)
      const chats = await api.conversations(workspace.workspaceId)
      // The TSV has CRLF rows in storage; the textarea returns LF.
      const unsent = chats.find(chat => chat.inputDraft.replaceAll('\r\n', '\n') === draft && chat.messages.length === 0)
      return unsent?.inputAttachments.length === 1 ? unsent.inputAttachments[0] : null
    }, { folder: workspace, draft: trial.draft })
    await expect.poll(reference).toBeTruthy()
    const ref = await reference()
    if (!ref) throw Error('未找到本次草稿的试算附件')
    const exported = await page.evaluate(async ({ attachmentId, representationId }) => {
      const file = await window.desktopAPI.attachments!.readRepresentation(attachmentId, representationId)
      const html = new DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'text/html')
      return { name: file.snapshot.name, bytes: Array.from(file.bytes),
        label: html.querySelector('input[type="number"]')?.closest('label')?.textContent?.trim(),
        slider: html.querySelector('input[type="range"]')?.getAttribute('aria-label') }
    }, ref)
    expect(exported.name).toBe(trial.attachment)
    expect(exported.label).toBe(readerLabel)
    expect(exported.slider).toBe('调整' + readerLabel)
    const assets = join(base, 'revised', '7969', 'source', 'assets')
    mkdirSync(assets, { recursive: true })
    const path = join(assets, trial.attachment)
    writeFileSync(path, Buffer.from(exported.bytes), { flag: 'wx' })
    console.log({ path, bytes: exported.bytes.length, readerLabel, actions: trial.actions, sent: false })
  } finally { await closeM20(app) }
})
