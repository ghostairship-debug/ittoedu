import { expect, type Page } from '@playwright/test'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { isGlxV2Model, readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import type { DocumentModel } from '../../../src/shared/workbench/document'

export const glxEditor = (page: Page) => page.locator('.glx-workspace[data-active="true"]').filter({ visible: true })
export const glxButton = (page: Page, name: string | RegExp) => glxEditor(page).locator('.glx-actions').getByRole('button', { name, exact: true })
const activeSurface = (page: Page) => glxEditor(page).locator('.glx-page-session:not([hidden]) .glx-surface')
export const blockNode = (page: Page, id: string) => activeSurface(page).locator('.glx-surface-block[data-block-id=' + JSON.stringify(id) + ']')

function formal(model: DocumentModel) {
  if (!isGlxV2Model(model)) throw new Error('Expected a GLX v2 author document')
  return { model, project: modelToProjectData(model), resources: model.resources.glx.media }
}

export async function readProject(source: string | Uint8Array) {
  return formal(await readGlxModel(source))
}

export async function readAuthor(page: Page, documentId: string) {
  const { source, files, media, ...head } = await page.evaluate(async id => {
    const state = await window.desktopAPI.documents!.read(id)
    if (state.model.kind !== 'text' || !state.model.resources.glx) throw new Error('Expected GLX v2')
    const { assets, glx } = state.model.resources
    // Playwright does not preserve typed arrays on every supported version.
    return { documentId: id, source: state.model.source, media: glx.media,
      files: Object.entries(assets).map(([name, bytes]) => [name, Array.from(bytes)] as const),
      epoch: state.epoch, revision: state.revision, dirty: state.dirty, saving: state.saving, recovered: state.recovered,
      history: { undoDepth: state.undoDepth, redoDepth: state.redoDepth, undoHead: state.undoHead } }
  }, documentId)
  const assets = Object.fromEntries(files.map(([name, bytes]) => [name, Uint8Array.from(bytes)]))
  return { ...head, ...formal({ kind: 'text', source, resources: { assets, glx: { media }, components: {} } }) }
}

export function pageButton(page: Page, project: ProjectData, id: string) {
  const index = project.deck.pages.findIndex(item => item.id === id)
  if (index < 0) throw new Error('Unknown page: ' + id)
  return glxEditor(page).locator('.glx-rail-page').nth(index)
}

export async function goPage(page: Page, project: ProjectData, id: string) {
  const button = pageButton(page, project, id)
  await button.click()
  await expect(button).toHaveAttribute('aria-current', 'page')
  await expect(glxEditor(page)).toHaveAttribute('data-active-page', id)
  await expect(activeSurface(page).locator('.glx-surface-page > .glx-surface-original iframe.glx-frame')).toBeVisible()
}

function headingRange(html: string, title: string) {
  const matches: { startOffset: number; endOffset: number }[] = []
  function visit(node: DefaultTreeAdapterTypes.Node, inHeading = false) {
    if ('value' in node && inHeading && node.value.trim() === title && node.sourceCodeLocation) matches.push(node.sourceCodeLocation)
    if ('childNodes' in node) for (const child of node.childNodes)
      visit(child, inHeading || 'tagName' in node && /^h[1-6]$/.test(node.tagName))
  }
  visit(parse(html, { sourceCodeLocationInfo: true }))
  return matches.length === 1 ? matches[0] : undefined
}

export function titleBlock(project: ProjectData, title: string) {
  const blocks = project.canvas.blocks.filter(item => {
    const source = project.files[item.path]
    return item.pageId === project.deck.pages[0].id && typeof source === 'string' && headingRange(source, title)
  })
  expect(blocks, 'one independently movable first-page title').toHaveLength(1)
  return blocks[0]
}

export async function editTitle(page: Page, documentId: string, oldTitle: string, newTitle: string, move: boolean) {
  const startedAt = Date.now()
  const read = () => readAuthor(page, documentId)
  const before = await read(), first = before.project.deck.pages[0]
  const title = titleBlock(before.project, oldTitle)
  const source = before.project.files[title.path] as string
  await goPage(page, before.project, first.id)
  const node = blockNode(page, title.id)
  const heading = node.frameLocator('iframe.glx-frame').locator('h1,h2,h3,h4,h5,h6')
  await expect(heading).toHaveText(oldTitle)
  const bounds = await node.boundingBox()
  expect(bounds).toBeTruthy()
  const inputStartedAt = Date.now()
  // The title is a placement. Its inner text now opens the inline editor.
  const selectFrame = async () => {
    const box = (await node.boundingBox())!
    await page.mouse.click(box.x + Math.min(2, box.width / 10), box.y + box.height / 3)
    await expect(node).toHaveAttribute('data-selected', 'true')
  }
  await selectFrame()
  await activeSurface(page).getByRole('button', { name: '编辑原件', exact: true }).click()
  const editor = glxEditor(page).getByRole('region', { name: '原件编辑' })
  const code = editor.getByLabel('原件源码')
  await expect(code).toHaveValue(source)
  // Select the actual heading occurrence, never a matching <title> or script constant.
  const range = headingRange(source, oldTitle)!
  const value = newTitle.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const changed = source.slice(0, range.startOffset) + value + source.slice(range.endOffset)
  await code.fill(changed)
  await editor.getByRole('button', { name: '返回画布' }).click()
  await expect(editor).toHaveCount(0)
  await expect(heading).toHaveText(newTitle)
  const edited = await read()
  expect(edited.project.files[title.path]).toBe(changed)
  await glxEditor(page).getByTitle('撤销', { exact: true }).click()
  await expect(heading).toHaveText(oldTitle)
  const undone = await read()
  expect(undone.project).toEqual(before.project)
  await glxEditor(page).getByTitle('重做', { exact: true }).click()
  await expect(heading).toHaveText(newTitle)
  const redone = await read()
  expect(redone.project).toEqual(edited.project)
  const moveStartedAt = Date.now()
  if (move) {
    await selectFrame()
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(async () => titleBlock((await read()).project, newTitle).frame.x).toBe(title.frame.x + 10)
  }
  const human = await read()
  const moved = titleBlock(human.project, newTitle)
  expect(moved).toEqual({ ...title, frame: { ...title.frame, x: title.frame.x + (move ? 10 : 0) } })
  expect(human.dirty).toBe(true)
  return { startedAt, inputStartedAt, moveStartedAt, finishedAt: Date.now(), title, moved, bounds, before, edited, undone, redone, human }
}
