// @vitest-environment node
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { domAuthoringFactorySource } from '../../src/components/web/authoringDom'
import { mountProgramCamera } from '../../src/components/web/programCamera'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { programCameraEdits, programCameraOrder } from '../../src/renderer/course/programCameras'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('stores fixed and tracked stops in GLX and resolves only the moved object during playback', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    await loadBuiltinComponentSource('guoling.html-program')
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    const project = createBlankProgramProject(), id = project.rootIds[0]
    const html = '<!doctype html><style>body{margin:0;height:100vh;overflow:hidden}button{position:absolute;left:20%;top:40%}</style>' +
      '<input id="shared"><button id="target" onclick="this.dataset.count=Number(this.dataset.count||0)+1">Keep</button>'
    project.instances[id].data = { html }
    const host = await createV10StoreHost(project)
    const { bridge, first } = host
    const content = () => host.model().project
    try {
      await page.setContent(html)
      const spot: ComponentAuthorSpot = await page.evaluate(({ source, id }) => {
        const create = (0, eval)(source)
        const dom = create(document.documentElement, { records: () => ({}) })
        const node = document.getElementById('target')!.firstChild!
        const { authorKey, record, bindingStatus } = dom.describe(node)
        const range = document.createRange()
        range.selectNodeContents(node)
        const { x, y, width, height } = range.getBoundingClientRect()
        dom.dispose()
        return { id: 'text', instanceId: id, mountGeneration: 1, authorKey, bindingStatus,
          kind: 'text' as const, binding: record.binding, scope: record.scope, initialValue: node.textContent,
          localBounds: { width, height, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] } }
      }, { source: domAuthoringFactorySource(), id })
      await bridge.edit(programCameraEdits(content(), id, 'overview'))
      await bridge.edit(programCameraEdits(content(), id, 'fixed', spot, { width: 800, height: 600 }))
      await bridge.edit(programCameraEdits(content(), id, 'follow', spot))
      expect(first.read().undoDepth).toBe(3)
      const stops = content().instances[id].authoring!.programCameras!
      await bridge.edit([programCameraOrder(id, [stops[0], stops[2], stops[1]])])
      await bridge.undo(first.documentId)
      expect(content().instances[id].authoring!.programCameras).toEqual(stops)
      await bridge.redo(first.documentId)
      await bridge.edit([{ type: 'authoring.set', instanceId: id, path: ['records', spot.authorKey!, 'overrides', 'geometry'],
        value: { control: true, translateX: 70 } }])
      await bridge.save(false, undefined, first.documentId)
      await bridge.close(first.documentId)
      const { model } = await host.api.open('saved.glx')
      if (model.kind !== 'course-v10') throw Error('Expected saved GLX')
      const instance = model.project.instances[id]
      expect(instance.data).toEqual({ html })
      await page.setContent(html)
      await page.evaluate(({ source, camera, authoring }) => {
        const create = (0, eval)(source), mount = (0, eval)('(' + camera + ')')
        const dom = create(document.documentElement, { records: () => authoring.records })
        mount(document.body, () => authoring.programCameras, dom.boundTarget)
      }, { source: domAuthoringFactorySource(), camera: mountProgramCamera.toString(), authoring: instance.authoring! })
      await page.locator('#shared').fill('retained')
      const button = page.locator('#target')
      const center = () => button.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element.firstChild!)
        const rect = range.getBoundingClientRect()
        return rect.x + rect.width / 2
      })
      const start = await center()
      await page.getByRole('button', { name: '展开或收起镜头' }).click()
      const next = page.getByRole('button', { name: '下一个镜头' })
      await next.click()
      expect(await center()).toBeCloseTo(start, 0)
      await next.click()
      expect(await center()).toBeCloseTo(400, 0)
      expect(await button.getAttribute('data-count')).toBeNull()
      await button.click()
      await next.click()
      expect(await center()).toBeCloseTo(540, 0)
      await page.getByRole('button', { name: '上一个镜头' }).click()
      await page.setViewportSize({ width: 460, height: 600 })
      await expect.poll(center).toBeCloseTo(230, 0)
      expect(await button.getAttribute('data-count')).toBe('1')
      expect(await page.locator('#shared').inputValue()).toBe('retained')
      await button.evaluate(node => node.remove())
      await page.getByText('当前画面找不到唯一的跟随对象', { exact: false }).waitFor({ timeout: 2000 })
      expect(await page.evaluate(() => document.body.getAnimations().length)).toBe(0)
    } finally { bridge.dispose() }
  } finally { await browser.close() }
}, 20000)
