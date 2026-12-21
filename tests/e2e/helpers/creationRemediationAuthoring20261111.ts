import { expect, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { fieldAt, formulaFields, type EditorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { inspectHtmlSource } from '../../../src/shared/html/htmlSourceStructure'
import type { DocumentModel } from '../../../src/shared/workbench/document'
import type { CreationRemediationExpectations } from './creationRemediationPolicy20261111'

export function projectIdentity(model: DocumentModel) {
  if (model.kind !== 'text' || !model.resources.glx) throw new Error('Expected an editable GLX v2 document')
  const assets = { ...model.resources.assets, '.guoling/manifest.json': Buffer.from(model.source) }
  const members = Object.entries(assets).map(([path, bytes]) => ({
    path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
  }))
  for (const [path, ref] of Object.entries(model.resources.glx.media))
    members.push({ path, bytes: ref.size, sha256: ref.digest })
  return { project: modelToProjectData(model), members: members.sort((a, b) => a.path.localeCompare(b.path)) }
}

export async function diskProject(source: string | Uint8Array) {
  return projectIdentity(await readGlxModel(source))
}

export async function author(page: Page, documentId: string) {
  const state = await page.evaluate(id => window.desktopAPI.documents!.read(id), documentId)
  return { documentId: state.documentId, epoch: state.epoch, revision: state.revision, dirty: state.dirty,
    saving: state.saving, saveError: state.saveError ?? null, locked: state.humanEditingBlocked === true,
    binding: state.binding, ...projectIdentity(state.model) }
}

export async function activateObservedPage(editor: Locator, project: ProjectData, rootId: string) {
  const index = project.deck.pages.findIndex(page => page.id === rootId)
  if (index === -1) throw new Error('Missing GLX page ' + rootId)
  if (!await editor.locator('.glx-page-rail').isVisible()) await editor.getByTitle('页面与章节', { exact: true }).click()
  const button = editor.locator('.glx-rail-page').filter({ has: editor.page().locator('.glx-rail-number', { hasText: new RegExp('^' + (index + 1) + '$') }) })
  await expect(button).toHaveCount(1)
  await button.scrollIntoViewIfNeeded()
  await button.click()
  await expect(button).toHaveAttribute('aria-current', 'page')
  await expect(editor).toHaveAttribute('data-active-page', rootId)
  const stage = editor.locator('.glx-surface-page')
  await expect(stage).toHaveAttribute('data-page-id', rootId)
  await expect(stage.locator(':scope > .glx-surface-original > iframe.glx-frame')).toHaveAttribute('title', project.deck.pages[index].path)
  await expect(stage.locator('.glx-preparing,.glx-preview-error')).toHaveCount(0)
  return { source: 'glx-page-rail', rootId, index, label: await button.innerText(), bounds: await button.boundingBox() }
}

/** Measure rendered text in each actual source frame, then use the editor's
 * own resolver to distinguish writable source ranges from runtime-only text. */
export async function observePageOriginals(stage: Locator, project: ProjectData) {
  const originals = []
  for (const frame of await stage.locator('iframe.glx-frame').filter({ visible: true }).all()) {
    const path = await frame.getAttribute('title')
    if (!path) throw new Error('Missing original path')
    const blockId = await frame.evaluate(node => node.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null)
    const body = frame.contentFrame().locator('body')
    await expect(body).toBeAttached()
    const rendered = await body.evaluate(async body => {
      await document.fonts.ready
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      const texts = []
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const el = node.parentElement, value = node.textContent
        if (!el || !value?.trim() || el.closest('script,template,style,noscript,[hidden]')) continue
        const style = getComputedStyle(el)
        if (style.visibility !== 'visible' || !el.checkVisibility({ opacityProperty: true })) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const glyphs = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
        if (!glyphs.length) continue
        const bounds = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height })
        const path = [], clipped = []
        for (let current: Element | null = el; current; current = current.parentElement) {
          path.unshift({ name: current.localName, id: current.id, className: current.getAttribute('class') ?? '',
            index: current.parentElement ? Array.prototype.indexOf.call(current.parentElement.children, current) : 0 })
          const parent = getComputedStyle(current), rect = current.getBoundingClientRect()
          if (glyphs.some(r => ['hidden', 'clip'].includes(parent.overflowX) && (r.left < rect.left - 2 || r.right > rect.right + 2)
            || ['hidden', 'clip'].includes(parent.overflowY) && (r.top < rect.top - 2 || r.bottom > rect.bottom + 2)))
            clipped.push('clipped by ' + current.localName)
        }
        if (glyphs.some(r => r.left < -2 || r.top < -2 || r.right > innerWidth + 2 || r.bottom > innerHeight + 2))
          clipped.push('outside original viewport')
        const marker = node.nextSibling
        const origin = marker?.nodeType === 8 && marker.textContent?.startsWith('cw-text:') ? marker.textContent.slice(8) : undefined
        texts.push({ path, text: value, origin, glyphs: glyphs.map(bounds), frame: bounds(range.getBoundingClientRect()), clipped,
          fontSize: parseFloat(style.fontSize), fontFamily: style.fontFamily, lineHeight: style.lineHeight, color: style.color })
      }
      return { width: innerWidth, height: innerHeight, texts, visibleText: document.body.innerText }
    })
    const html = project.files[path]
    const tree = typeof html === 'string' && /\.html?$/i.test(path) ? inspectHtmlSource(html) : undefined
    const formulas = tree ? formulaFields(String(html)) : []
    const paint = rendered.texts.map(item => {
      const hit: EditorHit = { ...item, type: 'glx.edit.hit', request: 1, rect: item.frame, box: item.path,
        display: '', translate: '', inverse: [1, 0, 0, 1] }
      const field = tree && fieldAt(String(html), tree, hit, formulas)
      return { ...item, ...(field && { range: { from: field.from, to: field.to }, id: path + ':' + field.from + '-' + field.to }) }
    })
    originals.push({ path, blockId, paint, width: rendered.width, height: rendered.height, visibleText: rendered.visibleText })
  }
  return originals
}

