import { expect, type Locator, type Page } from '@playwright/test'
import type { CourseProjectV10 } from '../../../src/shared/contracts/component-platform/project'
import { textComponentDataSchema } from '../../../src/components/text/data'
import { plainDocumentText } from '../../../src/shared/document/content'
import type { CreationRemediationExpectations } from './creationRemediationPolicy20261111'

export async function activateObservedPage(editor: Locator, rootId: string) {
  const editorMode = await editor.getAttribute('data-editor-mode')
  // Deep editing exposes ScenePanel's vertical course tree; the workbench
  // exposes BottomSceneNavigator. Use the real current surface's controls.
  const deep = editorMode === 'deep'
  const testId = (deep ? 'scene-item-' : 'bottom-scene-') + rootId
  const button = deep
    ? editor.getByTestId('course-page-tree').getByTestId(testId)
    : editor.getByTestId(testId).locator('.bottom-scene-card__main')
  await expect(button).toHaveCount(1)
  await button.scrollIntoViewIfNeeded()
  await button.click()
  await expect(button).toHaveAttribute('aria-current', 'page')
  return { editorMode, source: deep ? 'visible-course-structure' : 'visible-bottom-scene-navigator', testId,
    label: await button.innerText(), bounds: await button.boundingBox() }
}

/** Read the formal model and its actually painted native objects. Navigation is
 * through the existing scene UI; this observer has no authoring command. */
export async function observeRemediationAuthoring(page: Page, editor: Locator, project: CourseProjectV10,
  expected: CreationRemediationExpectations, facts: any, persist: () => void,
  shot: (target: Page | Locator, label: string) => Promise<void>) {
  const observation = facts.remediationAuthoring = { pages: [] as any[], violations: [] as string[],
    boundary: 'All authored pages receive native-text and painted-layout observation. Screenshots and text are retained for human title/body/content judgments. This is not every-page interaction testing.' }
  const check = (condition: unknown, message: string) => { if (!condition) observation.violations.push(message) }
  for (const [index, rootId] of project.rootIds.entries()) {
    const ids: string[] = [], locks = new Map<string, boolean>(), seen = new Set<string>()
    const visit = (id: string, locked = false) => {
      const instance = project.instances[id]
      if (!instance || seen.has(id) || instance.visible === false) return
      seen.add(id); ids.push(id); locks.set(id, locked || instance.locked === true)
      instance.childIds?.forEach(child => visit(child, locks.get(id)))
    }
    visit(rootId)
    const native = ids.flatMap(id => {
      const instance = project.instances[id], implementation = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
      if (implementation?.kind !== 'builtin' || implementation.key !== 'guoling.text') return []
      const data = textComponentDataSchema.parse(instance.data), text = plainDocumentText(data.content).trim()
      return text ? [{ id, name: instance.name, text, locked: locks.get(id) === true, frame: instance.frame,
        fontSize: data.appearance.fontSize, sizing: data.sizing }] : []
    })
    const exactTitle = expected.authoring.expectedTitleTexts?.[index]
    const title = native.find(text => exactTitle && text.text === exactTitle)
      ?? native.find(text => text.text === project.instances[rootId]?.name)
      ?? native.find(text => /主标题|headline|main[\s_-]*title|^title$/i.test(text.name ?? '') && !/subtitle|副标题/i.test(text.name ?? ''))
      ?? [...native].sort((a, b) => b.fontSize - a.fontSize)[0]
    const bodyCharacters = native.filter(text => text.id !== title?.id && !text.locked).reduce((sum, text) => sum + text.text.length, 0)
    check(project.instances[rootId]?.container?.kind === 'slide', 'Expected a real slide at page ' + (index + 1))
    check(native.filter(text => !text.locked).length >= expected.authoring.minNativeObjectsPerRoot,
      'Page ' + (index + 1) + ' lacks independently editable native title/body objects')
    check(bodyCharacters >= expected.authoring.minBodyCharacters, 'Page ' + (index + 1) + ' has insufficient substantive native body text')
    if (exactTitle) check(native.some(text => text.text === exactTitle && !text.locked), 'Expected title is not editable native text: ' + exactTitle)
    const navigation = await activateObservedPage(editor, rootId)
    const stage = editor.locator('.canvas-stage--authoring').filter({ visible: true }).first()
    await expect(stage).toBeVisible()
    await stage.evaluate(async element => { await element.ownerDocument.fonts.ready
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) })
    const pageFact: any = { index, rootId, name: project.instances[rootId]?.name, native, navigation,
      titleCandidate: title?.id ?? null, titleMatch: exactTitle ? 'explicit case title' : title?.text === project.instances[rootId]?.name ? 'formal page name' : 'observed candidate, human semantic check required',
      bodyCharacters, paint: [] }
    observation.pages.push(pageFact); persist()
    for (const text of native) {
      const target = stage.locator('[data-component-instance=' + JSON.stringify(text.id) + '] [data-text-component-content]').filter({ visible: true }).first()
      const visible = await target.isVisible()
      if (!visible) { pageFact.paint.push({ id: text.id, visible: false }); check(false, 'Native text is not actually visible: ' + text.id); continue }
      const painted = await target.evaluate(element => {
        const box = (value: DOMRect) => ({ x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom })
        const stage = element.closest('.canvas-stage--authoring')!, viewport = stage.getBoundingClientRect()
        const range = element.ownerDocument.createRange(); range.selectNodeContents(element)
        const glyphs = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
        const clipped: Array<{ reason: string; rect: ReturnType<typeof box> }> = []
        for (const rect of glyphs) {
          if (rect.left < viewport.left - 2 || rect.right > viewport.right + 2 || rect.top < viewport.top - 2 || rect.bottom > viewport.bottom + 2)
            clipped.push({ reason: 'outside actual design canvas', rect: box(rect) })
          for (let ancestor = element.parentElement; ancestor && ancestor !== stage; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor), bound = ancestor.getBoundingClientRect()
            if (['hidden', 'clip'].includes(style.overflowX) && (rect.left < bound.left - 2 || rect.right > bound.right + 2)
              || ['hidden', 'clip'].includes(style.overflowY) && (rect.top < bound.top - 2 || rect.bottom > bound.bottom + 2)) {
              clipped.push({ reason: 'clipped by actual content ancestor', rect: box(rect) }); break
            }
          }
        }
        return { visible: true, frame: box(element.getBoundingClientRect()), canvas: box(viewport), glyphs: glyphs.map(box), clipped,
          actualText: element.textContent, font: { family: getComputedStyle(element).fontFamily, size: getComputedStyle(element).fontSize,
            lineHeight: getComputedStyle(element).lineHeight, color: getComputedStyle(element).color },
          nativeOverflow: element.closest('[data-text-component]')?.getAttribute('data-text-overflow') }
      })
      pageFact.paint.push({ id: text.id, ...painted })
      check(painted.clipped.length === 0 && painted.nativeOverflow !== 'true', 'Actual native text is clipped/overflowing: ' + text.id)
    }
    await shot(stage, 'cold-layout-page-' + String(index + 1).padStart(2, '0')); persist()
  }
  const entry = project.entry?.rootInstanceId ?? project.rootIds[0]
  await activateObservedPage(editor, entry)
  persist()
  expect(observation.violations, 'Independent cold-work native/editability/layout observations').toEqual([])
}
