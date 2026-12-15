import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { makeGlb } from '../integration/fixtures/makeGlb'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { m23Editor, m23Preview, openM23Html } from './helpers/g20M23Harness'

type Point = { x: number; y: number }
type Model = { nodes: Array<{ name: string; mesh: number; translation: number[] }> }

function model(file: string): Model {
  const bytes = readFileSync(file)
  return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
}

// Find actual painted triangles, independently of the editor's camera, transforms and hit test.
// The two instances of the same untextured mesh occupy opposite halves of the viewport.
async function painted(canvas: Locator) {
  const { data, info: { width, height } } = await sharp(await canvas.screenshot({ scale: 'css' }))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const regions = [{ x: 0, y: 0, pixels: 0 }, { x: 0, y: 0, pixels: 0 }]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3
    if (data[i + 1] - data[i] < 30 || data[i + 2] - data[i] < 30) continue
    const region = regions[x < width / 2 ? 0 : 1]
    region.x += x; region.y += y; ++region.pixels
  }
  const [left, right] = regions.map(({ x, y, pixels }) => ({ x: x / pixels, y: y / pixels }))
  return { left, right, extent: Math.min(width, height), visible: regions.every(region => region.pixels > 100) }
}

function distance(a: Point, b: Point) { return Math.hypot(a.x - b.x, a.y - b.y) }

