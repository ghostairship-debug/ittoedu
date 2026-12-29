import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, filesFixture, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, hit, openLiveCanvas, preview, writeCanvas } from './helpers/glxLiveCanvas'

test('只更换港口插图，撤销、重做并保存，冷开后三处实际热区仍可操作', async ({}, info) => {
  const fixture = filesFixture(info), name = '港口.glx', file = join(fixture.workspace, name)
  const replacement = join(fixture.workspace, '傍晚.png')
  const picture = (width: number, background: string) => sharp({ create: {
    width, height: width / 2, channels: 4, background,
  } }).png().toBuffer()
  const morning = await picture(480, '#65c7ea'), evening = await picture(960, '#ee714a')
  writeFileSync(replacement, evening)
  const labels = ['引航灯亮起', '靠岸卸货', '渡轮出发']
  const hotspots = `<!doctype html><meta charset="utf-8"><style>button{display:block;padding:19px;margin:18px;font-size:24px}</style>
    ${labels.map((text, i) => '<button id="spot' + i + '">' + text + '</button>').join('')}<output></output>
    <script>document.querySelectorAll('button').forEach(b=>b.onclick=()=>document.querySelector('output').textContent=b.textContent)</script>`
  const blocks = [
    { id: 'harbor', path: 'morning.png', shared: true, pageId: 'port', frame: { x: 120, y: 100, w: 960, h: 480, z: 1 } },
    { id: 'spots', path: 'spots.html', shared: true, pageId: 'port', frame: { x: 740, y: 120, w: 310, h: 430, z: 2 } },
  ]
  await writeCanvas(file, [{ id: 'port', title: '港口', source: '<!doctype html><h1>Harbor</h1>' }], blocks,
    { 'morning.png': morning, 'spots.html': Buffer.from(hotspots) })
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    const canvas = await openLiveCanvas(desktop, fixture.workspace, name)
    const before = await docState(page, file)
    const image = canvas.locator('[data-block-id="harbor"]')
    const width = () => canvasFrame(page, 'harbor').contentFrame().locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)
    await expect.poll(width).toBe(480)
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, replacement)
    await image.dblclick()
    const panel = page.getByRole('region', { name: '原件编辑' })
    await panel.getByRole('button', { name: '替换图片' }).click()
    await panel.getByRole('button', { name: '选择本地图片' }).click()
    await expect(panel.getByRole('img', { name: '当前图片' })).toHaveJSProperty('naturalWidth', 960)
    await expect(panel.getByTitle('傍晚.png')).toBeVisible()
    await page.screenshot({ path: info.outputPath('replaced-original.png') })
    await panel.getByRole('button', { name: '返回画布' }).click()
    await expect.poll(width).toBe(960)
    expect(await docState(page, file)).toMatchObject({ dirty: true, undoDepth: before.undoDepth + 1 })
    await action(page, '撤销').click()
    await expect.poll(width).toBe(480)
    await action(page, '重做').click()
    await expect.poll(width).toBe(960)
    await save(page)
    const project = modelToProjectData(await readGlxModel(file))
    const [swapped, controls] = project.canvas.blocks
    expect(swapped).toMatchObject({ id: 'harbor', frame: blocks[0].frame })
    expect(controls).toMatchObject(blocks[1])
    expect(Buffer.from(project.files['morning.png'])).toEqual(morning)
    expect(Buffer.from(project.files[swapped.path])).toEqual(evening)
    expect(project.files['spots.html']).toBe(hotspots)
  })
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    const before = await docState(page, file)
    await preview(page)
    await expect(canvasFrame(page, 'harbor').contentFrame().locator('img')).toHaveJSProperty('naturalWidth', 960)
    const layer = canvasFrame(page, 'spots')
    for (const [index, text] of labels.entries()) {
      await hit(layer, '#spot' + index)
      await expect(layer.contentFrame().locator('output')).toHaveText(text)
    }
    expect(await docState(page, file)).toEqual(before)
  })
})
