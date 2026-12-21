import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { launchM20, chooseM20Workspace, m20Row, m20Snapshot, closeM20, m20Evidence } from './helpers/g20M20Harness'

type Kind = 'slide' | 'flow' | 'html' | 'markdown'
const hash = (filename: string) => createHash('sha256').update(readFileSync(filename)).digest('hex')
const poll = { timeout: 30000, intervals: [50, 100] }
async function documentFor(page: Page, filename: string) {
  const value = await m20Snapshot(page, filename)
  if (!value) throw new Error('No normal document owner: ' + filename)
  return value
}
async function courseText(filename: string) {
  const model = await readGlxModel(filename)
  return Buffer.from(model.resources.assets['index.html']).toString('utf8')
}

test.use({ trace: 'off', video: 'off' })
test((process.env.GUOLING_OFFICE_SOURCE_DIAGNOSTIC === '1' ? 'SOURCE DIAGNOSTIC: ' : 'final packaged: ') + 'navigation keeps current slide GLX, long-form GLX, HTML and Markdown edits in their own files', async ({}, info) => {
  test.skip(process.platform !== 'win32')
  test.setTimeout(180000)
  const sourceDiagnostic = process.env.GUOLING_OFFICE_SOURCE_DIAGNOSTIC === '1'
  if (sourceDiagnostic) expect(process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE?.trim(), 'Source diagnostic must not disguise a packaged launch').toBeFalsy()
  else expect(process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE, 'Use the explicitly selected final package; source requires GUOLING_OFFICE_SOURCE_DIAGNOSTIC=1').toBeTruthy()
  expect(process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE).toBe('1')
  const base = info.outputPath('non-office'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const fixture = { directory, workspace, profile: join(directory, 'profile') }
  const names: Record<Kind, string> = { slide: '导航幻灯片.glx', flow: '导航正文.glx', html: '导航网页.html', markdown: '导航笔记.md' }
  const kinds: Kind[] = ['slide', 'flow', 'html', 'markdown']
  const files = Object.fromEntries(kinds.map(kind => [kind, join(workspace, names[kind])])) as Record<Kind, string>
  const texts: Record<Kind, string> = { slide: 'GLX 幻灯片原文', flow: 'Flow 正文原文。', html: 'HTML 原文', markdown: 'Markdown 原文。' }
  const next: Record<Kind, string> = { slide: 'GLX 幻灯片已修改', flow: 'Flow 正文原文。 已修改。', html: 'HTML 已修改', markdown: 'Markdown 已修改。' }
  for (const kind of ['slide', 'flow'] as const) {
    const tag = kind === 'slide' ? 'h1' : 'p'
    const page = '<!doctype html><meta charset="utf-8"><main><' + tag + ' id="content">' + texts[kind] + '</' + tag + '></main>'
    writeFileSync(files[kind], await createGlxBytes(createGlxModel({
      title: names[kind].slice(0, -4), files: { 'index.html': Buffer.from(page) },
      canvas: kind === 'slide' ? { width: 1280, height: 720 } : { width: 800, height: 1600 },
    })))
  }
  const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>body{font:20px sans-serif;padding:24px}button{font:inherit}h1{font-size:30px}</style></head><body><main><h1 id="title">HTML 原文</h1><p id="keep">保留网页内容</p><button id="increment">计数</button><output id="value">0</output></main><script>document.getElementById("increment").onclick=()=>{document.getElementById("value").textContent=String(Number(document.getElementById("value").textContent)+1)}</script></body></html>'
  const markdown = '# 导航笔记\n\nMarkdown 原文。\n'
  writeFileSync(files.html, html); writeFileSync(files.markdown, markdown)
  const currentHashes = Object.fromEntries(kinds.map(kind => [kind, hash(files[kind])])) as Record<Kind, string>
  const facts: Record<string, unknown> = { directory, status: 'running', phase: 'launch',
    carrier: sourceDiagnostic ? 'source-diagnostic' : 'packaged', finalPackageEvidence: !sourceDiagnostic,
    fixtureSchema: { slide: 2, flow: 2 },
    initialHashes: { ...currentHashes }, changed: [], modelRequests: 0, sharedScope: 'file tree / tabs / active save owner / close and reopen' }
  const { app, page } = await launchM20(fixture, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = [], network: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
  const tabs = page.locator('.workspace-document-tabs').getByRole('tab')
  const frame = () => page.locator('.glx-workspace[data-active="true"]')
  const region = (kind: 'html' | 'markdown') => page.getByRole('region', { name: '教学文档 ' + names[kind], exact: true })
  const returnToWorkbench = async () => {
    const back = page.getByRole('button', { name: '返回工作台', exact: true })
    if (await back.isVisible()) await back.click()
    await expect(page.locator('.workspace-document-tabs')).toBeVisible()
  }
  const visible = async (kind: Kind) => {
    if (kind === 'slide' || kind === 'flow') {
      await expect(frame()).toBeVisible()
      await expect(frame().frameLocator('iframe.glx-frame[title="index.html"]').locator('#content')).toHaveText(texts[kind])
    } else if (kind === 'html') {
      await expect(region('html').frameLocator('iframe[title="HTML 预览"]').locator('#title')).toHaveText(texts.html)
    } else await expect(region('markdown').getByRole('textbox', { name: '正文编辑', exact: true })).toContainText(texts.markdown)
  }
  const activate = async (kind: Kind) => {
    await returnToWorkbench()
    const tab = tabs.filter({ hasText: names[kind] })
    await tab.click(); await expect(tab).toHaveAttribute('aria-selected', 'true')
    await visible(kind)
  }
  const preserveOthers = (changed?: Kind) => {
    for (const kind of kinds) if (kind !== changed) expect(hash(files[kind]), 'Preserved inactive file ' + names[kind]).toBe(currentHashes[kind])
  }
  try {
    facts.runtime = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, execPath: process.execPath,
      appPath: app.getAppPath(), cwd: process.cwd(), userData: app.getPath('userData') }))
    expect((facts.runtime as { packaged: boolean }).packaged).toBe(!sourceDiagnostic)
    facts.offline = JSON.parse(readFileSync(join(directory, 'electron-session-offline.json'), 'utf8'))
    expect(facts.offline).toEqual({ httpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false })
    expect((await page.evaluate(() => window.desktopAPI.executionSettings!.read())).connections).toHaveLength(0)
    await chooseM20Workspace(app, page, workspace)
    await page.evaluate(() => {
      const state = window as unknown as { __nonOfficeClicks: unknown[] }; state.__nonOfficeClicks = []
      document.addEventListener('dblclick', event => {
        const button = (event.target as Element | null)?.closest('button')
        if (button?.closest('[aria-label="工作空间文件"]')) state.__nonOfficeClicks.push({
          text: button.textContent, trusted: event.isTrusted, detail: event.detail, at: performance.now() })
      }, true)
    })
    facts.phase = 'rapid-tree-open'
    for (const kind of kinds) await m20Row(page, names[kind]).dblclick()
    await expect(tabs).toHaveCount(4, { timeout: 45000 })
    for (const kind of kinds) await activate(kind)
    const documents = await Promise.all(kinds.map(kind => documentFor(page, files[kind])))
    expect(new Set(documents.map(document => document.documentId)).size).toBe(4)
    facts.initialOwners = documents.map((document, index) => ({ kind: kinds[index], documentId: document.documentId, modelKind: document.model.kind }))
    preserveOthers()

    for (const kind of kinds) {
      facts.phase = kind + '-edit-save'; await activate(kind)
      if (kind === 'slide' || kind === 'flow') {
        const autoSave = frame().getByRole('checkbox', { name: '自动保存' })
        await expect(autoSave).not.toBeChecked()
        await frame().getByRole('button', { name: '编辑本页' }).click()
        const source = frame().getByRole('textbox', { name: '原件源码' })
        await expect(source).toHaveValue(await courseText(files[kind]))
        await source.fill((await source.inputValue()).replace(texts[kind], next[kind]))
        await frame().getByRole('button', { name: '应用修改' }).click()
        await expect(frame().getByRole('button', { name: '应用修改' })).toBeDisabled()
        await frame().getByRole('button', { name: '返回画布' }).click()
        await expect(frame().frameLocator('iframe.glx-frame[title="index.html"]').locator('#content')).toHaveText(next[kind])
        expect(await courseText(files[kind])).toContain(texts[kind])
        if (kind === 'slide') await autoSave.check()
        else await page.keyboard.press('Control+s')
        await expect.poll(() => courseText(files[kind]), poll).toContain(next[kind])
      } else if (kind === 'html') {
        await expect(region(kind).getByRole('switch', { name: '自动保存' })).not.toBeChecked()
        const htmlRegion = region('html'), preview = htmlRegion.frameLocator('iframe[title="HTML 预览"]')
        await preview.getByRole('button', { name: '计数', exact: true }).click()
        await expect(preview.locator('#value')).toHaveText('1')
        const edit = htmlRegion.getByRole('toolbar', { name: 'HTML 分页', exact: true }).getByRole('button', { name: '编辑', exact: true })
        if (await edit.count()) await edit.click()
        await preview.locator('#title').dblclick()
        const input = page.getByRole('textbox', { name: '编辑此处文字', exact: true })
        await expect(input).toBeVisible(); await input.fill(next.html); await input.press('Escape')
        await expect(input).toHaveCount(0); await expect(preview.locator('#title')).toHaveText(next.html)
        await htmlRegion.getByRole('button', { name: '保存', exact: true }).click()
        await expect.poll(() => readFileSync(files.html, 'utf8'), poll).toBe(html.replace(texts.html, next.html))
        await expect(preview.locator('#keep')).toHaveText('保留网页内容')
      } else {
        await expect(region(kind).getByRole('switch', { name: '自动保存' })).not.toBeChecked()
        const markdownRegion = region('markdown')
        await markdownRegion.getByRole('button', { name: '源码', exact: true }).click()
        const input = markdownRegion.getByRole('textbox', { name: '正文源文编辑', exact: true })
        await input.click(); await page.keyboard.press('Control+A'); await page.keyboard.insertText(markdown.replace(texts.markdown, next.markdown))
        await markdownRegion.getByRole('button', { name: '保存', exact: true }).click()
        await expect.poll(() => readFileSync(files.markdown, 'utf8'), poll).toBe(markdown.replace(texts.markdown, next.markdown))
        await markdownRegion.getByRole('button', { name: '正文', exact: true }).click()
      }
      await expect.poll(async () => (await documentFor(page, files[kind])).dirty, poll).toBe(false)
      expect(hash(files[kind]), 'Edited target has new saved bytes').not.toBe(currentHashes[kind])
      preserveOthers(kind); currentHashes[kind] = hash(files[kind]); texts[kind] = next[kind]
      await visible(kind)
      ;(facts.changed as unknown[]).push({ kind, file: files[kind], sha256: currentHashes[kind], inactiveFilesPreserved: true })
      await page.screenshot({ path: join(directory, kind + '-saved.png'), fullPage: true })
    }

    facts.phase = 'switch-saved-tabs'
    for (const kind of [...kinds].reverse()) await activate(kind)
    facts.phase = 'close-and-reopen'
    await returnToWorkbench()
    for (const kind of kinds) await page.locator('.workspace-document-tabs').getByRole('button', { name: '关闭 ' + names[kind], exact: true }).click()
    await expect(tabs).toHaveCount(0)
    for (const kind of [...kinds].reverse()) {
      await returnToWorkbench()
      await m20Row(page, names[kind]).dblclick(); await activate(kind)
      expect((await documentFor(page, files[kind])).dirty).toBe(false)
    }
    await returnToWorkbench()
    await expect(tabs).toHaveCount(4)
    preserveOthers()
    const activity = await page.evaluate(async folder => {
      const api = window.desktopAPI.execution!, space = await api.workspace(folder)
      const submissions = await Promise.all(space.conversations.map(conversation => api.submissions({
        workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId })))
      return { conversations: space.conversations.length, submissions: submissions.reduce((sum, entries) => sum + entries.length, 0) }
    }, workspace)
    expect(activity.submissions).toBe(0); expect(errors).toEqual([]); expect(network).toEqual([])
    facts.activity = activity; facts.finalHashes = currentHashes; facts.closedThenReopened = true
    facts.errors = errors; facts.network = network; facts.status = 'passed'; facts.phase = 'complete'
    await m20Evidence(info, fixture, page, facts)
  } catch (error) {
    facts.status = 'failed'
    facts.errors = errors; facts.network = network; facts.tabs = await tabs.allTextContents().catch(() => [])
    facts.treeDoubleClicks = await page.evaluate(() => (window as unknown as { __nonOfficeClicks?: unknown[] }).__nonOfficeClicks ?? []).catch(() => [])
    facts.openOwners = await page.evaluate(async () => (await window.desktopAPI.documents!.list()).map(document => ({
      documentId: document.documentId, modelKind: document.model.kind, binding: document.binding, dirty: document.dirty }))).catch(() => [])
    facts.alerts = await page.getByRole('alert').allTextContents().catch(() => [])
    await m20Evidence(info, fixture, page, facts, error); throw error
  } finally { await closeM20(app) }
})
