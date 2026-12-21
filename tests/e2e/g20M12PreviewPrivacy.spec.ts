import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { filesFixture, frame, openFile, withFiles } from './helpers/glxDesktopFiles'

test('M12-T03 GLX 交互预览没有桌面设置和 Electron 接口', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, '交互预览.glx')
  const source = `<!doctype html><output></output><script>
    const observed = {
      desktopAPI: typeof window.desktopAPI,
      executionSettings: typeof window.desktopAPI?.executionSettings,
      ipcRenderer: typeof window.ipcRenderer,
      require: typeof window.require,
      process: typeof window.process
    }
    document.querySelector('output').textContent = JSON.stringify(observed)
  </script>`
  writeFileSync(file, await createGlxBytes(createGlxModel({ title: '预览', files: { 'index.html': Buffer.from(source) } })))
  await withFiles(fixture, async desktop => {
    await openFile(desktop, file)
    const output = frame(desktop.page).locator('output')
    await expect(output).toContainText('desktopAPI')
    expect(JSON.parse(await output.innerText())).toEqual({ desktopAPI: 'undefined', executionSettings: 'undefined',
      ipcRenderer: 'undefined', require: 'undefined', process: 'undefined' })
  })
})
