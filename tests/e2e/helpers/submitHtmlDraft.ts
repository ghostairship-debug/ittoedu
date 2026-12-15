import { expect, type Locator } from '@playwright/test'
import { disclosedExecutionSettings } from '../../../src/shared/workbench/executionDesktop'

/** Direct HTML is an API comparison case, separate from the normal composer action. */
export async function submitHtmlDraft(composer: Locator, root: string | null) {
  const page = composer.page()
  const text = await composer.inputValue()
  await composer.blur()
  const { workspace } = await page.evaluate(path => window.desktopAPI.execution!.workspace(path), root)
  const readDraft = () => page.evaluate(async ({ workspaceId, text }) => {
    const chats = await window.desktopAPI.execution!.conversations(workspaceId)
    return chats.find(chat => !chat.messages.length && chat.inputDraft.replaceAll('\r\n', '\n') === text)
  }, { workspaceId: workspace.workspaceId, text })
  await expect.poll(readDraft).toBeTruthy()
  const draft = await readDraft()
  if (!draft) throw new Error('Missing saved HTML test draft')
  const disclosedSettings = disclosedExecutionSettings(await page.evaluate(() => window.desktopAPI.executionSettings!.read()))
  await page.evaluate(async ({ draft, disclosedSettings }) => {
    await window.desktopAPI.execution!.send({
      workspaceId: draft.workspaceId, conversationId: draft.conversationId, expectedRevision: draft.revision,
      submissionId: crypto.randomUUID(), text: draft.inputDraft, attachments: draft.inputAttachments,
      documents: [], mode: 'queue', directOutput: 'html', disclosedSettings,
    })
  }, { draft, disclosedSettings })
}
