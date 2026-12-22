import { expect, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { chooseM20Workspace } from './g20M20Harness'
import { action, active, bar, openProject, snapshot, type Desktop } from './glxDesktopFiles'

type Canvas = ProjectData['canvas']
export async function writeCanvas(file: string, pages: { id: string; title: string; source: string }[],
  blocks: Canvas['blocks'] = [], extra: Record<string, Uint8Array> = {}) {
  const deck = pages.map(({ id, title }) => ({ id, title, path: id + '.html', width: 1280, height: 720 }))
  const model = createGlxModel({ title: pages[0].title, entry: deck[0].path, files: {
    ...Object.fromEntries(pages.map((page, index) => [deck[index].path, Buffer.from(page.source)])),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages: deck, toc: [{ pageIds: deck.map(p => p.id) }] })),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
    ...extra,
  } })
  writeFileSync(file, await createGlxBytes(model))
}

export async function openLiveCanvas({ app, page }: Desktop, workspace: string, name: string) {
  await chooseM20Workspace(app, page, workspace)
  await openProject(page, name)
  return active(page)
}

export function canvasFrame(page: Page, blockId?: string) {
  const parent = blockId ? '[data-block-id="' + blockId + '"]' : '.glx-surface-page'
  return active(page).locator('.glx-page-session:not([hidden]) ' + parent + ' > .glx-surface-original iframe.glx-frame')
}

// A canvas page or shared original has its own CSS viewport, scaled by the host.
export async function hit(owner: Locator, selector: string, twice = false) {
  const target = owner.contentFrame().locator(selector)
  await expect(target).toBeVisible()
  // Allow the active canvas to measure itself before projecting the pointer.
  await owner.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const local = await target.evaluate(el => {
    const box = el.getBoundingClientRect()
    return { x: (box.x + box.width / 2) / innerWidth, y: (box.y + box.height / 2) / innerHeight }
  })
  const box = (await owner.boundingBox())!
  const x = box.x + local.x * box.width, y = box.y + local.y * box.height
  const mouse = owner.page().mouse
  if (twice) await mouse.dblclick(x, y)
  else {
    expect(await owner.evaluate((frame, at) => document.elementFromPoint(at.x, at.y) === frame, { x, y })).toBe(true)
    await mouse.click(x, y)
  }
}

export async function editText(owner: Locator, selector: string, oldText: string, text: string) {
  await hit(owner, selector, true)
  const workspace = active(owner.page())
  const field = workspace.getByLabel('原位编辑文字', { exact: true })
  await expect(field).toHaveValue(oldText)
  await expect(field).toBeFocused()
  await expect(workspace.getByRole('region', { name: '原件编辑' })).toHaveCount(0)
  await field.fill(text)
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await expect(owner.contentFrame().locator(selector)).toHaveText(text)
}

export async function docState(page: Page, file: string) {
  const current = await snapshot(page, file)
  const { documentId, revision, dirty, saving, undoDepth, redoDepth } = current
  return { documentId, revision, dirty, saving, undoDepth, redoDepth }
}

export async function preview(page: Page, enabled = true) {
  if (!enabled) await action(page, '返回编辑').click()
  else if (await action(page, '从本页试运行').isVisible()) await action(page, '从本页试运行').click()
  else await bar(page).getByRole('button', { name: /^(试运行|继续运行)$/ }).click()
  await expect(active(page)).toHaveAttribute('data-preview', String(enabled))
}
