import { expect, type Page } from '@playwright/test'
import type { LunaAcceptanceEffort } from './oauthLunaLaunch'

const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
export async function configureActualOfficeModel(page: Page, effort: LunaAcceptanceEffort = 'low') {
  const settings = await page.evaluate(() => window.desktopAPI.executionSettings!.read())
  const selection = settings.profile.roles.conversation
  expect(selection?.model, 'GPT-6 Luna is mandatory; there is no alternate provider fallback').toBe('gpt-6-luna')
  expect(selection?.parameters).toEqual({ reasoning: { effort } })
  const connection = settings.connections.find(entry => entry.connection.id === selection?.connectionId)!
  expect(connection.hasCredential).toBe(true)
  expect(connection.revoked).toBe(false)
  expect(connection.connection).toMatchObject({ provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } })
  const catalog = await page.evaluate(({ id, revision }) => window.desktopAPI.executionSettings!.discoverModels(id, revision), connection.connection)
  expect(catalog.models.some(model => model.id === 'gpt-6-luna')).toBe(true)
  return { provider: 'openai', model: 'gpt-6-luna', protocol: 'chatgpt-responses', oauth: true, effort, catalogSource: catalog.source,
    connectionId: connection.connection.id, connectionRevision: connection.connection.revision, isolatedRoleOverride: true }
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
    expect(evidence.input.selection).toMatchObject({ model: 'gpt-6-luna', connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
    expect(evidence.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    expect(evidence.input.permission).toBe('workspace')
    expect(evidence.input.fileContext.officeCard.restrictToSelection).toBe(false)
    expect(evidence.tools.some((tool: any) => tool.name === expectedTool && tool.result?.kind === 'read')).toBe(true)
    expect(evidence.tools.some((tool: any) => tool.name === 'office.inspect')).toBe(true)
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    return evidence
  }
