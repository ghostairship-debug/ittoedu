// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { compileDelivery } from '../../src/core/delivery'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Awaited<ReturnType<typeof launchTestChromium>>
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

const childHtml = '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body><img src="diagram.png" alt="示意图"><button id="counter">次数：0</button><a href="#counter">回到计数器</a><script src="experiment.js"></script></body></html>'
const shellHtml = '<!doctype html><html><head><style>html,body{margin:0}main{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:20px}iframe{width:100%;height:160px;border:0}.note{font:24px Arial}</style></head><body><main><p class="note">先预测，再观察。</p><iframe id="experiment" title="独立实验" src="interaction/experiment.html"></iframe></main></body></html>'


async function openReader(html: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-reader-'))
  const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 480 } })
  onTestFinished(async () => {
    await page.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const file = path.join(root, '读者.html')
  await fs.writeFile(file, html)
  page.setDefaultTimeout(5000)
  await page.goto(pathToFileURL(file).href)
  return page
}

async function importExperiment(shell: string, extraScript = '') {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'local-interaction-import-'))
  const host = new DocumentHostService(path.join(folder, 'journal'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 })
  })
  const root = path.join(folder, 'source')
  const sourcePath = path.join(root, 'lesson.html'), interaction = path.join(root, 'interaction')
  await fs.mkdir(interaction, { recursive: true })
  await fs.writeFile(sourcePath, shell)
  await fs.writeFile(path.join(interaction, 'experiment.html'), childHtml)
  await fs.writeFile(path.join(interaction, 'theme.css'), 'body{margin:0;background:#dcfce7}button{font:24px Arial;color:#14532d}img{width:20px;height:20px}')
  await fs.writeFile(path.join(interaction, 'experiment.js'), 'window.loadRuns=(window.loadRuns||0)+1;let n=0;document.getElementById("counter").addEventListener("click",()=>document.getElementById("counter").textContent="次数："+ ++n);')
  await sharp({ create: { width: 2, height: 3, channels: 4, background: '#16a34a' } }).png().toFile(path.join(interaction, 'diagram.png'))

  if (extraScript) await fs.appendFile(path.join(interaction, 'experiment.js'), extraScript)
  const { model } = await importGlxOriginal(host, { path: sourcePath }, async requested => requested)
  const project = modelToProjectData(model)
  const entry = project.manifest.entry
  const resolve = (sibling: string) => path.posix.join(path.posix.dirname(entry), 'interaction', sibling)
  expect(project.files[entry]).toBe(shell)
  expect(project.files[resolve('experiment.html')]).toBe(childHtml)
  expect(project.files[resolve('experiment.js')]).toContain('window.loadRuns')
  expect(project.files[resolve('theme.css')]).toContain('color:#14532d')
  expect(await sharp(project.files[resolve('diagram.png')]).metadata()).toMatchObject({ width: 2, height: 3 })
  await fs.rm(root, { recursive: true })
  const session = new ProjectEditSession(project)
  async function reopen() {
    const bytes = await createGlxBytes(projectDataToGlxModel(session.snapshot(), model))
    const reopened = modelToProjectData(await readGlxModel(bytes))
    expect(reopened.files[entry]).toBe(session.snapshot().files[entry])
    return openReader((await compileDelivery(reopened)).html)
  }
  return { session, entry, reopen }
}

it('keeps the live local interaction through a source edit, offline reopen and responsive reflow', async () => {
  const shell = shellHtml.replace('</main>', `</main><button onclick="document.querySelector('p').textContent='改过的说明。';document.querySelector('iframe').style.order=-1">调整说明</button>`)
  const { session, entry, reopen } = await importExperiment(shell)
  expect(await executeGlxSourceTool(session, { name: 'file.patch', input: {
    path: entry, source: 'project', oldText: '先预测，再观察。', newText: '先预测，再操作独立实验。',
  } })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const page = await reopen()
  const iframe = page.locator('#experiment')
  const frame = page.frameLocator('#experiment')
  const counter = frame.locator('#counter')
  expect(await page.locator('.note').textContent()).toBe('先预测，再操作独立实验。')
  expect(await iframe.boundingBox()).toMatchObject({ x: 410, width: 370, height: 160 })
  expect(await frame.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(2)
  expect(await counter.evaluate(el => getComputedStyle(el).color)).toBe('rgb(20, 83, 45)')
  const original = await iframe.evaluateHandle(el => (el as HTMLIFrameElement).contentDocument)
  await counter.click()
  expect(await counter.textContent()).toBe('次数：1')
  await frame.getByRole('link', { name: '回到计数器' }).click()
  expect(await counter.evaluate(el => el.matches(':target'))).toBe(true)
  await page.getByRole('button', { name: '调整说明' }).click()
  await page.setViewportSize({ width: 600, height: 480 })
  expect(await page.locator('.note').textContent()).toBe('改过的说明。')
  expect(await iframe.boundingBox()).toMatchObject({ x: 20, width: 270, height: 160 })
  expect(await iframe.evaluate((el, doc) => (el as HTMLIFrameElement).contentDocument === doc, original)).toBe(true)
  expect(await counter.evaluate(() => Reflect.get(window, 'loadRuns'))).toBe(1)
  await counter.click()
  expect(await counter.textContent()).toBe('次数：2')
})

it('keeps shared shell and child scripts connected without changing their author source contract', async () => {
  const shell = shellHtml.replace('</body>', '<script>window.sharedShell="kept"</script></body>')
  const script = 'document.getElementById("counter").addEventListener("click",event=>event.target.dataset.shared=parent.sharedShell);'
  const { reopen } = await importExperiment(shell, script)
  const page = await reopen()
  const counter = page.frameLocator('#experiment').getByRole('button')
  await counter.click()
  expect(await counter.textContent()).toBe('次数：1')
  expect(await counter.getAttribute('data-shared')).toBe('kept')
  expect(await page.evaluate(() => Reflect.get(window, 'sharedShell'))).toBe('kept')
})

it('preserves explicit srcdoc parent access and sandbox restrictions in a standalone reader', async () => {
  const independent = `srcdoc="&lt;button onclick=&quot;this.textContent='观察'&quot;&gt;揭示&lt;/button&gt;"`
  const html = `<!doctype html><title>实验</title>
    <iframe id="local" ${independent}></iframe>
    <iframe id="parent" srcdoc="&lt;button onclick=&quot;this.textContent=parent.document.title&quot;&gt;揭示&lt;/button&gt;"></iframe>
    <iframe id="sandbox" sandbox ${independent}></iframe>`
  const model = createGlxModel({ title: '实验', files: { 'lesson.html': Buffer.from(html) } })
  const page = await openReader((await compileDelivery(modelToProjectData(model))).html)
  for (const [id, expected] of [['local', '观察'], ['parent', '实验'], ['sandbox', '揭示']]) {
    const button = page.frameLocator('#' + id).getByRole('button')
    await button.click()
    expect(await button.textContent()).toBe(expected)
  }
})
