/** Exercise the production renderer with a local, model-free desktop bridge. Run after build:renderer. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { require } from 'tsx/cjs/api'

const { legacyBoard } = require('../tests/fixtures/legacyStudioBoards.ts', import.meta.url)

const parent = new URL('../output/studio-ui/', import.meta.url)
await mkdir(parent, { recursive: true })
const output = await mkdtemp(fileURLToPath(new URL('check-', parent)))
console.log('Studio evidence', output)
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
        draft: async input => {
          Object.assign(conversation, { inputDraft: input.text, revision: conversation.revision + 1 })
          return structuredClone(conversation)
        },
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
  const studio = page.getByRole('region', { name: '工作流画布', exact: true })
  const inspector = page.locator('.workspace-inspectors')
  const openTool = async name => {
    await page.locator('.workspace-studio-menu > summary').click()
    const tools = page.locator('.lesson-new-tab-popover').getByRole('group', { name: '可用创作工具' })
    if (name === '定时任务' || name === '项目资料') await tools.getByRole('button', { name: '更多工具' }).click()
    await tools.getByRole('button', { name, exact: true }).click()
  }
  const composer = page.getByRole('textbox', { name: '给果铃AI发消息' })
  const cite = async (label, value) => {
    await composer.fill('保留这句 @')
    await page.getByRole('option', { name: /当前选区/ }).click()
    assert.ok((await composer.inputValue()).startsWith('保留这句'))
    await page.getByRole('button', { name: /^查看引用与附件/ }).click()
    const dialog = page.getByRole('dialog', { name: '引用与附件' })
    const detail = dialog.locator('details').filter({ hasText: '选区快照' }).first()
    await detail.locator('summary').click()
    const text = await detail.locator('pre').innerText()
    assert.ok(text.includes(label + ' · 选区快照') && text.includes(value), text)
    await detail.getByRole('button', { name: /移除选区快照/ }).click()
    await page.keyboard.press('Escape')
    await composer.fill('')
  }
  const shot = async name => {
    await page.mouse.move(5, 5)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', timeout: 60000 })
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
  await button('工作流画布').waitFor()
  await button('设计画布').waitFor()
  await shot('home')
  await button('设计画布').click()
  await studio.locator('.design-stage canvas').waitFor()
  const sessions = page.getByRole('complementary', { name: '会话列表' })
  const files = page.getByRole('region', { name: '资源管理器' })
  await sessions.waitFor()
  await files.waitFor()
  assert.equal(await inspector.isVisible(), false)
  await shot('design')
  const designBox = await studio.locator('.design-stage').boundingBox()
  await button('展开对话').click()
  await button('收起对话').waitFor()
  await page.getByText('当前会话暂无消息', { exact: true }).waitFor()
  assert.equal(await page.getByRole('region', { name: '开始创作' }).count(), 0)
  assert.deepEqual(await studio.locator('.design-stage').boundingBox(), designBox)
  await page.keyboard.press('Escape')
  await button('展开对话').waitFor()
  await button('图层').click()
  await inspector.waitFor()
  assert.ok(await sessions.isVisible() && await files.isVisible())
  assert.ok((await inspector.boundingBox()).x > (await studio.boundingBox()).x)
  await inspector.getByLabel('设计名称').fill('海岸来信 · 片头')
  await button('添加').click()
  await page.getByRole('menuitem', { name: '引用当前画布' }).click()
  await page.getByRole('button', { name: /^查看引用与附件 · 海岸来信 · 片头/ }).click()
  await button('移除画布快照 海岸来信 · 片头').click()
  await page.keyboard.press('Escape')
  await button('图层').click()
  await button('侧边栏').click()
  const floating = studio.getByRole('toolbar', { name: '设计操作' })
  await floating.waitFor()
  const zoom = floating.locator('[popover].design-zoom')
  assert.equal(await zoom.isVisible(), false)
  await button('画布缩放').click()
  await zoom.waitFor()
  const menuBox = await zoom.boundingBox()
  assert.ok(menuBox.x + menuBox.width <= page.viewportSize().width)
  await page.keyboard.press('Escape')
  await button('侧边栏').click()
  await button('图层').click()
  await studio.locator('.design-hit[title="标题"]').click()
  await cite('设计图层', '海岸来信')
  await page.evaluate(() => {
    const api = window.desktopAPI
    const original = api.executionSettings.read
    const conversation = { workspaceId: 'work', conversationId: 'card', revision: 1, messages: [] }
    api.executionSettings.read = async () => ({
      ...(await original()), profile: { revision: 1, roles: { conversation: { connectionId: 'local', model: 'test' } } },
      connections: [{ connection: { id: 'local', billing: { kind: 'token-plan' } }, hasCredential: true }],
    })
    api.execution.createConversation = async () => conversation
    api.execution.deleteConversation = async () => {}
    api.execution.send = async request => {
      window.lastEdit = request
      api.executionSettings.read = original
      const text = JSON.stringify({ changes: [{ id: 1, patch: { text: '潮声来信' } }] })
      return { conversation: { ...conversation, messages: [{ role: 'assistant', runId: 'trial', text }] },
        submission: { submissionId: request.submissionId, runId: 'trial', state: 'accepted' },
        run: { runId: 'trial', status: 'completed' } }
    }
    const read = api.execution.conversation
    api.execution.conversation = (id, key) => key === 'card' ? Promise.resolve(conversation) : read(id, key)
  })
  const instruction = '将标题改为潮声来信'
  await composer.fill(instruction)
  await button('预览当前选区修改').click({ timeout: 4000 }).catch(async error => {
    await shot('preview-unavailable')
    console.log('Draft and available controls', await composer.inputValue(), await page.locator('.execution-assistant__actions button').evaluateAll(nodes => nodes.map(node => node.ariaLabel)), errors)
    throw error
  })
  const proposal = page.getByRole('dialog', { name: '设计图层 AI 修改' })
  await proposal.waitFor({ timeout: 5500 })
  await proposal.getByText(/海岸来信.*→.*潮声来信/).waitFor({ timeout: 5500 })
  const request = await page.evaluate(() => window.lastEdit)
  assert.equal(request.conversationId, 'card')
  assert.ok(request.text.includes(instruction) && request.text.includes('海岸来信'))
  assert.equal(await inspector.getByLabel('图层文字').inputValue(), '海岸来信')
  await shot('selection-preview')
  await proposal.getByRole('button', { name: '应用修改', exact: true }).click()
  await page.keyboard.press('Escape')
  await proposal.waitFor({ state: 'hidden', timeout: 5500 })
  assert.equal(await inspector.getByLabel('图层文字').inputValue(), '潮声来信')
  assert.equal(await composer.inputValue(), instruction)
  await button('撤销设计').click()
  assert.equal(await inspector.getByLabel('图层文字').inputValue(), '海岸来信')
  await composer.fill('')
  await openTool('分镜剪辑')
  assert.equal(await inspector.isVisible(), false)
  await button('加入当前设计').click()
  await button('镜头设置').click()
  await studio.locator('canvas[data-rendered]').waitFor()
  await studio.getByText('海岸来信 · 片头.png', { exact: true }).first().waitFor()
  await studio.getByLabel('分镜标题').fill('海岸来信 · 片头')
  await shot('story')
  await cite('当前镜头', 'caption')
  await page.getByRole('tab', { name: '设计画布' }).click()
  assert.equal(await inspector.getByLabel('图层文字').inputValue(), '海岸来信')
  await cite('设计图层', '海岸来信')
  await button('关闭 分镜剪辑 标签页').click()
  assert.equal(await page.getByRole('tab', { name: '设计画布' }).getAttribute('aria-selected'), 'true')
  await button('关闭 设计画布 标签页').click()
  await button('工作流画布').click()
  await button('节点属性').click()
  await inspector.getByLabel('流程名称').waitFor()
  await shot('board')
  await studio.getByText('添加第一个节点').waitFor()
  await studio.locator('input[type=file][accept=".json"]').setInputFiles({
    name: '旧调研工作流.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacyBoard('report'))),
  })
  await studio.getByText('研究简报', { exact: true }).first().waitFor()
  await shot('report')
  await button('批量调研').click()
  await studio.getByPlaceholder('例如，比较多个市场或研究问题').fill('课题 A\n课题 B\n课题 C')
  await studio.getByRole('dialog', { name: '批量调研' }).getByRole('button', { name: '新建工作流' }).click()
  await inspector.getByLabel('流程名称').fill('分组研究')
  const first = studio.locator('.studio-node-body').first()
  const rect = await first.boundingBox()
  await page.mouse.move(rect.x + 40, rect.y + 40)
  await page.mouse.down()
  await page.mouse.move(rect.x + 100, rect.y + 75, { steps: 4 })
  await page.mouse.up()
  assert.ok(Math.abs((await first.boundingBox()).x - rect.x) > 5)
  await cite('工作流节点', 'task')
  await button('运行流程').click()
  assert.ok(await button('确认运行').isDisabled(), 'Cannot run without a model')
  await button('返回画布').click()
  await openTool('定时任务')
  await studio.getByRole('region', { name: '本地定时任务' }).getByLabel('任务内容').waitFor()
  await openTool('项目资料')
  await studio.getByLabel('搜索项目资料').waitFor()
  await button('新建条目').click()
  await studio.getByLabel('条目内容').fill('仅引用当前条目')
  await cite('资料条目', '仅引用当前条目')
  await button('关闭 项目资料 标签页').click()
  await page.reload()
  await button('工作流画布').click()
  assert.equal(await inspector.getByLabel('流程名称').inputValue(), '分组研究')
  await page.setViewportSize({ width: 640, height: 480 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await button('节点属性').click()
  await inspector.waitFor({ state: 'hidden' })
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
