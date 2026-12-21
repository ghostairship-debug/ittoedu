import { expect, test, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGlxBytes, createGlxModel, decodeGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { openGlx } from '../../src/core/glx/container'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeM20, launchM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const entry = 'pages/调查.html'
const notes = '材料/讲解笔记.txt'
const source = (heading: string) => `<!doctype html><meta charset="utf-8"><title>观鸟日</title>
<h1>${heading}</h1><button id="add">记一只</button><output id="total">0</output>
<script>document.querySelector('#add').onclick = () => {
  const total = document.querySelector('#total')
  total.textContent = String(Number(total.textContent) + 1)
}</script>`
const bar = (page: Page) => page.locator('.glx-workspace[data-active="true"] .glx-actions')
const action = (page: Page, name: string) => bar(page).getByRole('button', { name, exact: true })
const heading = (page: Page) => page.frameLocator('.glx-surface-page iframe.glx-frame').locator('h1')

type Desktop = { page: Page; app: ElectronApplication }

async function windowRun(info: TestInfo, name: string, body: (desktop: Desktop) => Promise<void>) {
  const directory = info.outputPath(name)
  await mkdir(directory, { recursive: true })
  const desktop = await launchM20({ directory, profile: join(directory, 'profile'), workspace: info.outputPath('files') },
    { runtimeRoot: process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = []
  desktop.page.on('pageerror', e => errors.push(e.message))
  try {
    await body(desktop)
    expect(errors).toEqual([])
  } finally {
    // Stop the private process without a save prompt so a later launch has
    // to recover any pending project edits from its own journal.
    await closeM20(desktop.app)
  }
}

async function open({ app, page }: Desktop, filename: string) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, filename)
  await page.getByRole('button', { name: '打开作品', exact: true }).click()
  await page.getByRole('button', { name: '选择本地文件', exact: true }).click()
}

async function unlock(page: Page, passphrase: string, wrong = false) {
  const prompt = page.getByRole('dialog').filter({ has: page.getByPlaceholder('输入工程口令') })
  const input = prompt.getByPlaceholder('输入工程口令')
  await expect(input).toHaveAttribute('type', 'password')
  await input.fill(passphrase)
  await prompt.getByRole('button', { name: '打开', exact: true }).click()
  if (wrong) {
    const alert = prompt.getByRole('alert')
    await expect(alert).toContainText('口令')
    await expect(alert).not.toContainText(passphrase)
    await expect(bar(page)).toHaveCount(0)
    await expect(prompt.getByRole('button', { name: '打开', exact: true })).toBeEnabled()
  } else await expect(prompt).toHaveCount(0)
}

async function edit(page: Page, before: string, after: string) {
  await expect(heading(page)).toHaveText(before)
  await action(page, '编辑本页').click()
  const editor = page.getByRole('region', { name: '原件编辑' })
  const code = editor.getByLabel('原件源码')
  await expect(code).toHaveValue(source(before))
  await code.fill(source(after))
  // Return directly without applying or saving the source in a separate step.
  await editor.getByRole('button', { name: '返回画布' }).click()
  await expect(editor).toHaveCount(0)
  await expect(heading(page)).toHaveText(after)
  await expect(action(page, '保存')).toBeVisible()
}

async function delivery({ app, page }: Desktop, output: string, mode: string) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, output)
  await action(page, '交付').click()
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  await dialog.getByRole('radio', { name: mode, exact: true }).check()
  return {
    dialog,
    async finish(button: string) {
      await dialog.getByRole('button', { name: button, exact: true }).click()
      await expect(dialog.getByRole('status')).toContainText(output, { timeout: 30_000 })
      await dialog.getByRole('button', { name: '完成', exact: true }).click()
      await expect(dialog).toHaveCount(0)
    },
  }
}

async function assertSaved(filename: string, title: string, note: string, passphrase?: string) {
  const container = await openGlx(filename, passphrase)
  try {
    const model = await decodeGlxModel(container)
    expect(container.key.header.keySlots[0].type).toBe(passphrase ? 'passphrase' : 'app-wrap')
    expect(Buffer.from(model.resources.assets[entry]).toString()).toBe(source(title))
    expect(Buffer.from(model.resources.assets[notes]).toString()).toBe(note)
  } finally { await container.close() }
}

async function checkPrivateDraftStorage(info: TestInfo, markers: string[]) {
  const directory = info.outputPath('protected', 'profile', 'workbench-v2', 'documents')
  const paths = await readdir(directory, { recursive: true, withFileTypes: true })
  const files = paths.filter(item => item.isFile())
  expect(files.some(item => item.name.endsWith('.journal'))).toBe(true)
  for (const file of files) {
    const bytes = await readFile(join(file.parentPath, file.name))
    for (const marker of markers) {
      for (const encoding of ['utf8', 'utf16le'] as const)
        expect(bytes.includes(Buffer.from(marker, encoding)), '恢复目录应保护草稿与口令：' + file.name).toBe(false)
    }
  }
}

