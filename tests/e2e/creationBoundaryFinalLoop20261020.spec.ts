import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { action, active, bar, openProject } from './helpers/glxDesktopFiles'
import { chooseM20Workspace, closeM20 } from './helpers/g20M20Harness'

const root = process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT || resolve(__dirname, '../..')
const title = 'Boundary title', revised = 'Boundary title revised'
const feedback = 'The current input is retained. This deliberately longer feedback wraps inside the local activity while its main actions remain reachable. Supporting text stays available in the auxiliary scroll area.'
const arrived = 'Formal Next arrived'
const picture = 'figure.png', sound = 'voice.wav', program = 'activity.html'
const initial = 'mixed-initial.glx', saved = 'mixed-saved.glx', reader = 'mixed-offline.html'

// One second of audible 16 kHz mono PCM, independent of any document carrier.
function wave() {
  const sampleRate = 16_000, bytes = Buffer.alloc(44 + sampleRate * 2)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(sampleRate * 2, 40)
  for (let i = 0; i < sampleRate; i++) bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate) * 11_000), 44 + i * 2)
  return bytes
}

async function materials(directory: string) {
  const activity = `<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%}*{box-sizing:border-box}
    #stage{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto auto;gap:12px;padding:18px;background:#eff6ff;font:20px/1.3 Arial}
    h2,p{margin:0}button{font:inherit;padding:8px 16px}
    #cards{display:grid;grid-template-columns:1fr 1fr;gap:18px}#reference{height:90px;overflow:auto}
    nav{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  </style><section id="stage"><h2>Local activity</h2>
  <div id="cards"><p>Keep the ordinary title and figure independently editable. Reveal feedback, then play the local sound.</p>
  <aside id="reference">${'<p>Supporting information remains available.</p>'.repeat(12)}</aside></div>
  <div id="feedback"></div><nav><button id="reveal">Reveal feedback</button><button id="play">Play local audio</button>
  <output id="audio-status">Not played</output></nav>
  <audio id="voice" src="voice.wav"></audio></section><script>
  const stage=document.getElementById('stage'),audio=document.getElementById('voice'),status=document.getElementById('audio-status');
  document.getElementById('reveal').onclick=event=>{stage.dataset.clicked=String(event.isTrusted);document.getElementById('feedback').textContent=${JSON.stringify(feedback)}};
  document.getElementById('play').onclick=event=>{status.dataset.trusted=String(event.isTrusted);audio.play().then(()=>status.textContent='Playing').catch(error=>status.textContent='Audio failed: '+error.message)};
  audio.addEventListener('ended',()=>status.textContent='Audio ended');
  </script>`
  const html = `<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;width:1280px;height:720px;font:24px Arial}
    h1{position:absolute;left:40px;top:24px;width:1160px;height:65px;margin:0;font-size:36px}
    p{position:absolute;left:40px;top:105px;width:1100px;height:35px;margin:0}
    img{position:absolute;left:40px;top:170px;width:220px;height:150px}
    iframe{position:absolute;left:300px;top:160px;width:920px;height:480px;border:0}
    button{position:absolute;left:40px;top:530px;width:200px;height:50px;font:inherit}
  </style><h1>${title}</h1><p>Ordinary content and a local program share one formal page.</p>
  <img alt="Fixture figure" src="${picture}"><iframe title="Local activity" src="${program}"></iframe>
  <button id="advance" onclick="window.reader.next()">Formal Next</button>`
  await mkdir(directory)
  await writeFile(join(directory, sound), wave())
  await writeFile(join(directory, picture), await readFile(resolve(__dirname, '../fixtures/g20M17/local-media.png')))
  await writeFile(join(directory, program), activity)
  await writeFile(join(directory, 'mixed.html'), html)
  await writeFile(join(directory, 'arrival.html'), `<!doctype html><meta charset="utf-8"><h1>${arrived}</h1>`)
  return { activity, html }
}