export async function observeRemediationAuthoring(page: Page, editor: Locator, project: ProjectData,
  expected: CreationRemediationExpectations, facts: any, persist: () => void,
  shot: (target: Page | Locator, label: string) => Promise<void>) {
  const observation = facts.remediationAuthoring = { pages: [] as any[], violations: [] as string[],
    boundary: 'Visible text mapped to distinct editor source ranges on every GLX page. Human review assesses meaning and design. Interaction evidence comes from the separate playback path.' }
  const check = (condition: unknown, message: string) => { if (!condition) observation.violations.push(message) }
  for (const [index, current] of project.deck.pages.entries()) {
    const rootId = current.id
    const navigation = await activateObservedPage(editor, project, rootId)
    const stage = editor.locator('.glx-surface-page')
    const originals = await observePageOriginals(stage, project)
    const paint = originals.flatMap(item => item.paint)
    const native = [...new Map(paint.filter(text => text.id).map(text => [text.id, text])).values()]
    const exactTitle = expected.authoring.expectedTitleTexts?.[index]
    const title = native.find(text => exactTitle && text.text.trim() === exactTitle)
      ?? native.find(text => text.text.trim() === current.title)
      ?? native.find(text => text.path.some(node => node.name === 'h1'))
      ?? [...native].sort((a, b) => b.fontSize - a.fontSize)[0]
    const bodyCharacters = native.filter(text => text !== title).reduce((sum, text) => sum + text.text.trim().length, 0)
    check(native.length >= expected.authoring.minNativeObjectsPerRoot, current.title + ' lacks independent source ranges for title and body')
    check(bodyCharacters >= expected.authoring.minBodyCharacters, current.title + ' has insufficient editable body text')
    if (exactTitle) check(title?.text.trim() === exactTitle, 'Title does not resolve to editable source: ' + exactTitle)
    for (const text of native) check(!text.clipped.length, 'Editable text is clipped: ' + text.id)
    observation.pages.push({ index, rootId, name: current.title, native, navigation, titleCandidate: title?.id ?? null,
      titleMatch: exactTitle ? 'explicit case title' : title?.text.trim() === current.title ? 'formal page name' : 'observed candidate, human semantic check required',
      bodyCharacters, paint, originals: originals.map(({ paint: _paint, ...source }) => source) })
    await shot(stage, 'cold-layout-page-' + String(index + 1).padStart(2, '0'))
    persist()
  }
  const entry = project.deck.pages.find(p => p.path === project.manifest.entry) ?? project.deck.pages[0]
  await activateObservedPage(editor, project, entry.id)
  persist()
  expect(observation.violations, 'Cold GLX editability and layout observations').toEqual([])
}
