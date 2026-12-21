import { expect, test, type Locator } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { parseDocumentMarkdown, serializeDocumentMarkdown } from '../../src/shared/document/markdown'
import { filesFixture, openFile, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

// Exercise the real copy and paste handlers without accessing the system clipboard.
async function copyAll(editor: Locator) {
  await editor.focus()
  await editor.press('Control+a')
  const contents = await editor.evaluate(element => {
    const clipboardData = new DataTransfer()
    element.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return Object.fromEntries(clipboardData.types.map(type => [type, clipboardData.getData(type)]))
  })
  expect(contents['application/x-cw-document-slice']).toContain('复制对象标题')
  return contents
}
async function paste(editor: Locator, contents: Record<string, string>) {
  await editor.evaluate((element, data) => {
    const clipboardData = new DataTransfer()
    for (const [type, text] of Object.entries(data)) clipboardData.setData(type, text)
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, contents)
}

function parse(source: string) {
  const value = parseDocumentMarkdown(source, { target: 'file', createId: () => randomUUID() })
  if (value.status !== 'valid') throw new Error('粘贴后无法解析文档')
  return value.document
}

test('copies an image and an editable object across Markdown files, reopens and undoes the return paste once', async ({}, info) => {
  test.setTimeout(100_000)
  const fixture = filesFixture(info)
  const source = join(fixture.workspace, 'source.md'), target = join(fixture.workspace, 'copy.md')
  const image = await sharp({ create: { width: 48, height: 32, channels: 3, background: '#3072ce' } }).png().toBuffer()
  mkdirSync(join(fixture.workspace, 'resources'))
  writeFileSync(join(fixture.workspace, 'resources/picture.png'), image)
  const original = serializeDocumentMarkdown({ content: { blocks: [
    { id: 'start', type: 'paragraph', content: { inlines: [{ type: 'text', text: '跨归属复制起点' }] } },
    { id: 'picture', type: 'media', assetId: 'image', mediaKind: 'image', altText: '蓝底', layout: 'content-width' },
    { id: 'note', type: 'callout', tone: 'example', title: { inlines: [{ type: 'text', text: '复制对象标题' }] },
      body: { inlines: [{ type: 'text', text: '对象正文保持可编辑' }] } },
    { id: 'end', type: 'paragraph', content: { inlines: [{ type: 'text', text: '复制终点' }] } },
  ] }, resources: { assets: [{ assetId: 'image', source: { kind: 'relative', path: 'resources/picture.png' } }], components: [] } }, 'file')
  writeFileSync(source, original)
  writeFileSync(target, '')
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    const body = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    const width = () => body.locator('img').first().evaluate((element: HTMLImageElement) => element.naturalWidth)
    await openFile(desktop, source)
    await expect(body).toContainText('跨归属复制起点')
    await expect.poll(width).toBe(48)
    const data = await copyAll(body)
    await openFile(desktop, target)
    await body.focus()
    await paste(body, data)
    await expect(body).toContainText('对象正文保持可编辑')
    await expect.poll(width).toBe(48)
    await page.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(target, 'utf8')).toContain('对象正文保持可编辑')
    const saved = parse(readFileSync(target, 'utf8'))
    expect(saved.content.blocks.map(block => block.type)).toEqual(['paragraph', 'media', 'callout', 'paragraph'])
    expect(saved.resources.assets).toHaveLength(1)
    const file = saved.resources.assets[0].source
    if (file.kind !== 'relative') throw new Error('未保存独立附件')
    expect(file.path).not.toBe('resources/picture.png')
    expect(readFileSync(join(fixture.workspace, file.path)).equals(image)).toBe(true)
    await page.getByRole('button', { name: '关闭 copy.md', exact: true }).click()
    await expect(tab(page, target)).toHaveCount(0)
    await openFile(desktop, target)
    await expect(body).toContainText('对象正文保持可编辑')
    await expect.poll(width).toBe(48)
    const back = await copyAll(body)
    await tab(page, source).click()
    await body.getByText('复制终点', { exact: true }).click()
    await page.keyboard.press('End')
    await paste(body, back)
    await expect(body.locator('img')).toHaveCount(2)
    const current = async () => (await snapshot(page, source)).model.source
    await expect.poll(async () => parse(await current()).content.blocks.filter(block => block.type === 'callout').length).toBe(2)
    const blocks = parse(await current()).content.blocks
    expect(new Set(blocks.map(block => block.id)).size).toBe(blocks.length)
    await page.keyboard.press('Control+z')
    await expect.poll(current).toBe(original)
    await expect(body.locator('img')).toHaveCount(1)
    expect(readFileSync(source, 'utf8')).toBe(original)
  })
})
