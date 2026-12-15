import { chromium, expect, test, type Browser, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'

// Run against an existing output. This test never creates, imports or edits a project.
test.use({ video: 'off', trace: 'off', screenshot: 'off' })
const elapsed = (start: number) => Math.round(performance.now() - start)

async function photograph(app: ElectronApplication, page: Page, path: string) {
  try { await page.screenshot({ path, timeout: 3500, scale: 'css' }) }
  catch {
    const bytes = await app.evaluate(async ({ BrowserWindow }) =>
      [...(await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG()])
    writeFileSync(path, Buffer.from(bytes))
  }
}

async function offlineView(browser: Browser, directory: string, file: string, width: number, height: number) {
  const page = await browser.newPage({ viewport: { width, height }, offline: true, isMobile: width === 390, hasTouch: width === 390 })
  const errors: string[] = [], failed: string[] = [], external: string[] = []
  page.on('pageerror', error => errors.push(error.message.slice(0, 350)))
  page.on('requestfailed', request => failed.push(request.url().slice(0, 170)))
  page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url().slice(0, 170)) })
  const start = performance.now()
  try {
    await page.goto(pathToFileURL(file).href)
    await page.evaluate(async () => { await (window as Window & { coursePlayerReady?: Promise<unknown> }).coursePlayerReady })
    await expect(page.locator('#course-root :is(iframe, [data-component-object], [data-compiled-node]):visible').first()).toBeVisible()
    const playerReadyMs = elapsed(start)
    // Give the initial presentation the same settling interval as the previous blind screenshots.
    await page.waitForTimeout(700)
    const frames = await Promise.all(page.frames().map(frame => frame.evaluate(() => ({
      width: innerWidth, height: innerHeight, text: document.body?.innerText.slice(0, 1100),
      scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
      images: Array.from(document.images, img => [img.naturalWidth, img.naturalHeight]),
      controls: document.querySelectorAll('button,input,[role=button],select,textarea,a[href]').length,
    }))))
    const diagnostic = await page.locator('#course-diagnostic:visible').allTextContents()
    return { width, height, playerReadyMs, frames, diagnostic, external, failed, errors }
  } finally {
    await page.screenshot({ path: join(directory, width + '.png') })
    await page.close()
  }
}

async function offlineViews(directory: string, file: string) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    return await Promise.all([[1366, 768], [390, 844]].map(([w, h]) => offlineView(browser, directory, file, w!, h!)))
  } finally { await browser.close() }
}

