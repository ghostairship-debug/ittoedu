import { expect, test } from '@playwright/test'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { m23Snapshot, openM23Html } from './helpers/g20M23Harness'
import { filesFixture, openProject, withFiles, type Desktop } from './helpers/glxDesktopFiles'
import { writeCanvas } from './helpers/glxLiveCanvas'
import { escapeHtmlAttribute } from '../../src/shared/html/htmlSourceEscaping'

const sunrise = readFileSync(join(__dirname, '../fixtures/video-export/sunrise.html'), 'utf8')
const pixelsPerFrame = 160 * 90
test.setTimeout(180_000)

function decode(path: string, ...options: string[]) {
  if (!ffmpeg) throw new Error('没有可用的 FFmpeg')
  const result = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', path, ...options, 'pipe:1'],
    { windowsHide: true, maxBuffer: 4_000_000 })
  if (result.error) throw result.error
  expect(result.status, result.stderr.toString()).toBe(0)
  return { data: result.stdout, info: result.stderr.toString().split('Output #')[0] }
}

function frames(path: string, audio: boolean) {
  const { data, info } = decode(path, '-an', '-vf', 'scale=160:90', '-pix_fmt', 'rgb24', '-f', 'rawvideo')
  expect(info).toMatch(/Video: .*1280x720.*24 fps/)
  expect(info).toMatch(/Duration: 00:00:02\.0/)
  expect(info.includes('Audio:')).toBe(audio)
  expect(data.length / (3 * pixelsPerFrame)).toBe(48)
  return (frame: number, x: number, y: number) => {
    const i = (frame * pixelsPerFrame + y * 160 + x) * 3
    return [data[i], data[i + 1], data[i + 2]]
  }
}

function checkSunrise(path: string) {
  const pixel = frames(path, true)
  // The third and fourth characters only exist in the edited HTML, not the file on disk.
  const bright = (frame: number, x: number, y: number) => pixel(frame, x, y).every(channel => channel > 195)
  const axis = Array.from({ length: 160 }, (_, i) => i)
  expect(axis.slice(39, 60).some(x => axis.slice(17, 32).some(y => bright(0, x, y)))).toBe(true)
  // CSS drives the sun. Canvas draws the sail in a requestAnimationFrame loop.
  for (const frame of [12, 24, 36]) {
    const sun = axis.slice(0, 49).filter(y => {
      const [r, g, b] = pixel(frame, 120, y)
      return r > 238 && g > 176 && b < 148
    })
    expect(Math.abs((sun[0] + sun.at(-1)!) / 2 - (45 - 25.2 * frame / 48)), '太阳纵坐标 @' + frame).toBeLessThan(2)
  }
  // At this scale the white sail travels >1 pixel per frame. A missing first
  // paint or a previous compositor frame must not silently pass as animation.
  let previous = -1
  for (let frame = 0; frame < 48; frame++) {
    const sail = axis.slice(0, 108).filter(x => pixel(frame, x, 70).every(channel => channel > 220))
    const x = sail.at(-1)!
    expect(x, '白帆应逐帧移动 @' + frame).toBeGreaterThan(previous)
    expect(Math.abs(x - (30 + 68 * frame / 48)), '白帆横坐标 @' + frame).toBeLessThan(1.5)
    previous = x
  }
  // The source has a short test tone from 0.45 to 0.65 seconds.
  const { data } = decode(path, '-vn', '-ar', '8000', '-ac', '1', '-f', 's16le')
  const samples = new Int16Array(data.buffer, data.byteOffset, data.length / 2)
  expect(Math.max(...samples.slice(0, 3200))).toBeLessThan(100)
  expect(Math.max(...samples.slice(3600, 5200))).toBeGreaterThan(500)
  expect(Math.max(...samples.slice(5600, 8000))).toBeLessThan(100)
}