async function launch(directory: string, workspace: string, errors: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && !/(?:API_KEY|TOKEN|SECRET|CREDENTIAL|ELECTRON_RUN_AS_NODE)/i.test(entry[0])))
  const app = await electron.launch({ cwd: root, args: ['.', `--user-data-dir=${directory}`],
    env: { ...env, VITE_DEV_SERVER_URL: '', COURSEWARE_CLI_DOGFOOD: '', [BACKGROUND_E2E_ENV]: '1' } })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => errors.push(e.message))
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!
      window.setContentSize(1600, 1000)
      window.webContents.setBackgroundThrottling(false)
    })
    await chooseM20Workspace(app, page, workspace)
    return { app, page }
  } catch (error) { await closeM20(app); throw error }
}
async function counters(app: ElectronApplication) {
  return app.evaluate(async ({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), requireProduct = createRequire(`${app.getAppPath()}/package.json`)
    const { executionDesktopService } = requireProduct('./dist-electron/main/workbench/execution/ExecutionDesktopService.js')
    const runs = await (await executionDesktopService()).runs.list()
    return { pid: process.pid, main: `${app.getAppPath()}/dist-electron/main/index.js`, profile: app.getPath('userData'),
      runs: runs.length, authorRequests: runs.reduce((sum: number, run: { requests: unknown[] }) => sum + run.requests.length, 0) }
  })
}
const frame = (page: Page) => active(page).locator('.glx-surface-page iframe.glx-frame')
const heading = (page: Page) => frame(page).contentFrame().locator('h1')
const chooseInput = (app: ElectronApplication, path: string) => app.evaluate(({ dialog }, filename) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] })
}, path)
const chooseOutput = (app: ElectronApplication, path: string) => app.evaluate(({ dialog }, filename) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: filename })
}, path)

async function current(page: Page) {
  const id = await active(page).getAttribute('data-document-id')
  if (!id) throw new Error('Missing active GLX document')
  const snapshot = await page.evaluate(id => window.desktopAPI.documents!.read(id), id)
  if (snapshot.model.kind !== 'text' || !snapshot.model.resources.glx) throw new Error('Expected a GLX v2 document')
  const path: string = JSON.parse(snapshot.model.source).entry
  return { snapshot, path, source: Buffer.from(snapshot.model.resources.assets[path]!).toString() }
}

// Use the same scoped document gateway as authoring tools. No model runs are started.
async function throughGateway(app: ElectronApplication, workspace: string, documentId: string, path?: string) {
  return app.evaluate(async ({ app }, input) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    const runId = input.path ? 'f03-edit' : 'f03-export'
    await host.tools.beginRun({ runId, actor: 'human', documents: [{ documentId: input.documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: input.workspace } })
    try {
      const { target } = await host.tools.completeOpenedDocument(runId, { documentId: input.documentId, writable: true }, { selection: 'preserve' })
      if (!input.path) {
        await host.tools.loadToolFamilies(runId, ['build'])
        return await host.tools.execute(runId, 'export', { name: 'document.export',
          input: { target, format: 'html-offline', destination: input.reader } })
      }
      const file = { source: 'project', project: target, path: input.path }
      const before = await host.tools.execute(runId, 'read', { name: 'file.read', input: file })
      if (before.kind !== 'read' || !before.data.version) throw new Error('Cannot read current original: ' + JSON.stringify(before))
      return await host.tools.execute(runId, 'edit', { name: 'file.patch', input: { ...file,
        expectedVersion: before.data.version, oldText: input.title, newText: input.revised } })
    } finally { await host.tools.stop(runId) }
  }, { workspace, documentId, path, title, revised, reader })
}

// Project the center through every nested, CSS-scaled viewport. Chromium's
// editor overlay receives a double click, while preview receives real input.
async function hit(page: Page, target: Locator, edit = false) {
  await expect(target).toBeVisible()
  const calculate = async () => {
    let point = await target.evaluate(async (element, editing) => {
      await document.fonts.ready
      const rect = element.getBoundingClientRect()
      const x = rect.x + (editing ? Math.min(50, rect.width / 2) : rect.width / 2), y = rect.y + rect.height / 2
      if (!editing && !element.contains(document.elementFromPoint(x, y))) throw new Error('Activity control is obscured')
      return { x, y }
    }, edit)
    let child = await (await target.elementHandle())!.ownerFrame()
    while (child?.parentFrame()) {
      const node = await child.frameElement()
      const box = await node.evaluate(el => {
        const frame = el as HTMLIFrameElement, { x, y, width, height } = frame.getBoundingClientRect()
        return { x, y, sx: width / frame.offsetWidth, sy: height / frame.offsetHeight, left: frame.clientLeft, top: frame.clientTop }
      })
      point = { x: box.x + (point.x + box.left) * box.sx, y: box.y + (point.y + box.top) * box.sy }
      child = child.parentFrame()
    }
    return point
  }
  let point = await calculate()
  if (edit) return page.mouse.dblclick(point.x, point.y)
  // Preview hides the rail and rescales the canvas after the DOM is visible.
  await expect.poll(async () => {
    point = await calculate()
    await page.mouse.move(point.x - 1, point.y)
    await page.mouse.move(point.x, point.y)
    if (await target.evaluate(element => element.matches(':hover'))) return 'ready'
    return page.evaluate(p => ({ p, hit: document.elementFromPoint(p.x, p.y)?.tagName }), point)
  }, { timeout: 10_000 }).toBe('ready')
  await page.mouse.click(point.x, point.y)
}