test('GLX 三类交付、口令重试与跨进程恢复再编', async ({}, info) => {
  test.setTimeout(240_000)
  const folder = info.outputPath('files')
  await mkdir(folder)
  const input = join(folder, '原稿.glx'), ordinary = join(folder, '编辑稿.glx'), locked = join(folder, '保护稿.glx')
  const html = join(folder, '读者.html'), original = join(folder, '调查原件.html')
  const password = randomUUID(), note = 'AUTHOR-NOTE-' + randomUUID(), pending = 'DRAFT-' + randomUUID()
  const start = '记录林鸟', published = '记录溪边的水鸟', final = '记录溪边的水鸟与飞行方向'
  await writeFile(input, await createGlxBytes(createGlxModel({ title: '观鸟日', entry, files: {
    [notes]: Buffer.from(note), [entry]: Buffer.from(source(start)),
  } })))

  await windowRun(info, 'author', async desktop => {
    const { page } = desktop
    await open(desktop, input)
    await edit(page, start, published)
    await test.step('取出当前原件，读者版不携带未引用的作者笔记，原稿仍未保存', async () => {
      for (const [selected, destination, expected] of [
        [entry, original, source(published)], [notes, join(folder, '取出的笔记.txt'), note],
      ]) {
        const raw = await delivery(desktop, destination, '单个原件')
        await raw.dialog.getByLabel('选择原件').selectOption(selected)
        await raw.finish('导出原件')
        expect(await readFile(destination, 'utf8')).toBe(expected)
      }
      const reader = await delivery(desktop, html, '读者网页')
      await expect(reader.dialog.getByLabel('安全档')).toBeChecked()
      await reader.finish('导出网页')
      await expect(action(page, '保存')).toBeVisible()
      await assertSaved(input, start, note)
      const output = await readFile(html, 'utf8')
      expect(output).not.toContain(note)
      expect(output).not.toMatch(/\.guoling\/|domTextOverrides|source-guoling\./)
    })
    await test.step('普通工程与口令工程均保留完整原件，口令不一致时禁止保存', async () => {
      const editable = await delivery(desktop, ordinary, '可编辑工程')
      await expect(editable.dialog.getByLabel('普通工程')).toBeChecked()
      await editable.finish('另存工程')
      await assertSaved(ordinary, published, note)
      const protectedCopy = await delivery(desktop, locked, '可编辑工程')
      await protectedCopy.dialog.getByLabel('口令保护').check()
      await protectedCopy.dialog.getByLabel('设置口令').fill(password)
      const confirm = protectedCopy.dialog.getByLabel('确认口令')
      await confirm.fill('mismatch')
      await expect(protectedCopy.dialog.getByRole('alert')).toContainText('两次输入的口令不一致')
      await expect(protectedCopy.dialog.getByRole('button', { name: '另存工程' })).toBeDisabled()
      await confirm.fill(password)
      await protectedCopy.finish('另存工程')
      await assertSaved(locked, published, note, password)
    })
  })

  await test.step('断网打开网页，实际操作计数器', async () => {
    const browser = await launchTestChromium()
    try {
      const reader = await browser.newPage({ offline: true })
      await reader.goto(pathToFileURL(html).href)
      await expect(reader.locator('h1')).toHaveText(published)
      await reader.getByRole('button', { name: '记一只' }).click()
      await expect(reader.locator('#total')).toHaveText('1')
    } finally { await browser.close() }
  })

  await test.step('全新配置输错口令后重试，编辑受保护工程并中断进程', async () => {
    await windowRun(info, 'protected', async desktop => {
      await open(desktop, locked)
      await unlock(desktop.page, 'wrong', true)
      await unlock(desktop.page, password)
      await edit(desktop.page, published, pending)
    })
    await checkPrivateDraftStorage(info, [pending, note, password])
    await assertSaved(locked, published, note, password)
  })

  await test.step('恢复稿输错口令后取消，回到同一条记录再解锁，保留撤销与重做', async () => {
    await windowRun(info, 'protected', async ({ page }) => {
      await page.getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
      const panel = page.getByRole('complementary', { name: '未保存文档的恢复稿' })
      await expect(panel).toContainText('口令保护的工程')
      await expect(panel).not.toContainText(pending)
      const restore = panel.getByRole('button', { name: '恢复并打开', exact: true })
      await restore.click()
      await unlock(page, 'wrong', true)
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
      await expect(restore).toBeEnabled()
      await restore.click()
      await unlock(page, password)
      await expect(heading(page)).toHaveText(pending)
      await bar(page).getByTitle('撤销', { exact: true }).click()
      await expect(heading(page)).toHaveText(published)
      await bar(page).getByTitle('重做', { exact: true }).click()
      await edit(page, pending, final)
      await action(page, '保存').click()
      await expect(action(page, '已保存')).toBeVisible()
    })
    await assertSaved(locked, final, note, password)
    await assertSaved(ordinary, published, note)
    await assertSaved(input, start, note)
  })

  await windowRun(info, 'cold', async desktop => {
    await open(desktop, locked)
    await unlock(desktop.page, password)
    await expect(heading(desktop.page)).toHaveText(final)
  })
})