async function exportMovie({ app, page }: Desktop, file: string, realtime = false) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await page.getByRole('button', { name: '导出视频', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出视频' })
  const webm = file.endsWith('.webm')
  if (webm) await dialog.getByLabel('格式', { exact: true }).selectOption('webm')
  await dialog.getByLabel('分辨率').selectOption('720')
  await dialog.getByLabel('帧率').selectOption('24')
  await dialog.getByLabel('时长（秒）').fill('2')
  if (realtime) {
    await dialog.getByRole('radio', { name: '实时录制' }).check()
    await dialog.getByLabel('录制作品声音').uncheck()
  }
  const windowOpened = realtime && app.waitForEvent('window')
  const start = Date.now()
  await dialog.getByRole('button', { name: webm ? '导出 WebM' : '导出 MP4' }).click()
  if (windowOpened) {
    const recording = await windowOpened
    await page.waitForFunction(() => (document.querySelector('dialog progress') as HTMLProgressElement)?.value > 0.2,
      undefined, { timeout: 60_000 })
    await recording.mouse.click(100, 100)
  }
  const path = dialog.getByLabel('保存路径')
  await expect(path.or(dialog.getByRole('alert'))).toBeVisible({ timeout: 130_000 })
  expect(await dialog.getByRole('alert').allTextContents()).toEqual([])
  await expect(path).toHaveValue(file)
  writeFileSync(test.info().outputPath('receipt.txt'), (Date.now() - start) + ' ms\n' + await dialog.getByRole('status').innerText())
  await dialog.getByRole('button', { name: '完成' }).click()
}

test('HTML 逐帧 MP4 包含未保存标题和定时声音，导出后仍可撤销', async ({}, info) => {
  const fixture = filesFixture(info), name = '海上初晴.html', source = join(fixture.workspace, name)
  const file = info.outputPath('海上初晴.mp4')
  writeFileSync(source, sunrise.replace('<h1>海上初晴', '<h1>初稿'))
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await chooseM20Workspace(app, page, fixture.workspace)
    const editor = await openM23Html(page, name)
    const heading = editor.frameLocator('iframe[title="HTML 预览"]').locator('h1')
    await editor.getByRole('button', { name: '编辑', exact: true }).click()
    // Submit the hidden Windows preview's hit-test surface before mouse input.
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    await heading.dblclick()
    const field = page.getByRole('textbox', { name: '编辑此处文字' })
    await field.fill('海上初晴')
    await field.press('Escape')
    await expect(heading).toHaveText('海上初晴')
    await editor.getByRole('button', { name: '完成编辑', exact: true }).click()
    await exportMovie(desktop, file)
    expect(readFileSync(source, 'utf8')).toContain('<h1>初稿</h1>')
    expect((await m23Snapshot(page, source))?.dirty).toBe(true)
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(heading).toHaveText('初稿')
  })
  checkSunrise(file)
})

test('子页在逐帧回调中挂载的孙页也从当前帧开始计时', async ({}, info) => {
  const fixture = filesFixture(info), name = '嵌套动画.html', file = info.outputPath('nested.mp4')
  const scene = (body: string) => '<template><iframe style="width:100vw;height:100vh;border:0" srcdoc="' +
    escapeHtmlAttribute(body, '"') + '"></iframe></template>' +
    '<script>setTimeout(() => document.body.append(document.querySelector("template").content.cloneNode(true)), 250)</script>'
  const leaf = '<body style="background:blue"><script>requestAnimationFrame(function draw(t) {' +
    'if (t >= 250) document.body.style.background = "gold"; else requestAnimationFrame(draw)})</script>'
  writeFileSync(join(fixture.workspace, name), '<body data-video-stage style="margin:0">' +
    scene('<body style="margin:0">' + scene(leaf)))
  await withFiles(fixture, async desktop => {
    await chooseM20Workspace(desktop.app, desktop.page, fixture.workspace)
    await openM23Html(desktop.page, name)
    await exportMovie(desktop, file)
    expect(readFileSync(info.outputPath('receipt.txt'), 'utf8')).toContain('已导出无声版本')
  })
  // At 24 fps the two insertions land on frames 6 and 12, then gold on 18.
  const pixel = frames(file, false)
  expect(pixel(17, 80, 45)[2]).toBeGreaterThan(230)
  expect(pixel(18, 80, 45)[0]).toBeGreaterThan(230)
  expect(pixel(18, 80, 45)[2]).toBeLessThan(20)
})

test('GLX 逐帧 WebM 保留页面脚本、CSS 和声音', async ({}, info) => {
  const fixture = filesFixture(info), name = '海上初晴.glx', file = info.outputPath('海上初晴.webm')
  await writeCanvas(join(fixture.workspace, name), [{ id: 'sunrise', title: '海上初晴', source: sunrise }])
  await withFiles(fixture, async desktop => {
    await chooseM20Workspace(desktop.app, desktop.page, fixture.workspace)
    await openProject(desktop.page, name)
    await exportMovie(desktop, file)
  })
  checkSunrise(file)
})

test('实时录制保留窗口中的点击结果，可关闭声音', async ({}, info) => {
  const fixture = filesFixture(info), name = '切换颜色.html', file = info.outputPath('点击变色.webm')
  writeFileSync(join(fixture.workspace, name), `<!doctype html><style>body{background:blue;height:100vh;margin:0}</style>
    <body onclick="this.style.background='red'">点击变色</body>`)
  await withFiles(fixture, async desktop => {
    await chooseM20Workspace(desktop.app, desktop.page, fixture.workspace)
    await openM23Html(desktop.page, name)
    await exportMovie(desktop, file, true)
  })
  const pixel = frames(file, false)
  expect(pixel(0, 80, 45)[2]).toBeGreaterThan(220)
  expect(pixel(47, 80, 45)[0]).toBeGreaterThan(220)
})
