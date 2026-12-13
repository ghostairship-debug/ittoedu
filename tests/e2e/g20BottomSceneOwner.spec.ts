import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { DOCUMENT_BLOCK_DEFINITION } from '../../src/components/document-block'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { setRootContainers } from '../helpers/glxWorkFixture'
import { launchGlx, readGlx } from './helpers/g20M03Glx'
import { closeM20 } from './helpers/g20M20Harness'

function makeMixedCourse() {
  const project = createBlankCourseProjectV10('底栏混合课件')
  const slides = Array.from({ length: 8 }, (_, i) => ({
    id: 'slide-' + (i + 1), kind: 'slide' as const, title: '场景 ' + (i + 1), childIds: [],
    designSize: { width: 1280, height: 720 },
    presentation: { states: [
      { id: 'reveal-' + (i + 1), title: '揭示 ' + (i + 1), overrides: {} },
      { id: 'explain-' + (i + 1), title: '解释 ' + (i + 1), overrides: {} },
    ] },
  }))
  const definitionId = DOCUMENT_BLOCK_DEFINITION.id
  project.definitions[definitionId] = structuredClone(DOCUMENT_BLOCK_DEFINITION)
  project.instances.heading = { id: 'heading', definitionId,
    data: { type: 'heading', level: 1, content: { inlines: [{ type: 'text', text: '课堂引入' }] } } }
  project.instances.section = { id: 'section', definitionId, childIds: [],
    data: { type: 'section', title: { inlines: [{ type: 'text', text: '观察与解释' }] }, collapsedByDefault: false } }
  setRootContainers(project, [...slides,
    { id: 'flow', kind: 'flow', title: 'Flow 讲义页', childIds: ['heading', 'section'],
      flow: { layout: { readingWidth: 860, wideContentWidth: 1100 } } },
    { id: 'spatial', kind: 'spatial', title: 'Spatial 世界页', childIds: [], designSize: { width: 1280, height: 720 },
      spatial: { home: { x: 0, y: 0, zoom: 1 }, frames: [
        { id: 'close', title: '近景', pose: { x: 320, y: 120, zoom: 1.4 } },
      ] } },
  ])
  return { project, slides }
}

