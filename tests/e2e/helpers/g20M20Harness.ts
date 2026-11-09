import { _electron as electron, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../../src/main/windowVisibility'
import { oauthLunaLaunch, type OAuthAcceptanceEffort, type OAuthAcceptanceModel, type LunaAcceptanceConcurrency } from './oauthLunaLaunch'

const root = resolve(__dirname, '../../..')
const oauthApplications = new WeakSet<ElectronApplication>()

export function m20Fixture() {
  const base = join(root, 'output/g20/m20/files'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-'))
  const workspace = join(directory, 'workspace'); mkdirSync(workspace)
  return { directory, workspace, profile: join(directory, 'profile') }
}

export async function launchM20(fixture: ReturnType<typeof m20Fixture>, options?: { visible?: boolean; oauthEffort?: OAuthAcceptanceEffort;
  oauthModel?: OAuthAcceptanceModel; oauthNativeConcurrency?: LunaAcceptanceConcurrency; runtimeRoot?: string; windowTimeoutMs?: number }) {
  const runtimeRoot = resolve(options?.runtimeRoot ?? root)
  const packagedPath = process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE?.trim()
  const executablePath = packagedPath ? resolve(packagedPath) : undefined
  if (executablePath && !existsSync(executablePath)) throw new Error(`Packaged executable does not exist: ${executablePath}`)
  if (executablePath && options?.runtimeRoot) throw new Error('Choose either a built runtime root or a packaged executable')
  if (options?.oauthModel && !options.oauthEffort) throw new Error('An explicit OAuth model requires an explicit effort')
  if (executablePath && options?.oauthEffort) throw new Error('OAuth owner bootstrap is a source acceptance setup; packaged UI must use the ordinary executable launch')
  if (options?.runtimeRoot) for (const file of ['package.json', 'dist-electron/main/index.js', 'dist-renderer/index.html']) {
    if (!existsSync(join(runtimeRoot, file))) throw new Error(`Built runtime root is incomplete: ${join(runtimeRoot, file)}`)
  }
  const oauth = options?.oauthEffort ? oauthLunaLaunch(root, fixture.directory, fixture.profile, options.oauthEffort,
    options.oauthNativeConcurrency, { model: options.oauthModel, runtimeRoot }) : undefined
  const env = Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  // Packaged acceptance runs on-screen; an off-screen Windows compositor can
  // stall screenshot capture while the actual document is already ready.
  Object.assign(env, { VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: executablePath || options?.visible ? '0' : '1' })
  if (oauth) for (const name of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY']) delete env[name]
  if (executablePath) {
    delete env.ELECTRON_RUN_AS_NODE
    // As in the existing portability consumer, prove packaged resources work
    // without inheriting a development catalog or the repository cwd.
    env.COURSEWARE_COMPONENTS_DIR = join(fixture.directory, 'missing-packaged-components')
  }
  const app = await electron.launch({ cwd: executablePath ? fixture.directory : runtimeRoot,
    args: oauth?.args ?? [...(executablePath ? [] : [runtimeRoot]), `--user-data-dir=${fixture.profile}`], env,
    ...(executablePath ? { executablePath, timeout: 45_000 } : {}) })
  if (oauth) oauthApplications.add(app)
  let page: Page
  try {
    page = await app.firstWindow(options?.windowTimeoutMs ? { timeout: options.windowTimeoutMs } : executablePath ? { timeout: 45_000 } : undefined)
    if (executablePath) {
      const identity = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, appPath: app.getAppPath(),
        execPath: process.execPath, cwd: process.cwd(), userData: app.getPath('userData'),
        configuredComponentDirectory: process.env.COURSEWARE_COMPONENTS_DIR ?? '', pid: process.pid }))
      writeFileSync(join(fixture.directory, `packaged-launch-${identity.pid}.json`), JSON.stringify(identity, null, 2) + '\n')
      const canonical = (filename: string) => process.platform === 'win32' ? resolve(filename).toLowerCase() : resolve(filename)
      expect(identity.packaged).toBe(true)
      expect(canonical(identity.execPath)).toBe(canonical(executablePath))
      expect(canonical(identity.appPath)).toBe(canonical(join(dirname(executablePath), 'resources', 'app.asar')))
      expect(canonical(identity.cwd)).toBe(canonical(fixture.directory))
      expect(canonical(identity.userData)).toBe(canonical(fixture.profile))
    }
  } catch (error) { await closeM20(app); throw error }
  if (process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE === '1') {
    // Scope this network simulation to the private acceptance process/session.
    // It does not disable the Windows host network or claim a physical air gap.
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true })))
    await page.context().setOffline(true)
    writeFileSync(join(fixture.directory, 'electron-session-offline.json'), JSON.stringify({
      httpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false,
    }, null, 2) + '\n')
  }
  page.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900) })
  return { app, page }
}

