import { _electron as electron, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../../src/main/windowVisibility'
import { closeSelectionApp, openSelectionModelSettings, selectionRuntime } from './g20SelectionHarness'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'
import { serializeG20M24ObservationModel } from './g20M24Model'

const root = resolve(__dirname, '../../..')

export interface G20M24Fixture {
  directory: string
  workspace: string
  profile: string
  courseFile: string
}

export async function createG20M24Fixture(): Promise<G20M24Fixture> {
  const base = join(process.env.AI_SCRATCH ?? join(root, 'output'), 'g20/m24/g20M24Observe')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-'))
  const workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  const courseFile = join(workspace, 'm24-observe.glx')
  writeFileSync(courseFile, await serializeG20M24ObservationModel())
  return { directory, workspace, profile: join(directory, 'profile'), courseFile }
}

export interface G20M24RuntimeCapture {
  console: string[]
  pageErrors: string[]
  failedRequests: string[]
}

export async function launchG20M24App(fixture: G20M24Fixture) {
  const capture: G20M24RuntimeCapture = { console: [], pageErrors: [], failedRequests: [] }
  const app = await electron.launch({ cwd: selectionRuntime, args: ['.', `--user-data-dir=${fixture.profile}`],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('console', message => { if (message.type() === 'error') capture.console.push(message.text()) })
  page.on('pageerror', error => capture.pageErrors.push(error.stack ?? error.message))
  page.on('requestfailed', request => capture.failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? 'failed'}`))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000))
  return { app, page, capture }
}

export async function createG20M24Connection(page: Page, endpoint: string): Promise<string> {
  await expect(page.getByRole('button', { name: '新建会话', exact: true })).toBeEnabled()
  await openSelectionModelSettings(page)
  await page.locator('details[data-settings-section="connections"] > summary').click()
  await page.getByLabel('供应商标识', { exact: true }).fill('fixture-g20-m24')
  await page.getByLabel('账号标识', { exact: true }).fill('local-m24-observe')
  await page.getByLabel('API 地址', { exact: true }).fill(endpoint)
  await page.getByLabel('API Key', { exact: true }).fill('fixture-only-no-real-account')
  await page.getByLabel('计费来源', { exact: true }).selectOption('unknown')
  await page.getByRole('button', { name: '保存连接', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '连接设置已保存' })).toBeVisible()
  const settings = await page.evaluate(() => window.desktopAPI!.executionSettings!.read())
  const connection = settings.connections.find(entry => entry.connection.provider === 'fixture-g20-m24')
  if (!connection) throw new Error('The local M24 model connection was not persisted')
  return connection.connection.id
}

async function chooseRole(page: Page, connectionId: string, label: string, model: string | null) {
  const connection = page.getByLabel(`${label}连接`, { exact: true })
  const modelChoice = page.getByLabel(label === '主力模型' ? label : `${label}模型`, { exact: true })
  await connection.selectOption(connectionId)
  if (model === null) {
    await connection.selectOption('')
    return
  }
  await expect.poll(async () => modelChoice.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
    .toContain(model)
  await modelChoice.selectOption(model)
}

export async function configureG20M24Roles(page: Page, connectionId: string,
  conversationModel: string, visionModel: string | null, verifyVision: boolean, visionConnectionId = connectionId) {
  if (!await page.getByLabel('主力模型连接', { exact: true }).isVisible()) await openSelectionModelSettings(page)
  await chooseRole(page, connectionId, '主力模型', conversationModel)
  await page.locator('details[data-settings-section="advanced"] > summary').click()
  await page.locator('details[data-settings-section="advanced"] summary').filter({ hasText: /^高级：视觉理解/ }).click()
  await chooseRole(page, visionConnectionId, '视觉理解', visionModel)
  await page.getByRole('button', { name: '保存模型角色', exact: true }).click()
  await expect(page.getByText('模型角色已保存', { exact: false })).toBeVisible()
  if (verifyVision && visionModel) {
    await page.getByRole('region', { name: '视觉理解配置', exact: true }).getByText('高级：能力诊断', { exact: true }).click()
    await page.getByRole('button', { name: '验证视觉理解视觉能力', exact: true }).click()
    await expect(page.getByText('视觉能力已验证', { exact: false })).toBeVisible({ timeout: 30_000 })
  }
  await page.getByRole('button', { name: '关闭模型连接设置', exact: true }).click()
}

export async function chooseG20M24Workspace(app: ElectronApplication, page: Page, workspace: string) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, workspace)
  await page.getByLabel('切换工作空间', { exact: true }).click()
  await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
  await expect(page.getByRole('tree', { name: '工作空间文件' })).toBeVisible()
}

export async function openG20M24Course(page: Page): Promise<DocumentSnapshot> {
  await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: 'm24-observe.glx', exact: true }).dblclick()
  await expect(page.getByRole('tab', { name: /^m24-observe\.glx/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: '自由画布' })).toBeVisible()
  const listed = await page.evaluate(async () => window.desktopAPI!.documents!.list())
  const course = listed.find(entry => entry.binding.kind === 'file' && entry.binding.path.endsWith('m24-observe.glx'))
  if (!course) throw new Error('GLX file was not opened in a DocumentSession')
  return course
}

export async function readG20M24Document(page: Page, documentId: string) {
  return page.evaluate(id => window.desktopAPI!.documents!.read(id), documentId)
}

export async function selectG20M24Page(page: Page, index: number) {
  const pages = page.locator('.glx-page-rail .glx-rail-page')
  await pages.nth(index).click()
  await expect(pages.nth(index)).toHaveAttribute('aria-current', 'page')
}

export async function selectG20M24Object(page: Page, itemId: string) {
  const item = page.locator(`[data-block-id="${itemId}"]`)
  await item.click()
  await expect(item).toHaveAttribute('data-selected', 'true')
  await expect(page.getByRole('button', { name: '编辑原件', exact: true })).toBeVisible()
}

export async function captureG20M24EditorState(page: Page, documentId: string) {
  const snapshot = await readG20M24Document(page, documentId)
  const view = await page.evaluate(() => {
    const selectedPage = document.querySelector('.glx-page-rail [aria-current="page"]')
    const stage = document.querySelector<HTMLElement>('.glx-surface-world')
    const rect = stage?.getBoundingClientRect()
    const toolbar = document.querySelector<HTMLElement>('.glx-surface-tools')
    const toolbarRect = toolbar?.getBoundingClientRect()
    return {
      selectedPage: selectedPage?.getAttribute('title') ?? null,
      selectionToolbar: toolbar ? { visible: getComputedStyle(toolbar).visibility !== 'hidden', text: toolbar.innerText,
        rect: toolbarRect ? { x: toolbarRect.x, y: toolbarRect.y, width: toolbarRect.width, height: toolbarRect.height } : null } : null,
      viewport: stage && rect ? { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        scrollLeft: stage.scrollLeft, scrollTop: stage.scrollTop, transform: getComputedStyle(stage).transform,
        selected: [...stage.querySelectorAll<HTMLElement>('[data-selected="true"]')].map(block => block.dataset.blockId) } : null,
    }
  })
  return { revision: snapshot.revision, undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth,
    modelKind: snapshot.model.kind, ...view }
}

export async function sendG20M24Task(page: Page, id: string, instruction: string) {
  const expand = page.getByRole('button', { name: '展开对话', exact: true })
  if (await expand.isVisible()) await expand.click()
  await page.getByLabel('给果铃AI发消息', { exact: true }).fill(`M24观察:${id} ${instruction}`)
  await page.getByRole('region', { name: '创作助手', exact: true }).getByRole('button', { name: '发送', exact: true }).click()
}

export async function editG20M24SelectedTitle(page: Page, itemId: string, value: string) {
  await expect(page.locator(`[data-block-id="${itemId}"]`)).toHaveAttribute('data-selected', 'true')
  await page.getByRole('button', { name: '编辑原件', exact: true }).click()
  const editor = page.getByLabel('原件源码', { exact: true })
  await expect(editor).toHaveValue(/<h1>蓝色目标页 标题<\/h1>/)
  await editor.fill((await editor.inputValue()).replace('蓝色目标页 标题', value))
  await page.getByRole('button', { name: '返回画布', exact: true }).click()
  const title = page.locator(`[data-block-id="${itemId}"]`).frameLocator('iframe').getByRole('heading')
  await expect(title).toHaveText(value)
}

export async function attachG20M24Evidence(fixture: G20M24Fixture, page: Page, app: ElectronApplication,
  info: TestInfo, facts: Record<string, unknown>, capture: G20M24RuntimeCapture) {
  facts.runDirectory = fixture.directory
  facts.workspace = fixture.workspace
  facts.runtime = capture
  try {
    facts.pageText = await page.locator('body').innerText().then(value => value.slice(0, 5000))
    facts.openWindows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({
      destroyed: window.isDestroyed(), url: window.webContents.getURL(),
    })))
  } catch (error) { facts.evidenceError = error instanceof Error ? error.message : String(error) }
  const path = join(fixture.directory, 'evidence.json')
  writeFileSync(path, JSON.stringify(facts, null, 2) + '\n', 'utf8')
  await info.attach('M24-T03 evidence.json', { path, contentType: 'application/json' })
  await page.screenshot({ path: join(fixture.directory, 'final-window.png'), fullPage: true }).catch(() => undefined)
  await info.attach('M24-T03 editor screenshot', { path: join(fixture.directory, 'final-window.png'), contentType: 'image/png' }).catch(() => undefined)
}

export const closeG20M24App = closeSelectionApp
