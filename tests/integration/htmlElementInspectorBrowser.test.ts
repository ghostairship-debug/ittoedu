// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

it('applies inspected links, hands the updated element to a visible AI card and preserves a runnable program across history and cold open', async () => {
  const [bundle, agent] = await Promise.all(['tests/helpers/htmlShortcutBrowserHarness.tsx', 'src/player/htmlPreview/htmlPreviewAgent.ts']
    .map((file, i) => build({ entryPoints: [path.resolve(file)], bundle: true, format: 'iife', platform: 'browser',
      globalName: i ? undefined : 'HtmlShortcutFixture', target: 'es2022', write: false, outfile: 'fixture.js',
      loader: { '.css': 'css' }, logLevel: 'silent' })))
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-inspect-'))
  try {
    const page = await browser.newPage({ viewport: { width: 1050, height: 720 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(6000)
    const filename = path.join(root, 'inspect.html')
    const script = '<script>const tip = document.createElement("p");tip.id="daily";tip.textContent="Live";document.body.append(tip)</script>'
    const source = '<html><head><style>.action{display:block;width:180px;padding:18px;background:#eef}</style></head><body>' +
      '<main><a class="action" href="#start">Go</a><a class="action" href="#keep">Go</a></main>' + script + '</body></html>'
    await fs.writeFile(filename, source)
    const host = new DocumentHostService(path.join(root, 'journal')), initial = await host.open(filename)
    if (initial.binding.kind !== 'file') throw new Error('Expected HTML file')
    const lease = { leaseId: 'inspector', loadId: 'test', documentId: initial.documentId, epoch: initial.epoch,
      revision: initial.revision, bindingVersion: initial.binding.bindingVersion, url: 'http://preview.test/frame' }
    const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
      execute: op => host.internalAPI.dispatch(op), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
    const read = () => host.internalAPI.read(initial.documentId)
    await page.route('http://localhost/workbench', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>html,body,#editor,.html-preview-pane{margin:0;width:100%;height:100%}</style><div id="editor"></div>' }))
    await page.route(lease.url + '**', async route => {
      const { model } = await read()
      if (model.kind !== 'text') throw new Error('Expected text source')
      await route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><script>' + agent.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>' + model.source })
    })
    await page.exposeFunction('htmlShortcutCall', async (request: HtmlPreviewRequest) => {
      if (request.type !== 'html-preview.edit-source') throw new Error('Unexpected request ' + request.type)
      const response = await service.editSource(request, { lease, tabId: 'shortcut-tab', snapshot: await read(),
        bindingPath: filename, rootRealPath: root, entryRealPath: filename })
      return { response, snapshot: await read() }
    })
    await page.goto('http://localhost/workbench')
    await page.addStyleTag({ content: await fs.readFile('src/renderer/styles/variables.css', 'utf8') })
    for (const item of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: item.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const mountInput: { initial: unknown; lease: unknown } = { initial, lease }
    await page.evaluate(({ initial, lease }) => {
      ;(window as any).htmlInspector = (window as any).HtmlShortcutFixture.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease, true)
    }, mountInput)
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    const pick = async (selector: string) => {
      const box = await frame.locator(selector).boundingBox()
      if (!box) throw new Error('No hit area')
      await page.mouse.click(box.x + 12, box.y + 10)
    }
    await page.getByRole('button', { name: '拾取元素' }).click()
    await pick('#daily')
    await page.getByText(/运行时元素或结构已变化/).waitFor()
    expect(await page.getByRole('button', { name: '应用到元素' }).count()).toBe(0)
    await page.getByLabel('修改范围').selectOption('0')
    expect(await page.getByRole('button', { name: 'AI 修改' }).isEnabled()).toBe(true)
    await pick('a:first-child')
    await page.getByLabel('链接地址').fill('#next')
    await page.getByLabel('文字', { exact: true }).fill('Go & Read')
    await page.getByLabel('圆角').fill('14px')
    await page.getByRole('button', { name: '应用到元素' }).click()
    await expect.poll(async () => (await read()).undoDepth).toBe(1)
    await frame.getByText('Go & Read').waitFor()
    expect(await frame.locator('a:first-child').evaluate(el => getComputedStyle(el).borderRadius)).toBe('14px')
    expect(await frame.locator('a:nth-child(2)').getAttribute('href')).toBe('#keep')
    expect(await fs.readFile(filename, 'utf8')).toBe(source)
    await page.getByRole('button', { name: '拾取元素' }).click()
    await pick('a:nth-child(2)')
    await page.getByLabel('链接地址').fill('javascript:void(0)')
    const applyAndOpen = page.getByRole('button', { name: '应用并交给 AI' })
    await applyAndOpen.click()
    await page.getByRole('alert').filter({ hasText: '请填写网页链接' }).waitFor()
    expect(await page.getByRole('dialog').count()).toBe(0)
    await page.getByLabel('链接地址').fill('#second-longer')
    await page.getByLabel('文字', { exact: true }).fill('New & Longer')
    await applyAndOpen.click()
    await frame.getByText('New & Longer').waitFor()
    await page.getByRole('dialog', { name: /AI 修改/ }).waitFor()
    expect(await page.getByLabel('元素属性与定位').count()).toBe(0)
    await page.getByLabel('AI 修改要求').fill('继续调整这一项')
    const applied = await read()
    if (applied.model.kind !== 'text') throw new Error('Expected HTML')
    const changed = '<a class="action" href="#second-longer">New &amp; Longer</a>'
    const from = applied.model.source.indexOf(changed)
    expect(from).toBeGreaterThan(0)
    expect(applied.undoDepth).toBe(2)
    expect(await page.evaluate(() => (window as any).htmlInspector.cards())).toMatchObject([{
      documentId: initial.documentId, epoch: initial.epoch, draft: '继续调整这一项', entries: [],
      pickedElement: true, target: { kind: 'markdown-range', from, to: from + changed.length },
    }])
    await host.internalAPI.dispatch({ documentId: applied.documentId, epoch: applied.epoch, baseRevision: applied.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
    for (const type of ['undo', 'redo'] as const) {
      const current = await read()
      await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type } })
      if (type === 'undo') expect((await read()).model).toMatchObject({ source })
    }
    await host.internalAPI.save(initial.documentId)
    const cold = await new DocumentHostService(path.join(root, 'restart')).open(filename)
    if (cold.model.kind !== 'text') throw new Error('Not HTML')
    expect(cold.model.source).toContain('href="#next"')
    expect(cold.model.source).toContain('border-radius: 14px;')
    expect(cold.model.source).toContain('Go &amp; Read')
    expect(cold.model.source).toContain(script)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60000)