async function geometry(surface: Locator) {
  const nodes = surface.contentFrame().locator('h1,p,img,iframe,#advance')
  await expect(nodes).toHaveCount(5)
  return nodes.evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { tag: element.tagName, x, y, width, height }
  }))
}

async function runActivity(page: Page, surface: Locator) {
  const content = surface.contentFrame()
  await expect(content.locator('h1')).toHaveText(revised)
  const picture = content.getByAltText('Fixture figure')
  await expect(picture).toBeVisible()
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  const stage = content.frameLocator('iframe[title="Local activity"]').locator('#stage')
  await hit(page, stage.locator('#reveal'))
  await expect(stage.locator('#feedback')).toHaveText(feedback)
  await hit(page, stage.locator('#play'))
  await expect(stage.locator('#audio-status')).toHaveText('Audio ended', { timeout: 10_000 })
  const details = await stage.evaluate(element => {
    const stage = element as HTMLElement, audio = stage.querySelector('audio')!
    const status = stage.querySelector('#audio-status')!, reference = stage.querySelector('#reference')!
    const bounds = stage.getBoundingClientRect(), feedback = stage.querySelector('#feedback')!.getBoundingClientRect()
    const action = stage.querySelector('#play')!.getBoundingClientRect()
    return { trustedReveal: stage.dataset.clicked, trustedAudio: status.getAttribute('data-trusted'),
      ended: audio.ended, time: audio.currentTime, duration: audio.duration, auxiliaryOverflow: reference.scrollHeight > reference.clientHeight,
      reachable: action.bottom <= bounds.bottom + 1 && action.left >= bounds.left - 1 && action.right <= bounds.right + 1
        && feedback.bottom <= action.top + 1 && stage.scrollHeight <= stage.clientHeight + 1 }
  })
  expect(details).toMatchObject({ trustedReveal: 'true', trustedAudio: 'true', ended: true, auxiliaryOverflow: true, reachable: true })
  expect(details.duration).toBeCloseTo(1)
  expect(details.time).toBeCloseTo(details.duration)
  return details
}