export async function chooseM20Workspace(app: ElectronApplication, page: Page, workspace: string) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, workspace)
  await page.getByLabel('切换工作空间', { exact: true }).click()
  await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
  await expect(page.getByRole('tree', { name: '工作空间文件' })).toBeVisible()
}

export function m20Tree(page: Page) { return page.getByRole('tree', { name: '工作空间文件' }) }
export function m20Row(page: Page, name: string) { return m20Tree(page).getByRole('button', { name, exact: true }) }
export function m20VisibleTextEditor(page: Page) { return page.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true }) }

export async function m20OpenFile(page: Page, name: string, kind: 'course' | 'markdown' | 'text') {
  await m20Row(page, name).dblclick()
  await expect(page.locator('.workspace-document-tabs').getByRole('tab', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toHaveAttribute('aria-selected', 'true')
  if (kind === 'course') await expect(page.locator('.canvas-stage-stack, .flow-workspace').filter({ visible: true }).first()).toBeVisible()
  if (kind === 'markdown') await expect(page.locator('.ProseMirror').filter({ visible: true }).first()).toBeVisible()
  if (kind === 'text') { await expect(m20VisibleTextEditor(page)).toHaveCount(1); await expect(m20VisibleTextEditor(page)).toBeVisible() }
}

export async function m20Snapshot(page: Page, path: string) {
  return page.evaluate(async filename => (await window.desktopAPI.documents!.list()).find(entry => entry.binding.kind === 'file' && entry.binding.path === filename), path)
}

export async function m20Evidence(info: TestInfo, fixture: ReturnType<typeof m20Fixture>, page: Page, facts: Record<string, unknown>, error?: unknown) {
  if (error) { facts.status = 'failed'; facts.failure = error instanceof Error ? error.message : String(error) }
  const shot = join(fixture.directory, error ? 'failure.png' : 'accepted.png')
  await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined)
  if (existsSync(shot)) await info.attach(error ? 'M20 failure' : 'M20 result', { path: shot, contentType: 'image/png' })
  writeFileSync(join(fixture.directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n')
}

export async function closeM20(app: ElectronApplication) {
  let ownerError: unknown
  if (oauthApplications.has(app)) try {
    await app.evaluate(async () => {
      const verify = (globalThis as typeof globalThis & { __guolingVerifyOAuthAcceptanceOwner?: () => Promise<unknown> }).__guolingVerifyOAuthAcceptanceOwner
      if (verify) await verify()
    })
  } catch (error) { if (app.process().exitCode === null) ownerError = error }
  await app.evaluate(async ({ app, BrowserWindow }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    // Old frozen carriers lack this lifecycle addition; their historical runs
    // remain valid within scope. Current carriers settle their actual native jobs.
    await load('./dist-electron/main/ipc.js').shutdownDocxPreviews?.()
    BrowserWindow.getAllWindows().forEach(window => window.destroy()); app.exit(0)
  }).catch(() => undefined)
  await app.close().catch(() => undefined)
  if (ownerError) throw ownerError
}
