import { test, expect, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { addExcelTrial } from './helpers/acceptanceExcel'
import { deliverAcceptancePage } from './helpers/acceptancePage'
import { creationRunUsage } from './helpers/creationRunUsage'
import { submitHtmlDraft } from './helpers/submitHtmlDraft'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

async function observe(page: Page) {
  await page.evaluate(() => {
    const seen = (window as any).__realRun = { ids: [] as string[], first: {} as Record<string, number> }
    window.desktopAPI.execution!.subscribe(event => {
      if (event.runId && !seen.ids.includes(event.runId)) seen.ids.push(event.runId)
      seen.first[event.type] ??= Date.now()
    })
  })
}

test('one real authoring attempt with an isolated workspace and no provider fallback', async ({}, info) => {
  const base = process.env.ACC_BASE, name = process.env.GUOLING_CREATION_CASE
  test.skip(!name || !base || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  test.setTimeout(540_000)
  if (!name || !base || !/^(rain|port|trial)-[AB](-[a-z0-9]+)?$/.test(name)) return
  const [task, arm] = name.split('-'), dir = join(base, name)
  const spec = JSON.parse(readFileSync(join(base, 'cases.json'), 'utf8'))[task]
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'empty.txt'), '')
  if (task === 'trial' && arm === 'B') copyFileSync(join(base, 'inputs', '报名.xlsx'), join(workspace, '报名.xlsx'))
  if (task === 'port') copyFileSync(join(base, 'inputs', 'harbor.png'), join(workspace, 'harbor.png'))
  const path = join(dir, 'run.json')
  if (existsSync(path)) throw new Error('This attempt already has a receipt. Do not replay it.')
  mkdirSync(dir)
  const marks: Record<string, number> = { start: Date.now() }
  const result: Record<string, any> = { name, marks, software: 'web-authoring', arm, prompt: spec.prompt, actions: [] }
  const persist = () => writeFileSync(path, JSON.stringify(result, null, 2))
  persist()
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') },
    { oauthEffort: 'high', oauthModel: 'gpt-6-luna', windowTimeoutMs: 60000 })
  try {
    const model = await page.evaluate(async () => {
      const settings = await window.desktopAPI.executionSettings!.read()
      const role = settings.profile.roles.conversation!, owner = settings.connections.find(item => item.connection.id === role.connectionId)!
      const reasoning = role.parameters?.reasoning
      const effort = reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning) ? reasoning.effort : undefined
      return { model: role.model, effort, provider: owner.connection.provider,
        protocol: owner.connection.protocol, enabled: owner.hasCredential && !owner.revoked }
    })
    result.model = model
    expect(model).toMatchObject({ model: 'gpt-6-luna', effort: 'high', provider: 'openai', protocol: 'chatgpt-responses', enabled: true })
    await chooseM20Workspace(app, page, workspace)
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    const message = assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
    await expect(message).toBeEditable({ timeout: 20000 })
    await expect(message).toHaveValue('')
    await observe(page)
    marks.ready = Date.now()
    if (task === 'trial' && arm === 'B') {
      const workbook = join(base, 'inputs', 'workbook.txt')
      if (existsSync(workbook)) {
        result.prompt += '\n\n' + readFileSync(workbook, 'utf8').trimEnd()
        result.actions.push('附原表逐格文本')
      }
      const data = await addExcelTrial(app, page, workspace)
      result.actions.push(...data.actions)
      result.prompt += '\n\n' + data.draft
    }
    if (task === 'port') {
      await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, join(workspace, 'harbor.png'))
      await assistant.getByRole('button', { name: '添加参考资料', exact: true }).click()
      await page.getByRole('menuitem', { name: /添加附件/ }).click()
      await expect(assistant.getByRole('button', { name: /查看引用与附件.*harbor|移除附件 harbor\.png/ }).first()).toBeVisible({ timeout: 25000 })
      result.actions.push('添加参考资料', '添加附件', '选择原图')
    }
    await message.fill(result.prompt)
    const send = assistant.getByRole('button', { name: '发送', exact: true })
    await expect(send).toBeEnabled()
    result.actions.push('输入需求', arm === 'A' ? '发送' : '调用独立网页接口（实验）')
    marks.submit = Date.now(); persist()
    if (arm === 'A') await send.click()
    else await submitHtmlDraft(message, workspace)
    await expect.poll(() => page.evaluate(() => (window as any).__realRun.ids.length), { timeout: 24000 }).toBeGreaterThan(0)
    const runId = result.runId = await page.evaluate(() => (window as any).__realRun.ids[0] as string)
    persist()
    const current = () => page.evaluate(id => window.desktopAPI.execution!.run(id), runId)
    let record: ExecutionRunRecord | null = null
    const terminal = new Set(['failed', 'completed', 'partial', 'stopped', 'interrupted'])
    while (Date.now() - marks.submit < 360000) {
      record = await current()
      if (record && terminal.has(record.status)) break
      if (record && record.requests.length > 0) {
        result.progress = { status: record.status, requests: record.requests.length, tools: record.tools.length, at: Date.now() }
        persist()
      }
      await page.waitForTimeout(800)
    }
    if (!record || !terminal.has(record.status)) {
      result.timeLimit = true
      record = await page.evaluate(id => window.desktopAPI.execution!.stop(id), runId)
    }
    marks.finished = Date.now()
    if (!record) throw new Error('No final record')
    result.observed = await page.evaluate(() => (window as any).__realRun)
    const runs = await page.evaluate(ids => Promise.all(ids.map((id: string) => window.desktopAPI.execution!.run(id))), result.observed.ids as string[])
    result.runs = runs.filter((run): run is ExecutionRunRecord => !!run).map(run => ({
      ...creationRunUsage(run), parent: run.delegatedBy, started: run.createdAt, ended: run.updatedAt,
      timings: run.requests.map(request => ({ timing: request.timing, firstContentWaitMs: request.firstContentWaitMs, finishReason: request.finishReason })),
      tools: run.tools.map(tool => ({ name: tool.call.name, state: tool.state })), failure: run.failure?.message?.slice(0,450)
    }))
    result.status = record.status
    result.requestedOutput = record.input.directOutput ?? 'ordinary'
    expect(result.requestedOutput).toBe(arm === 'A' ? 'ordinary' : 'html')
    if (record.input.directOutput === 'html') {
      const submitted = record.messages.slice(0,record.initialMessageCount).map(({role,content})=>({
        role, content: Array.isArray(content) ? content.map(item => {
          if (!item || typeof item !== 'object' || Array.isArray(item) || item.type !== 'image_url') return item
          const image = item.image_url
          return {type:'image_url', bytes:image && typeof image==='object' && !Array.isArray(image) && typeof image.url==='string'
            ? Buffer.from(image.url.split(',')[1] ?? '', 'base64').length : null}
        }) : content,
      }))
      writeFileSync(join(dir, 'initial-messages.json'), JSON.stringify(submitted,null,2))
    }
    const response = record.messages.filter(m => m.role === 'assistant' && typeof m.content === 'string').map(m => m.content)
    writeFileSync(join(dir,'replies.json'), JSON.stringify(response))
    result.replyLengths = response.map(value => typeof value === 'string' ? value.length : 0)
    persist()
    if (record.status !== 'completed') throw new Error('Attempt ended: ' + record.status + ' ' + (record.failure?.message ?? '').slice(0,300))
    if (arm === 'A') {
      const adopt = assistant.getByRole('button', { name: /^作为网页打开/ })
      await expect(adopt.first()).toBeVisible({ timeout: 9000 })
      if (await adopt.count() !== 1) throw new Error('Multiple alternatives require a selection')
      await adopt.first().click()
      result.actions.push('作为网页打开')
    }
    const editor = page.locator('section.lesson-document-editor--html:visible')
    await editor.waitFor({ timeout: 20000 })
    const draft = await page.evaluate(async () => (await window.desktopAPI.documents!.list()).find(doc => doc.binding.kind === 'untitled' && doc.model.kind === 'text'))
    if (!draft) throw new Error('No independent draft was opened')
    marks.opened = Date.now()
    result.document = { id: draft.documentId, dirty: draft.dirty, undoDepth: draft.undoDepth, revision: draft.revision }
    persist()
    result.delivery = await deliverAcceptancePage(app, page, draft.documentId, dir)
    marks.delivered = Date.now()
    persist()
    expect(result.delivery.ok).toBe(true)
  } catch (error) {
    result.error = (error instanceof Error ? error.message : String(error)).slice(0,680)
    persist()
    await page.screenshot({ path: join(dir, 'failure.png'), timeout: 4000, scale: 'css' }).catch(() => {})
    throw error
  } finally { await closeM20(app); marks.closed = Date.now(); persist() }
})
