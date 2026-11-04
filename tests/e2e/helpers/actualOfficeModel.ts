import { expect, type Page } from '@playwright/test'

const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
export async function configureActualOfficeModel(page: Page, key: string) {
  await page.getByRole('button', { name: '切换模型', exact: true }).click()
  await page.getByRole('button', { name: '管理模型与连接…', exact: true }).click()
  await page.getByText('连接详情', { exact: true }).click()
  await page.getByLabel('供应商标识', { exact: true }).fill('teamorouter')
  await page.getByLabel('账号标识', { exact: true }).fill('office-professional-acceptance')
  await page.getByLabel('API 地址', { exact: true }).fill('https://api.teamorouter.com/v1')
  await page.getByLabel('API Key', { exact: true }).fill(key)
  await page.getByRole('button', { name: '保存连接', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '连接设置已保存' })).toBeVisible()
  const settings = await page.evaluate(() => window.desktopAPI.executionSettings!.read())
  const connection = settings.connections.find(entry => entry.connection.accountId === 'office-professional-acceptance')!
  expect(connection.hasCredential).toBe(true)
  await page.getByRole('button', { name: '读取模型目录', exact: true }).click()
  await page.getByLabel('主力模型连接', { exact: true }).selectOption(connection.connection.id)
  await expect(page.getByLabel('主力模型', { exact: true }).locator('option[value="deepseek-flash"]')).toHaveCount(1, { timeout: 45000 })
  await page.getByLabel('主力模型', { exact: true }).selectOption('deepseek-flash')
  await page.getByRole('button', { name: '保存模型角色', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '模型角色已保存' })).toBeVisible()
  await page.getByRole('button', { name: '关闭模型连接设置', exact: true }).click()
}
export async function runActualOfficeCard(page: Page, prompt: string, expectedTool: string, facts: Record<string, any>, persist: () => void) {
    await page.evaluate(() => {
      (window as any).__officeRunUnsubscribe?.(); (window as any).__officeRunEvents = []
      ;(window as any).__officeRunUnsubscribe = window.desktopAPI.execution!.subscribe(event => (window as any).__officeRunEvents.push({ runId: event.runId, conversationId: event.conversationId, type: event.type, time: event.time }))
    })
    await page.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: /^AI 修改：/ })
    await expect(card.getByRole('checkbox', { name: '仅修改此选区', exact: true })).not.toBeChecked()
    await card.getByRole('textbox', { name: 'AI 修改要求', exact: true }).fill(prompt)
    await card.getByRole('button', { name: '发送', exact: true }).click()
    let runId = ''
    await expect.poll(async () => runId = await page.evaluate(() => (window as any).__officeRunEvents.find((e: any) => e.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
    const evidence: Record<string, any> = { runId, prompt, expectedTool, status: 'running', startedAt: new Date().toISOString() }
    facts.runs.push(evidence); persist()
    try {
      await expect.poll(async () => { const run = await page.evaluate(id => window.desktopAPI.execution!.run(id), runId); return run && terminal.has(run.status) ? run.status : null }, { timeout: 360000, intervals: [1000, 2000] }).not.toBeNull()
    } finally {
      const run = await page.evaluate(id => window.desktopAPI.execution!.run(id), runId)
      Object.assign(evidence, { status: run?.status, input: run?.input, tools: run?.tools.map(tool => ({ name: tool.call.name, input: tool.call.input, state: tool.state, result: tool.result })), requests: run?.requests, failure: run?.failure, finishedAt: new Date().toISOString() }); persist()
    }
    expect(evidence.status).toBe('completed')
    expect(evidence.input.permission).toBe('workspace')
    expect(evidence.input.fileContext.officeCard.restrictToSelection).toBe(false)
    expect(evidence.tools.some((tool: any) => tool.name === expectedTool && tool.result?.kind === 'read')).toBe(true)
    expect(evidence.tools.some((tool: any) => tool.name === 'office.inspect')).toBe(true)
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    return evidence
  }
