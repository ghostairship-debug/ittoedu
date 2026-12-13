import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off' })
test('Word picture click and list selection provide image context, explicit references and an unrestricted context card', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const receiptPath = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/evidence.json')
  const receiptBytes = readFileSync(receiptPath), receipt = JSON.parse(receiptBytes.toString('utf8'))
  expect(receipt.status).toBe('passed'); expect(receipt.phase).toBe('complete')
  const source = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/workspace/行内图片拖动与页面缩放.docx')
  expect(receipt.file).toBe(source)
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const sourceBytes = readFileSync(source), sourceSha256 = hash(sourceBytes)
  const root = resolve('output/office-complete-20261104/word-image-context-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '图片引用上下文.docx', file = join(workspace, name)
  copyFileSync(source, file)
  const facts: Record<string, unknown> = { directory, file, source, sourceSha256, sourceReceipt: receiptPath, sourceReceiptSha256: hash(receiptBytes), status: 'running', phase: 'open', modelRequestSent: false }
  const errors: string[] = [], { app, page } = await launchM20(f, { visible: true })
  page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history }
  }, file)
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    const editor = page.locator('.office-word-editor').filter({ visible: true })
    const insertTab = editor.getByRole('tab', { name: '插入', exact: true })
    await insertTab.click({ timeout: 45000 })
    await expect(editor.getByLabel('文档图片', { exact: true })).toBeEnabled({ timeout: 45000 })
    const initial = await current(), imageName = 'word-image-direct-120x60.png'
    const owner = initial.inspection.paragraphs.find(paragraph => paragraph.images?.some(image => image.name === imageName))!
    const image = owner.images!.find(image => image.name === imageName)!
    expect(image.part).toMatch(/^word\/media\//)
    const imageLabel = `图片 ${image.index + 1} · ${image.name}`
    const body = initial.inspection.paragraphs.find(paragraph => paragraph.index !== owner.index && paragraph.text && paragraph.editable !== false)!
    const assistant = page.getByRole('region', { name: '创作助手', exact: true }), refs = assistant.getByLabel('本条消息的文件引用', { exact: true })
    const picture = editor.locator(`[data-word-image-index="${image.index}"] img`)

    facts.phase = 'picture-click-and-card'
    await picture.click()
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue(String(image.index))
    await expect(refs).toContainText(imageLabel)
    const tools = page.getByRole('toolbar', { name: '选中内容快捷工具', exact: true })
    await expect(tools.getByRole('button', { name: '图片尺寸', exact: true })).toBeVisible()
    await expect(tools.getByRole('button', { name: '加粗', exact: true })).toHaveCount(0)
    await expect(tools.getByRole('button', { name: '段落格式与操作', exact: true })).toHaveCount(0)
    await tools.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: `AI 修改：${imageLabel}`, exact: true })
    await expect(card).toBeVisible()
    const restriction = card.getByRole('checkbox', { name: '仅修改此选区', exact: true })
    await expect(restriction).toBeDisabled(); await expect(restriction).not.toBeChecked()
    await expect(card).toContainText('此选区可以作为参考')
    facts.card = { label: await card.getAttribute('aria-label'), strictDisabled: await restriction.isDisabled(), strictChecked: await restriction.isChecked() }
    await page.screenshot({ path: join(directory, 'image-context-card.png'), fullPage: true })
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    await expect(card).toHaveCount(0)

    facts.phase = 'explicit-image-reference'
    await assistant.getByRole('button', { name: '添加', exact: true }).click()
    await assistant.getByRole('menuitem', { name: '引用当前图片', exact: true }).click()
    await expect(refs.getByRole('button', { name: `取消固定 ${name}`, exact: true })).toBeVisible()
    await refs.locator('summary').filter({ hasText: imageLabel }).click()
    const location = refs.getByLabel('引用范围', { exact: true })
    await expect(location).toContainText(`第 ${owner.index + 1} 段`)
    await expect(location).toContainText(image.part!)
    facts.explicitReference = { label: imageLabel, location: await location.innerText(), image: image.index, paragraph: owner.index, part: image.part }
    await page.keyboard.press('Escape')
    await refs.getByRole('button', { name: `取消固定 ${name}`, exact: true }).click()

    facts.phase = 'body-and-image-list'
    await editor.getByRole('textbox', { name: `第 ${body.index + 1} 段`, exact: true }).click()
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue('')
    await expect(refs).toContainText(`第 ${body.index + 1} 段`)
    await expect(refs).not.toContainText(imageLabel)
    await expect(tools.getByRole('button', { name: '加粗', exact: true })).toBeVisible()
    await assistant.getByRole('button', { name: '添加', exact: true }).click()
    await expect(assistant.getByRole('menuitem', { name: '引用当前图片', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await editor.getByLabel('文档图片', { exact: true }).selectOption(String(image.index))
    await expect(refs).toContainText(imageLabel)
    expect((await current()).history).toEqual(initial.history)
    expect(readFileSync(file)).toEqual(sourceBytes)
    facts.referenceActionsCreatedNoEdits = true

    facts.phase = 'resize-inspect-and-save'
    const width = Math.round((image.width + 1) * 100) / 100
    await editor.getByRole('tab', { name: '图片格式', exact: true }).click()
    await editor.getByLabel('图片宽（毫米）', { exact: true }).fill(String(width))
    await editor.getByRole('button', { name: '应用图片尺寸', exact: true }).click()
    await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await current()).inspection.paragraphs.flatMap(paragraph => paragraph.images ?? []).find(value => value.name === imageName)?.width).toBe(width)
    const resized = await current(), resizedOwner = resized.inspection.paragraphs.find(paragraph => paragraph.images?.some(value => value.name === imageName))!
    const resizedImage = resizedOwner.images!.find(value => value.name === imageName)!
    expect(resized.binding.fileVersion).not.toBe(initial.binding.fileVersion)
    expect(resized.binding.bindingVersion).toBeGreaterThan(initial.binding.bindingVersion)
    expect(resizedImage.part).toBe(image.part)
    await insertTab.click()
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue(String(resizedImage.index))
    await expect(refs).toContainText(`图片 ${resizedImage.index + 1} · ${resizedImage.name}`)
    expect(readFileSync(file)).toEqual(sourceBytes)
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const saved = await current(), savedBytes = readFileSync(file)
    // resizeImage deliberately selects again from the acknowledged inspection.
    // Saving that same draft updates its physical base, not its selection identity.
    expect(saved.binding).toEqual(resized.binding)
    expect(saved.inspection).toEqual(resized.inspection)
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue(String(resizedImage.index))
    await expect(refs).toContainText(`图片 ${resizedImage.index + 1} · ${resizedImage.name}`)

    facts.phase = 'history-version-reset-and-reselect'
    // Real History operations advance the binding without explicitly reselecting
    // the image. These are the version changes that must clear an old index.
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeEnabled()
    await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await current()).binding.fileVersion).not.toBe(saved.binding.fileVersion)
    const undone = await current()
    expect(undone.inspection.paragraphs.flatMap(paragraph => paragraph.images ?? []).find(value => value.name === imageName)?.width).toBe(image.width)
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue('')
    await expect(refs).not.toContainText(imageLabel)
    expect(readFileSync(file)).toEqual(savedBytes)
    await editor.getByRole('button', { name: '重做', exact: true }).click()
    await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeDisabled()
    await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await current()).binding.fileVersion).not.toBe(undone.binding.fileVersion)
    const redone = await current(), redoneOwner = redone.inspection.paragraphs.find(paragraph => paragraph.images?.some(value => value.name === imageName))!
    const redoneImage = redoneOwner.images!.find(value => value.name === imageName)!
    expect(redoneImage.width).toBe(width); expect(redoneImage.part).toBe(image.part)
    await expect(editor.getByLabel('文档图片', { exact: true })).toHaveValue('')
    await expect(refs).not.toContainText(imageLabel)
    await editor.getByLabel('文档图片', { exact: true }).selectOption(String(redoneImage.index))
    await expect(refs).toContainText(`图片 ${redoneImage.index + 1} · ${redoneImage.name}`)
    expect(readFileSync(file)).toEqual(savedBytes)
    facts.version = { before: initial.binding, resized: resized.binding, saved: saved.binding, undone: undone.binding, redone: redone.binding,
      saveRetainedCurrentImageContext: true, historyVersionChangesClearedImageContext: true,
      reselected: { image: redoneImage.index, paragraph: redoneOwner.index, part: redoneImage.part, imageName: redoneImage.name } }
    expect(hash(readFileSync(source))).toBe(sourceSha256)
    expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors
    await m20Evidence(info, f, page, facts)
  } catch (error) {
    facts.errors = errors; facts.sourceUnchanged = hash(readFileSync(source)) === sourceSha256
    await m20Evidence(info, f, page, facts, error); throw error
  } finally { await closeM20(app) }
})
