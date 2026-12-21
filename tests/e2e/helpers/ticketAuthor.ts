import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import type { ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { book, dashboard, doc, ppt, ticketProject, tickets } from '../../helpers/ticketProject'
import { chooseM20Workspace } from './g20M20Harness'
import { active, newTab, save, tab } from './glxDesktopFiles'

export type TicketLayout = {
  book: string; doc: string; ppt: string; dashboard: string; boardId: string; price: number
}

export async function createTicketProject(page: Page, app: ElectronApplication, file: string, fixture: string): Promise<TicketLayout> {
  // The historical fixture supplies four standalone originals, coordinates
  // and field references only. Its GLX never enters the authorized workspace.
  mkdirSync(fixture)
  const sample = await ticketProject(fixture)
  const originals = join(dirname(file), '票房原件')
  mkdirSync(originals)
  const inputs = sample.canvas.blocks.map(({ path, frame }) => {
    const filename = join(originals, basename(path))
    writeFileSync(filename, sample.files[path])
    return { path, filename, frame }
  })
  const price = tickets(sample.files[book] as Uint8Array).C2
  expect(typeof price).toBe('number')
  await chooseM20Workspace(app, page, dirname(file))
  await newTab(page, '新建 果铃工程')
  await expect(active(page)).toBeVisible({ timeout: 20_000 })
  const id = (await active(page).getAttribute('data-document-id'))!
  const { width, height, title } = sample.deck.pages[0]
  const result = await page.evaluate(async ({ id, inputs, layout, bindings }) => {
    const { documents, glx } = window.desktopAPI
    if (!documents || !glx) throw new Error('桌面工程服务不可用')
    let current = await documents.read(id)
    const scope = () => ({ documentId: id, epoch: current.epoch, baseRevision: current.revision })
    const read = (key: 'deck' | 'canvas') =>
      JSON.parse(new TextDecoder().decode(current.model.resources.assets['.guoling/' + key + '.json']))
    const blocks = (): ProjectData['canvas']['blocks'] => read('canvas').blocks
    const pages: ProjectData['deck']['pages'] = read('deck').pages
    if (pages.length !== 1 || blocks().length || current.binding.kind !== 'untitled') throw new Error('请从空白工程开始')
    const pageId = pages[0].id
    const operations: ProjectEditInput['operations'] = [{ op: 'page.update', pageId, patch: layout }]
    const originals: Record<string, { path: string; id: string }> = {}
    for (const item of inputs) {
      const known = new Set(blocks().map(b => b.id))
      const next = await glx({ type: 'insert', ...scope(), pageId, source: { path: item.filename } })
      if (!next) throw new Error('未插入 ' + item.filename)
      current = next
      const inserted = blocks().find(b => !known.has(b.id))
      if (!inserted) throw new Error('未找到新插入的原件 ' + item.path)
      originals[item.path] = { path: inserted.path, id: inserted.id }
      const { x, y, z, w, h } = item.frame
      operations.push({ op: 'block.move', blockId: inserted.id, x, y, z }, { op: 'block.resize', blockId: inserted.id, w, h })
    }
    current = await glx({ type: 'project', ...scope(), operations })
    // Use the host-assigned paths, including the unique HTML source directory.
    const links = bindings.links.map(({ id, from, to }) => ({ id, from: { ...from, path: originals[from.path].path },
      to: { ...to, path: originals[to.path].path } }))
    const publicCells = bindings.publicCells?.map(item => ({ ...item, path: originals[item.path].path }))
    current = await glx({ type: 'bindings', ...scope(), bindings: { links, publicCells } })
    return { originals, revision: current.revision }
  }, { id, inputs, layout: { width, height, title }, bindings: sample.bindings })
  await expect(active(page)).toHaveAttribute('data-revision', String(result.revision), { timeout: 20_000 })
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await save(page)
  await expect(tab(page, file)).toHaveAttribute('aria-selected', 'true')
  await expect(active(page)).toHaveAttribute('data-document-id', id)
  const { originals: placed } = result
  return { book: placed[book].path, doc: placed[doc].path, ppt: placed[ppt].path,
    dashboard: placed[dashboard].path, boardId: placed[dashboard].id, price: Number(price) }
}
