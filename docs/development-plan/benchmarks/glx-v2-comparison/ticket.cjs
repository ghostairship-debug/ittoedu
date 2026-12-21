'use strict'
// One native workbook plus page edit on the visible, dirty four-source GLX.
// No retries. Only the ordinary composer sends. The meter observes real tools.
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { environment, channel } = require('./drive.cjs')
const { ledger } = require('./meters.cjs')
const model = 'gpt-6.2-sol'
const prompt = '请直接修改当前未保存的票房工程。读取工作簿 originals/票房数据.xlsx 的晚场表 A2，以编辑器里的最新张数为准，再加售两张，用 office.edit 更新 A2。然后用 project.edit 把第一页的标题改为“加售后共N张”，N 换成加售后的数字。保留联动和其余内容，保存这个工程，不另建文件，不联网。'
const now = () => new Date().toISOString()
async function main() {
  const [mode, runtime, destination] = process.argv.slice(2), live = mode === '--live'
  assert(process.env.AI_SCRATCH && (live ? destination && path.isAbsolute(destination) : mode === '--check'))
  const directory = fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'ticket-'))
  const base = live ? destination : path.join(directory, 'evidence')
  fs.mkdirSync(base)
  const workspace = path.join(base, 'workspace'), profile = path.join(directory, 'profile')
  fs.mkdirSync(workspace)
  const write = (name, data) => fs.writeFileSync(path.join(base, name + '.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
  environment('internal', false, directory)
  require('tsx/cjs')
  const repo = path.resolve(__dirname, '../../../..')
  process.chdir(repo)
  const { launchM20, chooseM20Workspace, closeM20 } = require(path.join(repo, 'tests/e2e/helpers/g20M20Harness.ts'))
  const { openProject, snapshot, showAssistant } = require(path.join(repo, 'tests/e2e/helpers/glxDesktopFiles.ts'))
  const { createGlxBytes, createGlxModel, readGlxModel } = require(path.join(repo, 'src/core/drivers/GlxV2Driver.ts'))
  const { projectDataToGlxModel } = require(path.join(repo, 'src/core/v2/glxDocumentModel.ts'))
  const { book, doc, ppt, dashboard, tickets, ticketProject, glx } = require(path.join(repo, 'tests/helpers/ticketProject.ts'))
  const { expect } = require('@playwright/test')
  const project = await ticketProject(directory), file = path.join(workspace, glx)
  fs.writeFileSync(file, await createGlxBytes(projectDataToGlxModel(project, createGlxModel({ title: project.manifest.title }))))
  const { app, page } = await launchM20({ directory, workspace, profile }, { runtimeRoot: runtime, oauthModel: model,
    oauthEffort: 'high', oauthNativeConcurrency: 'owner', windowTimeoutMs: 70000 })
  const disk = async () => {
    const { resources: { assets } } = await readGlxModel(file)
    return { sold: Number(tickets(assets[book]).A2), title: JSON.parse(Buffer.from(assets['.guoling/deck.json']).toString()).pages[0].title }
  }
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1680, 1030))
    await chooseM20Workspace(app, page, workspace)
    await openProject(page, glx)
    await showAssistant(page)
    const bridge = await channel(app, page, 'internal', model, workspace)
    const frame = file => page.locator('.glx-surface-block iframe.glx-frame[title="' + file + '"]')
    const source = frame(book), cell = source.contentFrame().locator('[data-cell="A2"]')
    const canvas = async sold => {
      await expect(cell).toHaveText(String(sold), { timeout: 15000 })
      for (const item of [doc, ppt]) {
        const body = frame(item).contentFrame().locator('body')
        await expect.poll(async () => (await body.textContent())?.replace(/[\s,，]/g, ''), { timeout: 15000 }).toContain(String(sold * 80))
      }
      await expect(frame(dashboard).contentFrame().locator('#sub')).toContainText('已售 ' + sold + ' / 200 张')
    }
    await expect(cell).toHaveText('135', { timeout: 20000 })
    const point = await cell.evaluate(el => {
      const r = el.getBoundingClientRect()
      return [(r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight]
    })
    const box = await source.boundingBox()
    await page.mouse.dblclick(box.x + box.width * point[0], box.y + box.height * point[1])
    const editor = page.getByRole('region', { name: '原件编辑' })
    const input = editor.getByLabel('单元格内容或公式')
    await expect(input).toHaveValue('135')
    const manual = 150, next = manual + 2
    await input.fill(String(manual))
    await editor.getByRole('button', { name: '完成', exact: true }).click()
    await canvas(manual)
    const composer = page.getByLabel('给果铃AI发消息', { exact: true })
    await composer.fill(prompt)
    await bridge.verify()
    const before = await snapshot(page, file)
    assert(before.dirty && (await disk()).sold === 135 && before.revision > 0)
    const send = page.getByRole('button', { name: '发送', exact: true }).first()
    await expect(send).toBeEnabled()
    if (!live) { console.log('No request. Ready on dirty revision', before.revision); return }
    const until = Date.now() + 300000
    write('sent-intent', { ...bridge.ids, model, fast: false, effort: 'high', subscriptionOnly: true, prompt, manual,
      at: now(), end: new Date(until).toISOString(), revision: before.revision })
    await page.evaluate(() => { window.__benchTurn = { log: [] } })
    await app.evaluate((_, x) => globalThis.__benchMeter.arm(x.base, x.until, x.model, x.prompt), { base, until, model, prompt })
    await send.click()
    let run
    do {
      await wait(450)
      run = await page.evaluate(() => window.__benchTurn)
      if (run.end) break
      const failure = await app.evaluate(() => globalThis.__benchMeter.status())
      if (failure || Date.now() >= until || fs.existsSync(path.join(base, 'stop-next'))) {
        if (run.id) await page.evaluate(id => window.desktopAPI.execution.stop(id), run.id)
        break
      }
    } while (Date.now() < until)
    const meter = await app.evaluate(() => globalThis.__benchMeter.stop())
    const evidence = ledger(base, model, meter, undefined, 1)
    const tools = run.id && await page.evaluate(async id => {
      const record = await window.desktopAPI.execution.run(id)
      return record.tools.map(t => ({ name: t.call.name, state: t.state, result: t.result?.kind, code: t.result?.code }))
    }, run.id)
    const after = await snapshot(page, file), actual = await disk()
    const result = { runId: run.id, status: run.status, end: run.end, meter, complete: evidence.complete, tools, actual,
      sameDocument: before.documentId === after.documentId && before.epoch === after.epoch, revision: after.revision, dirty: after.dirty }
    write('receipt', result)
    console.log(result)
    assert(run.status === 'completed' && evidence.complete && result.sameDocument && !after.dirty)
    for (const name of ['office.edit', 'project.edit']) assert(tools.some(t => t.name === name && t.result !== 'error'))
    assert.deepEqual(actual, { sold: next, title: '加售后共' + next + '张' })
    await canvas(next)
    write('verified', { at: now(), linkedRevenue: next * 80, sold: next, title: actual.title })
  } finally { await closeM20(app) }
}
main().catch(e => {
  if (process.argv[2] === '--check') console.error(e)
  else console.error('Stopped', e.code || e.name, e.stack?.match(/ticket\.cjs:\d+/)?.[0])
  process.exitCode = 1
})