test('GLB edits survive undo, redo and a fresh process, including edits opened and refreshed from the referring page', async ({}, info) => {
  test.setTimeout(150_000)
  const name = '双翼.glb', workspace = info.outputPath('workspace'), file = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  writeFileSync(file, makeGlb())
  const entry = 'index.html'
  const source = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:40px;font:22px sans-serif;color:#17433b">
    <h1>双翼位置</h1><p><output>读取中</output></p><button style="font:inherit" disabled>查看左翼</button>
    <script>
      const text = document.querySelector('output'), button = document.querySelector('button')
      fetch('./双翼.glb').then(response => response.arrayBuffer()).then(bytes => {
        const length = new DataView(bytes).getUint32(12, true)
        const data = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)))
        const show = index => {
          const node = data.nodes[index]
          text.textContent = node.name + ' · ' + node.translation.join(', ')
        }
        show(1)
        button.disabled = false
        button.onclick = () => show(0)
      }).catch(error => text.textContent = error.message)
    </script></body></html>`
  writeFileSync(join(workspace, entry), source)
  const formatted = (node: Model['nodes'][number]) => node.name + ' · ' + node.translation.join(', ')
  const before = model(file)
  async function open(profile: 'author' | 'cold') {
    const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) })
    try {
      await chooseM20Workspace(app, page, workspace)
      if (profile === 'author') await m20Row(page, name).dblclick()
      else {
        const html = await openM23Html(page, entry)
        await expect(m23Preview(page).locator('output')).toHaveText(formatted(model(file).nodes[1]))
        await html.getByRole('button', { name: '编辑模型', exact: true }).click()
      }
      const editor = page.locator('.media-file-editor:visible')
      const canvas = editor.locator('canvas[aria-label="三维模型"]')
      const selected = editor.getByLabel('模型节点', { exact: true })
      const button = (label: string) => editor.getByRole('button', { name: label, exact: true })
      const position = () => Promise.all(['X', 'Y', 'Z'].map(async axis =>
        Number(await editor.getByRole('spinbutton', { name: '位置 ' + axis, exact: true }).inputValue())))
      await expect(canvas).toBeVisible()
      await expect.poll(async () => (await painted(canvas)).visible).toBe(true)
      return { app, page, canvas, editor, button, selected, position }
    } catch (error) {
      await page.screenshot({ path: info.outputPath('open-failure.png') })
      await closeM20(app)
      throw error
    }
  }

  const author = await open('author')
  try {
    const { page, canvas, editor, button, selected, position } = author
    const scene = await painted(canvas)
    await editor.screenshot({ path: info.outputPath('glb-before.png') })
    const box = await canvas.boundingBox()
    if (!box) throw new Error('GLB 视口当前不可见')
    const target = { x: scene.right.x - .08 * scene.extent, y: scene.right.y + .21 * scene.extent }
    await page.mouse.move(box.x + scene.right.x, box.y + scene.right.y)
    await page.mouse.down()
    await page.mouse.move(box.x + target.x, box.y + target.y, { steps: 12 })
    await page.mouse.up()
    await expect(selected).toHaveValue('1')
    await expect(button('保存')).toBeEnabled()
    const moved = await position()
    expect(moved[0]).toBeLessThan(before.nodes[1].translation[0])
    expect(moved[1]).toBeLessThan(before.nodes[1].translation[1])
    async function checkLocation(right: Point) {
      await expect.poll(async () => {
        const actual = await painted(canvas)
        return Math.max(distance(scene.left, actual.left), distance(right, actual.right))
      }).toBeLessThan(6)
    }
    await checkLocation(target)
    await button('撤销').click()
    await expect(button('重做')).toBeEnabled()
    await checkLocation(scene.right)
    await button('重做').click()
    await expect(button('保存')).toBeEnabled()
    await checkLocation(target)
    expect(await position()).toEqual(moved)
    expect(model(file)).toEqual(before)
    await editor.screenshot({ path: info.outputPath('glb-moved.png') })
    await button('保存').click()
    await expect(editor.locator('.media-file-editor__status')).toContainText('已保存')
    const written = model(file)
    const translation = written.nodes[1].translation
    translation.forEach((value, i) => expect(value).toBeCloseTo(moved[i], 2))
    expect(written).toEqual({ ...before, nodes: [before.nodes[0], { ...before.nodes[1], translation }] })
  } catch (error) {
    await author.page.screenshot({ path: info.outputPath('drag-failure.png') })
    throw error
  } finally { await closeM20(author.app) }

  const cold = await open('cold')
  try {
    const { canvas, editor, page, selected, position } = cold
    const scene = await painted(canvas)
    const saved = model(file)
    await canvas.click({ position: scene.left })
    await expect(selected).toHaveValue('0')
    expect(await position()).toEqual(before.nodes[0].translation)
    await canvas.click({ position: scene.right })
    await expect(selected).toHaveValue('1')
    const values = await position()
    saved.nodes[1].translation.forEach((value, i) => expect(value).toBeCloseTo(values[i], 2))
    await editor.screenshot({ path: info.outputPath('glb-cold.png') })

    const x = editor.getByRole('spinbutton', { name: '位置 X', exact: true })
    await x.fill('1.875')
    await expect(x).toBeFocused()
    await page.keyboard.press('Control+s')
    await expect(editor.locator('.media-file-editor__status')).toContainText('已保存')
    const updated = model(file)
    const translation = [1.875, ...saved.nodes[1].translation.slice(1)]
    expect(updated).toEqual({ ...saved, nodes: [saved.nodes[0], { ...saved.nodes[1], translation }] })

    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /^index\.html/ }).click()
    const html = m23Editor(page, entry), view = m23Preview(page)
    await html.getByLabel('预览更多操作', { exact: true }).click()
    await html.getByRole('button', { name: '重新加载预览', exact: true }).click()
    await expect(view.locator('output')).toHaveText(formatted(updated.nodes[1]))
    await html.screenshot({ path: info.outputPath('glb-refreshed.png') })
    await view.getByRole('button', { name: '查看左翼', exact: true }).click()
    await expect(view.locator('output')).toHaveText(formatted(before.nodes[0]))
    expect(readFileSync(join(workspace, entry), 'utf8')).toBe(source)
  } catch (error) {
    await cold.page.screenshot({ path: info.outputPath('cold-failure.png') })
    throw error
  } finally { await closeM20(cold.app) }
})
