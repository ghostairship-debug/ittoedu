import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchM20, chooseM20Workspace, closeM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
async function counters(app: ElectronApplication) {
  return app.evaluate(async ({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
    const runs = await service.runs.list()
    return { pid: process.pid, profile: app.getPath('userData'), rootRunIds: runs.filter((run: { delegatedBy?: unknown }) => !run.delegatedBy)
      .map((run: { runId: string }) => run.runId), runs: runs.length,
    requests: runs.reduce((sum: number, run: { requests: unknown[] }) => sum + run.requests.length, 0) }
  })
}

test('real composer selects /workflow and retains a bare command without a root run or model request', async () => {
  test.setTimeout(75_000)
  const base = resolve('output/creation-remediation-20261111/workflow-entry/actual-ui'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const { app, page } = await launchM20({ directory, workspace, profile }, { visible: true })
  const facts: Record<string, unknown> = { status: 'running', directory,
    buildCheckpoint: '1794334270056-b7f1324f', scope: 'Real built Electron UI; no model setup or valid built-in goal submission' }
  try {
    await chooseM20Workspace(app, page, workspace)
    const composer = page.getByLabel('给果铃AI发消息', { exact: true })
    const assistantToggle = page.getByRole('button', { name: '果铃AI', exact: true }).filter({ visible: true }).first()
    await expect(assistantToggle).toBeVisible()
    if (await assistantToggle.getAttribute('aria-pressed') !== 'true') await assistantToggle.click()
    await expect(composer).toBeVisible()
    await expect(composer).toBeEnabled()
    facts.before = await counters(app)
    expect(facts.before).toMatchObject({ runs: 0, requests: 0, rootRunIds: [] })

    await composer.fill('/')
    const menu = page.getByRole('listbox', { name: 'Skill与常用操作候选', exact: true })
    await expect(menu).toBeVisible()
    const command = menu.getByRole('option', { name: /^\/workflow/ })
    await expect(command).toBeVisible()
    await page.screenshot({ path: join(directory, 'workflow-menu.png') })
    await command.click()
    await expect(composer).toHaveValue('/workflow ')
    await expect(menu).toHaveCount(0)

    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByText('请在 /workflow 后填写任务目标。', { exact: true })).toBeVisible()
    await expect(composer).toHaveValue('/workflow ')
    await expect.poll(() => page.evaluate(async root => {
      const view = await window.desktopAPI.execution!.workspace(root)
      return view.conversations.find(value => value.inputDraft === '/workflow ')?.inputDraft ?? ''
    }, workspace)).toBe('/workflow ')
    const stored = await page.evaluate(async root => {
      const api = window.desktopAPI.execution!, view = await api.workspace(root)
      const conversation = view.conversations.find(value => value.inputDraft === '/workflow ')!
      const identity = { workspaceId: view.workspace.workspaceId, conversationId: conversation.conversationId }
      return { identity, draft: conversation.inputDraft, submissions: await api.submissions(identity),
        acp: api.acp ? (await api.acp({ action: 'status', ...identity })).snapshot : null }
    }, workspace)
    expect(stored.submissions).toHaveLength(0)
    facts.bareCommand = { draft: stored.draft, prompt: '请在 /workflow 后填写任务目标。', submissions: stored.submissions.length }
    await page.screenshot({ path: join(directory, 'bare-command-retained.png') })

    // Only exercise an already-ready external selection. Never install, launch,
    // authenticate or reconfigure an external Agent for this zero-model check.
    if (stored.acp && stored.acp.selectedAgentId !== 'builtin' && stored.acp.phase === 'ready') {
      const selected = stored.acp.selectedAgentId, draft = '/workflow 验证当前入口保留草稿'
      await composer.fill(draft); await page.getByRole('button', { name: '发送', exact: true }).click()
      await expect(page.getByText('/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。', { exact: true })).toBeVisible()
      await expect(composer).toHaveValue(draft)
      const after = await page.evaluate(async identity => window.desktopAPI.execution!.acp!({ action: 'status', ...identity }), stored.identity)
      expect(after.snapshot.selectedAgentId).toBe(selected)
      facts.acp = { status: 'rejected-with-selection-and-draft-preserved', selected }
    } else facts.acp = { status: 'not-exercised', reason: 'No already-ready external Agent selection in this isolated acceptance profile',
      selected: stored.acp?.selectedAgentId ?? null, phase: stored.acp?.phase ?? null }

    facts.after = await counters(app)
    expect(facts.after).toMatchObject({ runs: 0, requests: 0, rootRunIds: [] })
    facts.status = 'passed'
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.message : String(error)
    facts.visibleUi = await page.locator('body').innerText().catch(() => '')
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined)
    throw error
  } finally {
    writeFileSync(join(directory, 'facts.json'), JSON.stringify(facts, null, 2) + '\n')
    console.log(JSON.stringify({ workflowComposerEvidence: directory, status: facts.status }))
    await closeM20(app)
  }
})
