import { expect, type ElectronApplication, type Page } from '@playwright/test'
import type { ExecutionEventInput } from '../../../src/shared/workbench/executionEvents'

import { showAssistant } from './glxDesktopFiles'

// Use the running application's event owner. A second writer alongside Main
// would bypass its active reader, checkpoint and conversation state.
export async function seedHistory(app: ElectronApplication, conversationId: string, early: string,
  tool?: { heading: string; text: string }) {
  await app.evaluate(async ({ app }, { conversationId, early, tool }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const { executionDesktopService } = load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js') as
      typeof import('../../../src/main/workbench/execution/ExecutionDesktopService')
    const { events } = await executionDesktopService()
    for (let start = 0; start < 10_000; start += 500) {
      const batch: ExecutionEventInput[] = Array.from({ length: 500 }, (_, offset) => {
        const index = start + offset
        const detail = index === 9_990 && tool
        return { eventId: 'history-' + index, conversationId, taskId: 'long-record', runId: 'long-record-run',
          itemId: 'item-' + index, time: index, source: 'builtin', update: 'snapshot',
          type: detail ? 'tool' : index === 9_999 ? 'run.end' : 'text',
          data: detail ? { label: detail.heading, toolName: 'fixture.read', status: 'completed', output: detail.text + '长输出'.repeat(20_000) }
            : index === 9_999 ? { status: 'completed', text: '历史读取结束' }
              : { text: index === 13 ? early : '历史内容 ' + index } }
      })
      await events.batchAppend(batch)
    }
  }, { conversationId, early, tool })
}

export async function searchHistory(page: Page, phrase: string) {
  await showAssistant(page)
  const search = page.getByRole('button', { name: '搜索历史', exact: true })
  if (!await search.isVisible()) await page.getByLabel('会话更多操作', { exact: true }).click()
  await search.click()
  await page.getByLabel('历史关键词').fill(phrase)
  const submit = page.getByRole('button', { name: '搜索全部历史', exact: true })
  await expect(submit).toBeEnabled()
  return submit
}