test('M03-T06 bottom navigation retains the selected state on collapse and browses mixed pages without writes', async ({}, info) => {
  test.setTimeout(120_000)
  const { project, slides } = makeMixedCourse()
  const { app, page, directory, frame, tools, pageErrors, open } = await launchGlx(project, 'm03-bottom-scene')
  const screenshot = async (name: string) => {
    const path = join(directory, name)
    await page.screenshot({ path, fullPage: true })
    await info.attach(name, { path, contentType: 'image/png' })
  }
  try {
    const documentId = await open()
    const before = await readGlx(page, documentId)
    const insertBox = await tools.getByRole('button', { name: '插入', exact: true }).boundingBox()
    const pages = tools.getByRole('button', { name: '页面', exact: true })
    const pagesBox = await pages.boundingBox()
    if (!insertBox || !pagesBox) throw new Error('Course toolbar controls unavailable')
    expect(Math.abs(insertBox.y - pagesBox.y)).toBeLessThanOrEqual(2)

    const nav = frame.getByRole('navigation', { name: '场景与页面导航' })
    const track = nav.locator('.bottom-scene-nav__track')
    const canvas = frame.getByTestId('canvas-stage')
    await expect(nav).toBeVisible()
    await expect(nav.locator('.bottom-scene-card')).toHaveCount(10)
    await expect(canvas).toBeVisible()
    // The slide is visible before its first ResizeObserver measurement.
    await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan(400)
    await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThan(250)
    const navBox = await nav.boundingBox()
    if (!navBox) throw new Error('Missing navigation geometry')
    expect(navBox.height).toBeLessThanOrEqual(128)
    expect(await track.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)

    const first = nav.getByTestId('bottom-scene-slide-1')
    const second = nav.getByTestId('bottom-scene-slide-2')
    const last = nav.getByTestId('bottom-scene-slide-8')
    await expect(first.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    for (const slide of slides) {
      const card = nav.getByTestId('bottom-scene-' + slide.id)
      const states = card.getByRole('group', { name: slide.title + '的呈现状态' })
      const state = states.getByRole('button', { name: slide.presentation.states[0]!.title + '，命名状态' })
      await expect(state).toHaveCount(1)
      const buttonBox = await state.boundingBox(), cardBox = await card.boundingBox()
      if (!buttonBox || !cardBox) throw new Error('Bottom state geometry unavailable')
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height)
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(navBox.y + navBox.height)
    }
    await screenshot('01-initial-bottom-rail.png')

    const reveal = second.getByRole('button', { name: /^揭示 2，/ })
    await reveal.click()
    await expect(second.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect(reveal).toHaveAttribute('aria-pressed', 'true')
    await expect(frame.locator('.canvas-viewport')).toHaveAttribute('data-observation-state-id', 'reveal-2')
    await expect(first.locator('.bottom-scene-card__main')).not.toHaveAttribute('aria-current', 'page')
    await expect(first.getByRole('button', { name: /^揭示 1，/ })).toHaveAttribute('aria-pressed', 'false')
    await screenshot('02-cross-scene-owned-state.png')

    await nav.getByRole('button', { name: '收起页面导航' }).click()
    const expand = nav.getByRole('button', { name: '展开页面导航' })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expect(reveal).toBeHidden()
    expect((await nav.boundingBox())?.height).toBeLessThan(navBox.height)
    await pages.click()
    await expect(frame.getByTestId('scene-item-slide-2')).toHaveAttribute('aria-current', 'page')
    await pages.click()
    await expect(second.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect(expand).toBeVisible()
    await expand.click()
    await expect(reveal).toHaveAttribute('aria-pressed', 'true')
    await expect(frame.locator('.canvas-viewport')).toHaveAttribute('data-observation-state-id', 'reveal-2')

    await track.hover()
    await page.mouse.wheel(850, 0)
    await expect.poll(() => track.evaluate(node => node.scrollLeft)).toBeGreaterThan(0)
    await last.locator('.bottom-scene-card__main').click()
    await expect(last.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => last.evaluate(node => {
      const viewport = node.parentElement!.getBoundingClientRect(), card = node.getBoundingClientRect()
      return card.left >= viewport.left - 2 && card.right <= viewport.right + 2
    })).toBe(true)
    await screenshot('03-horizontal-scroll-current-visible.png')

    const flow = nav.getByTestId('bottom-page-flow')
    const spatial = nav.getByTestId('bottom-page-spatial')
    await expect(flow.locator('.bottom-scene-card__states')).toHaveCount(0)
    await expect(spatial.locator('.bottom-scene-card__states')).toHaveCount(0)
    await expect(flow.getByRole('group', { name: 'Flow 讲义页的标题与章节' })).toBeVisible()
    await flow.locator('.bottom-scene-card__main').click()
    await expect(flow.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect(frame.getByTestId('flow-workspace-shell')).toBeVisible()
    const heading = flow.getByRole('button', { name: '标题 · 课堂引入', exact: true })
    await heading.click()
    await expect(heading).toHaveAttribute('aria-current', 'location')
    const section = flow.getByRole('button', { name: '章节 · 观察与解释', exact: true })
    await section.click()
    await expect(section).toHaveAttribute('aria-current', 'location')
    await screenshot('04-flow-outline.png')

    await spatial.locator('.bottom-scene-card__main').click()
    await expect(spatial.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect(frame.getByTestId('spatial-workspace')).toBeVisible()
    const closeCamera = spatial.getByRole('button', { name: '镜头 · 近景', exact: true })
    await closeCamera.click()
    await expect(closeCamera).toHaveAttribute('aria-current', 'location')
    await spatial.locator('.bottom-scene-card__main').click()
    await expect(closeCamera).not.toHaveAttribute('aria-current', 'location')
    await closeCamera.click()
    await expect(closeCamera).toHaveAttribute('aria-current', 'location')
    await screenshot('05-spatial-world-camera.png')

    await first.locator('.bottom-scene-card__main').click()
    await expect(first.locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await expect(canvas).toBeVisible()
    await screenshot('06-return-to-slide.png')
    expect(await readGlx(page, documentId)).toEqual(before)
    expect(pageErrors).toEqual([])
  } catch (error) {
    await page.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined)
    throw error
  } finally { await closeM20(app) }
})