test('cold-open a GLX copy and deliver a single offline HTML from the desktop export menu', async () => {
  test.skip(!process.env.GLX_RECEIPT || !(process.env.GLX_FILE || process.env.GLX_EXPORTED_HTML), 'Provide an input and a fresh GLX_RECEIPT')
  test.setTimeout(150_000)
  const directory = resolve(process.env.GLX_RECEIPT!)
  mkdirSync(directory, { recursive: true })
  if (readdirSync(directory).length) throw Error('GLX_RECEIPT must be a new evidence directory')
  if (process.env.GLX_EXPORTED_HTML) {
    const file = resolve(process.env.GLX_EXPORTED_HTML)
    const views = await offlineViews(directory, file)
    writeFileSync(join(directory, 'views.json'), JSON.stringify({ file, views, scope: 'Offline reopen only' }, null, 2))
    return
  }
  const source = resolve(process.env.GLX_FILE!)
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const name = basename(source), copy = join(workspace, name), file = join(directory, 'offline.html')
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const errors: string[] = []
  const facts: Record<string, unknown> = {
    source, copy, file, errors, startedAt: new Date().toISOString(), status: 'opening',
    scope: 'Automated desktop open, UI export and offline Chromium launch. No content or interaction verdict.',
  }
  const persist = () => writeFileSync(join(directory, 'delivery.json'), JSON.stringify(facts, null, 2))
  persist()
  let app: ElectronApplication | undefined, page: Page | undefined
  const prior = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const start = performance.now()
    const desktop = await launchM20({ directory, workspace, profile }, { runtimeRoot: resolve(__dirname, '../..') })
    app = desktop.app
    page = desktop.page
    facts.launchMs = elapsed(start)
    facts.pid = app.process().pid
    page.on('pageerror', error => errors.push(error.message.slice(0, 350)))
    await chooseM20Workspace(app, page, workspace)
    const row = m20Row(page, name)
    await expect(row).toBeVisible()
    const open = performance.now()
    await row.dblclick()
    const editor = page.locator('.course-editor-frame:visible')
    await expect(editor).toBeVisible()
    facts.editorShellMs = elapsed(open)
    const surface = editor.locator('[data-program-viewport], .canvas-stage-stack, .component-flow-viewport, .flow-workspace, .spatial-surface').filter({ visible: true }).first()
    await expect(surface).toBeVisible()
    if (await surface.evaluate(node => node.hasAttribute('data-program-viewport'))) {
      const program = surface.locator('[data-component-placement="program"] iframe').first().contentFrame()
      await expect(program.locator('body > :not(script,style,link):visible').first()).toBeVisible({ timeout: 20_000 })
      facts.images = await program.locator('body').evaluate(async () => {
        const images = [...document.images].filter(image => image.loading !== 'lazy')
        await Promise.allSettled([document.fonts.ready, ...images.map(image => image.decode())])
        return images.map(image => [image.naturalWidth, image.naturalHeight])
      })
    }
    facts.openMs = elapsed(open)
    facts.launchToOpenMs = elapsed(start)
    const id = await editor.getAttribute('data-document-id')
    const inspect = () => desktop.page.evaluate(async id => {
      const { model, revision, dirty } = await window.desktopAPI.documents!.read(id!)
      if (model.kind !== 'course-v10') throw Error('Expected GLX')
      const { project } = model
      return { revision, dirty, title: project.title, roots: project.rootIds, assets: Object.keys(model.resources.assets),
        instances: Object.values(project.instances).map(({ id, definitionId }) => ({ id, definitionId })) }
    }, id)
    const before = await inspect()
    facts.opened = before
    facts.status = 'exporting'
    persist()
    await page.waitForTimeout(700)
    await photograph(app, page, join(directory, 'desktop.png'))
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
    const exporting = performance.now()
    await editor.getByTestId('export-menu-trigger').click()
    await editor.getByTestId('export-single-html').click()
    const dialog = page.getByRole('alertdialog', { name: /单 HTML 导出预检/ })
    let accepted: number | undefined
    const large = page.getByRole('button', { name: '仍导出单 HTML' })
    await expect.poll(async () => {
      if (existsSync(file)) return statSync(file).size
      if (!accepted && await dialog.isVisible()) {
        facts.preflightMs = elapsed(exporting)
        facts.preflight = await dialog.innerText()
        persist()
        accepted = performance.now()
        await dialog.getByRole('button', { name: '继续导出', exact: true }).press('Enter')
        await expect(dialog).toBeHidden({ timeout: 6000 })
      }
      if (await large.isVisible()) await large.click()
      return 0
    }, { timeout: 60_000, intervals: [30, 50, 100, 150] }).toBeGreaterThan(0)
    facts.exportMs = elapsed(exporting)
    facts.confirmToFileMs = accepted ? elapsed(accepted) : null
    facts.bytes = statSync(file).size
    facts.status = 'exported'
    persist()
    expect(await inspect()).toEqual(before)
    await closeM20(app)
    app = undefined
    facts.views = await offlineViews(directory, file)
    facts.status = 'exported-and-opened'
  } catch (error) {
    facts.failure = String(error)
    if (app && page) await photograph(app, page, join(directory, 'failure.png')).catch(() => {})
    throw error
  } finally {
    if (prior === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = prior
    facts.finishedAt = new Date().toISOString()
    persist()
    if (app) await closeM20(app)
  }
})
