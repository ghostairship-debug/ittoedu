import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cardModelServer } from './helpers/g20M15CardModel'
import { closeSelectionApp, launchSelectionApp, openSelectionFile, readSelectionDocument, selectVisibleText, setupSelectionUI } from './helpers/g20SelectionHarness'

const NOTES = 'm15-notes.md'
const NOTES_SOURCE = '# 备课笔记\n\n先观察图片，再说说看到了什么。\n\n第二段保持原样。\n'

test('M15-T05 and T07: selected Markdown AI cards, questions, approval and history', async () => {
  test.setTimeout(420_000)
  const base = join(process.env.AI_SCRATCH ?? resolve(__dirname, '../../output'), 'g20/m15/element-cards')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), shots = join(directory, 'shots')
  mkdirSync(workspace); mkdirSync(shots)
  writeFileSync(join(workspace, NOTES), NOTES_SOURCE)
  const model = await cardModelServer()
  const evidence: Record<string, unknown> = { run: directory }
  const errors: string[] = []
  const app = await launchSelectionApp(directory)
  const page = await app.firstWindow()
  try {
    page.on('pageerror', error => errors.push(error.message))
    await setupSelectionUI(app, page, model.endpoint, workspace)
    const opened = await openSelectionFile(page, workspace, NOTES)
    const editor = page.getByRole('region', { name: `教学文档 ${NOTES}`, exact: true }).getByRole('textbox', { name: '正文编辑', exact: true })
    await expect(editor).toBeVisible()
    const source = async () => {
      const document = await readSelectionDocument(page, opened.documentId)
      if (document.model.kind !== 'markdown') throw new Error(`Unexpected document kind ${document.model.kind}`)
      return document.model.source
    }
    const openCard = async (text: string) => {
      await selectVisibleText(page, editor, text)
      await page.getByRole('toolbar', { name: '选中内容快捷工具' }).getByRole('button', { name: 'AI 修改', exact: true }).click()
      const card = page.getByRole('dialog', { name: /^AI 修改：“/ }).filter({ visible: true })
      await expect(card).toBeVisible()
      await card.getByRole('checkbox', { name: '仅修改此选区' }).check()
      return card
    }
    const send = async (card: Locator, text: string) => {
      await card.getByRole('textbox', { name: 'AI 修改要求' }).fill(text)
      await card.getByRole('button', { name: '发送', exact: true }).click()
    }
    const entries = (card: Locator) => card.getByRole('list', { name: '修改记录' }).locator('.element-ai-card__entry')
    const entry = (card: Locator, text: string) => entries(card).filter({ hasText: text }).first()
    const applied = async (card: Locator, request: string, before: string, after: string) => {
      await expect(entry(card, request).locator('.element-ai-card__state')).toHaveText('已应用修改', { timeout: 30_000 })
      await expect.poll(source).toBe(after)
      const exchange = model.requests.filter(item => item.instruction === request)
      expect(exchange.at(-1)?.reply).toBe('已修改。')
      expect(exchange.find(item => item.readText)?.readText).toBe(before)
      expect(exchange[0]?.targetContent).toContain(before)
      expect(exchange[0]?.target).toBeTruthy()
      expect(exchange.at(-1)?.documentId).toBe(opened.documentId)
    }

    const first = NOTES_SOURCE.replace('先观察图片', '先看图')
    const second = NOTES_SOURCE.replace('先观察图片', '先仔细看图')
    await test.step('M15-T07 follow-ups, per-card and document undo/redo, closing ends a temporary card', async () => {
      const card = await openCard('先观察图片')
      await send(card, '改文字：先看图')
      await applied(card, '改文字：先看图', '先观察图片', first)
      await send(card, '改文字：先仔细看图')
      await applied(card, '改文字：先仔细看图', '先看图', second)
      await card.getByRole('button', { name: '撤销这张卡的 AI 修改' }).click()
      await expect.poll(source).toBe(first)
      await card.getByRole('button', { name: '重做这张卡的 AI 修改' }).click()
      await expect.poll(source).toBe(second)
      await page.screenshot({ path: join(shots, 't07-markdown-card.png') })
      await card.getByRole('button', { name: '关闭 AI 卡' }).click()
      await expect(card).toHaveCount(0)
      expect(await source()).toBe(second)
      await editor.press('Control+z')
      await expect.poll(source).toBe(first)
      await editor.press('Control+Shift+z')
      await expect.poll(source).toBe(second)
      const again = await openCard('先仔细看图')
      await expect(entries(again)).toHaveCount(0)
      await again.getByRole('button', { name: '关闭 AI 卡' }).click()
      evidence.markdown = await source()
    })

    const answered = second.replace('第二段保持原样', '说法乙')
    await test.step('M15-T05 inline question holds the selection until the user answers', async () => {
      const card = await openCard('第二段保持原样')
      await send(card, '问我')
      const choice = card.getByRole('button', { name: '说法乙' })
      await expect(choice).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('button', { name: '关闭 AI 卡' })).toBeDisabled()
      await card.getByLabel('AI 修改要求').fill('稍后继续')
      await expect(card.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
      expect(await source()).toBe(second)
      await choice.click()
      await applied(card, '问我', '第二段保持原样', answered)
      await page.screenshot({ path: join(shots, 't05-answered.png') })
      await card.getByRole('button', { name: '关闭 AI 卡' }).click()
    })

    await test.step('M15-T05 no write before approval and no temporary card in the session list', async () => {
      await page.getByRole('button', { name: '配置', exact: true }).click()
      await page.getByRole('button', { name: /^权限：/ }).click()
      await page.getByRole('menu', { name: '权限模式' }).getByRole('menuitemradio', { name: /^修改前询问/ }).click()
      const card = await openCard('说法乙')
      await send(card, '改文字：批准后生效')
      const approval = card.getByRole('region', { name: '修改请求' })
      await expect(approval).toBeVisible({ timeout: 30_000 })
      expect(await source()).toBe(answered)
      await approval.getByRole('button', { name: '允许', exact: true }).click()
      await applied(card, '改文字：批准后生效', '说法乙', answered.replace('说法乙', '批准后生效'))
      await page.screenshot({ path: join(shots, 't05-approved.png') })
      await card.getByRole('button', { name: '关闭 AI 卡' }).click()
      const sessions = await page.evaluate(async folder => {
        const opened = await window.desktopAPI.execution!.workspace(folder)
        return (await window.desktopAPI.execution!.conversations(opened.workspace.workspaceId)).map(item => ({ title: item.title, element: Boolean((item as { element?: unknown }).element) }))
      }, workspace)
      expect(sessions.every(item => !item.element)).toBe(true)
      evidence.sessions = sessions
    })
    expect(errors).toEqual([])
  } finally {
    evidence.errors = errors
    evidence.cards = await page.locator('.element-ai-card').allInnerTexts().catch(() => [])
    evidence.requests = model.requests
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2))
    await closeSelectionApp(app)
    await model.close()
  }
})