test('F03 mixed HTML, nested audio and navigation survive GLX editing, save as, a new profile and offline playback', async ({}, info) => {
  test.setTimeout(180_000)
  const workspace = info.outputPath('workspace'), source = join(workspace, 'input')
  await mkdir(workspace)
  const original = await materials(source)
  const errors: string[] = [], facts: Record<string, unknown> = {}
  const warm = await launch(info.outputPath('warm-profile'), workspace, errors)
  const initialPath = join(workspace, initial), savedPath = join(workspace, saved)
  const changed = original.html.replace(title, revised)
  let warmPid: number
  try {
    const { app, page } = warm
    const before = await counters(app)
    warmPid = before.pid
    facts.warmBefore = before
    await chooseInput(app, join(source, 'mixed.html'))
    const menu = page.getByRole('button', { name: '导入原件与资料', exact: true }).first()
    if (!await menu.isVisible()) await page.getByLabel('新建标签页').first().click()
    await menu.click()
    await page.getByRole('button', { name: '从原件创建工程' }).click()
    await expect(heading(page)).toHaveText(title)
    await chooseInput(app, join(source, 'arrival.html'))
    await action(page, '导入网页').click()
    await expect(heading(page)).toHaveText(arrived)
    await active(page).locator('.glx-rail-page').first().click()
    await expect(heading(page)).toHaveText(title)

    const draft = await current(page)
    expect(draft.source).toBe(original.html)
    const layout = await geometry(frame(page))
    const edit = await throughGateway(app, workspace, draft.snapshot.documentId, draft.path)
    expect(edit).toMatchObject({ kind: 'read', data: { status: 'applied', path: draft.path, revision: draft.snapshot.revision + 1 } })
    facts.edit = edit
    await expect(heading(page)).toHaveText(revised)
    expect((await current(page)).source).toBe(changed)
    expect(await geometry(frame(page))).toEqual(layout)
    await bar(page).getByTitle('撤销', { exact: true }).click()
    await expect(heading(page)).toHaveText(title)
    expect((await current(page)).source).toBe(original.html)
    await bar(page).getByTitle('重做', { exact: true }).click()
    await expect(heading(page)).toHaveText(revised)
    expect((await current(page)).source).toBe(changed)
    expect(await geometry(frame(page))).toEqual(layout)

    await chooseOutput(app, initialPath)
    await action(page, '保存').click()
    await expect(action(page, '已保存')).toBeVisible()
    expect((await current(page)).snapshot).toMatchObject({ dirty: false, binding: { kind: 'file', path: initialPath } })
    await action(page, '预览').click()
    facts.warm = await runActivity(page, frame(page))
    await page.screenshot({ path: info.outputPath('warm-running.png') })
    await hit(page, frame(page).contentFrame().locator('#advance'))
    await expect(heading(page)).toHaveText(arrived)
    await action(page, '上一页').click()
    await expect(heading(page)).toHaveText(revised)
    await action(page, '返回编辑').click()

    await chooseOutput(app, savedPath)
    await action(page, '交付').click()
    const dialog = page.getByRole('dialog', { name: '交付中心' })
    await dialog.getByRole('radio', { name: '可编辑工程' }).check()
    await dialog.getByRole('button', { name: '另存工程', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText(savedPath, { timeout: 30_000 })
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    expect((await current(page)).snapshot).toMatchObject({ dirty: false, binding: { kind: 'file', path: savedPath } })
    const after = await counters(app)
    facts.warmAfter = after
    expect(after.authorRequests - before.authorRequests).toBe(0)
    expect(after.authorRequests).toBe(0)
  } finally { await closeM20(warm.app) }

  // Remove the import directory from its original path before the new process
  // starts. Its preview and the exported reader must consume the GLX members.
  await rename(source, info.outputPath('retained-input'))
  const model = await readGlxModel(savedPath)
  if (model.kind !== 'text' || !model.resources.glx) throw new Error('Save As did not create a GLX v2 project')
  const entry: string = JSON.parse(model.source).entry
  const relative = (name: string) => entry.slice(0, entry.lastIndexOf('/') + 1) + name
  const assets = model.resources.assets
  expect(Buffer.from(assets[entry]!).toString()).toBe(changed)
  expect(Buffer.from(assets[relative(program)]!).toString()).toBe(original.activity)
  expect(assets[relative(picture)]!.byteLength).toBeGreaterThan(0)
  expect(model.resources.glx.media[relative(sound)]!.size).toBeGreaterThan(32_000)

  const cold = await launch(info.outputPath('cold-profile'), workspace, errors)
  try {
    const { app, page } = cold
    const before = await counters(app)
    facts.coldBefore = before
    expect(before.pid).not.toBe(warmPid)
    expect(before.profile).toBe(info.outputPath('cold-profile'))
    await openProject(page, saved)
    await expect(heading(page)).toHaveText(revised)
    await expect(active(page)).toHaveAttribute('data-preview', 'false')
    await hit(page, heading(page), true)
    const editor = page.getByRole('region', { name: '原件编辑' })
    await expect(editor.getByLabel('选中文字')).toHaveValue(revised)
    await page.screenshot({ path: info.outputPath('cold-editor.png') })
    await editor.getByRole('button', { name: '返回画布' }).click()
    const { snapshot } = await current(page)
    expect(snapshot).toMatchObject({ dirty: false, undoDepth: 0, binding: { path: savedPath } })
    await action(page, '预览').click()
    facts.cold = await runActivity(page, frame(page))
    await page.screenshot({ path: info.outputPath('cold-running.png') })
    const receipt = await throughGateway(app, workspace, snapshot.documentId)
    expect(receipt).toMatchObject({ kind: 'read', data: { status: 'written', format: 'html-offline',
      path: join(workspace, reader), exportedRevision: snapshot.revision } })
    facts.export = receipt
    const after = await counters(app)
    facts.coldAfter = after
    expect(after.authorRequests - before.authorRequests).toBe(0)
    expect(after.authorRequests).toBe(0)
  } finally { await closeM20(cold.app) }

  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    const network: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
    await page.goto(pathToFileURL(join(workspace, reader)).href)
    const surface = page.locator('[data-page="start"] iframe[data-view]')
    facts.offline = await runActivity(page, surface)
    await page.screenshot({ path: info.outputPath('offline-running.png') })
    await hit(page, surface.contentFrame().locator('#advance'))
    await expect(page.frameLocator('[data-page]:visible iframe[data-view]').locator('h1')).toHaveText(arrived)
    await page.screenshot({ path: info.outputPath('offline-next.png') })
    expect(network).toEqual([])
    expect(errors).toEqual([])
    await info.attach('F03 GLX and offline reader', { body: JSON.stringify({ ...facts, network, errors }, null, 2), contentType: 'application/json' })
  } finally { await browser.close() }
})
