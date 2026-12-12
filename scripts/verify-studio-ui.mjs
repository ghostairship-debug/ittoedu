/** Exercise the production renderer with a local, model-free desktop bridge. Run after build:renderer. */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const output = new URL('../output/studio-ui/', import.meta.url)
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 790 }, locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    const subscribe = () => () => {}
    const empty = async () => []
    const noop = async () => {}
    const workspace = { workspaceId: 'work', rootPath: 'C:/workspace', managed: false, authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
    const conversation = {
      conversationId: 'one', workspaceId: workspace.workspaceId, title: '新会话', messages: [], attachmentIds: [],
      runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [],
      frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1,
    }
    window.desktopAPI = {
      onRequestSave: subscribe, onRequestSaveAndClose: subscribe, onRequestPreserveAndClose: subscribe,
      onLaunchFilesChanged: subscribe, onRequestFocusDocument: subscribe, onComponentLibraryChanged: subscribe,
      loadComponentCatalog: async () => ({ sources: [], packages: [], issues: [] }),
      listRecentProjects: empty, setDirtyState: noop, setWindowTitle: noop, reportDiagnostic: noop,
      documents: { list: empty, subscribe, recoverable: empty, recoverySummaries: empty },
      lessonFiles: {}, workspaceFiles: async () => ({}), lesson: async () => ({ recent: [], lessons: [], projects: [] }),
      execution: {
        workspace: async () => ({ workspace, conversations: [conversation] }),
        conversations: async () => [conversation], conversation: async () => conversation,
        subscribe, subscribeEdits: subscribe, edits: empty, submissions: empty, run: async () => null,
        events: async () => ({ events: [], cursor: 0, hasMore: false }),
        timeline: async conversationId => ({ conversationId, cursor: 0, items: [] }),
      },
      executionSettings: {
        read: async () => ({ secureStorageAvailable: true, modelFavorites: [], connections: [],
          profile: { revision: 1, updatedAt: '2026-12-12T00:00:00.000Z',
            roles: { conversation: null, vision: null, imageGenerate: null, imageEdit: null, compression: null } } }),
        knownModels: empty,
      },
    }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const studio = page.getByRole('dialog', { name: '工作流画布' })
  const shot = async name => {
    await page.mouse.move(5, 5)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.screenshot({ path: fileURLToPath(new URL(name + '.png', output)), animations: 'disabled', timeout: 60000 })
  }
  // Give ES modules and IndexedDB a common origin without starting a server or opening the network.
  const root = new URL('../dist-renderer/', import.meta.url)
  const origin = 'https://studio.invalid'
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const file = new URL('.' + url.pathname, root)
    if (url.origin !== origin || !file.href.startsWith(root.href)) return route.abort()
    try { await route.fulfill({ path: fileURLToPath(file) }) }
    catch { await route.fulfill({ status: 404, body: 'Missing asset' }) }
  })
  await page.goto(origin + '/index.html')
  await button('打开工作流画布').waitFor()
  await button('设计画布').waitFor()
  await shot('home')
  await button('设计画布').click()
  await studio.locator('.design-stage canvas').waitFor()
  await shot('design')
  await studio.getByLabel('设计名称').fill('海岸来信 · 片头')
  await button('关闭工作流画布').click()
  await button('分镜剪辑').click()
  await button('加入当前设计').click()
  await studio.locator('canvas[data-rendered]').waitFor()
  await studio.getByText('海岸来信 · 片头.png', { exact: true }).first().waitFor()
  await studio.getByLabel('分镜标题').fill('海岸来信 · 片头')
  await shot('story')
  await button('关闭工作流画布').click()
  await button('工作流画布').click()
  await studio.getByLabel('流程名称').waitFor()
  await shot('board')
  await studio.getByLabel('从模板新建').selectOption('report')
  await studio.getByText('研究简报', { exact: true }).first().waitFor()
  await shot('report')
  await button('批量调研').click()
  await studio.getByPlaceholder('例如，比较多个市场或研究问题').fill('课题 A\n课题 B\n课题 C')
  await button('新建工作流').click()
  await studio.getByLabel('流程名称').fill('分组研究')
  const first = studio.locator('.studio-node-body').first()
  const rect = await first.boundingBox()
  await page.mouse.move(rect.x + 40, rect.y + 40)
  await page.mouse.down()
  await page.mouse.move(rect.x + 100, rect.y + 75, { steps: 4 })
  await page.mouse.up()
  assert.ok(Math.abs((await first.boundingBox()).x - rect.x) > 5)
  await button('运行流程').click()
  assert.ok(await button('确认运行').isDisabled(), 'Cannot run without a model')
  await button('返回画布').click()
  await button('定时任务').click()
  await studio.getByLabel('任务内容').waitFor()
  await button('项目资料').click()
  await studio.locator('.studio-other input').first().waitFor({ state: 'attached' })
  await button('关闭工作流画布').click()
  await page.reload()
  await button('打开工作流画布').click()
  assert.equal(await studio.getByLabel('流程名称').inputValue(), '分组研究')
  await page.setViewportSize({ width: 640, height: 480 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => {
    const box = document.querySelector('.studio-viewport').getBoundingClientRect()
    return Array.from(document.querySelectorAll('.studio-node')).every(node => {
      const rect = node.getBoundingClientRect()
      return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right
    })
  })
  await shot('small')
  assert.deepEqual(errors, [])
  console.log('Studio navigation, design handoff, graph editing, model guard and reload passed.')
} finally { await browser.close() }
