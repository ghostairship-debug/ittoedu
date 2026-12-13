import { expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { TEXT_DEFINITION } from '../../../src/components/text/adapters'
import { createTextComponentData, textComponentDataSchema } from '../../../src/components/text/data'
import { createCourseProjectV10Archive } from '../../../src/core/drivers/codecs/courseProjectV10Archive'
import type { CourseProjectV10 } from '../../../src/shared/contracts/component-platform/project'
import { plainDocumentText } from '../../../src/shared/document/content'
import { testContainerInstance } from '../../helpers/glxWorkFixture'
import { chooseM20Workspace, launchM20, m20OpenFile } from './g20M20Harness'

export function addSlideText(project: CourseProjectV10, id: string, text: string, slide = 0) {
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  const data = createTextComponentData(text)
  data.appearance.fontSize = 40
  project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, name: text, data: JSON.parse(JSON.stringify(data)),
    frame: { width: 660, height: 100, transform: [1, 0, 0, 1, 140, 140] } }
  testContainerInstance(project, slide).childIds.push(id)
}

export function slideText(project: CourseProjectV10, id: string) {
  return plainDocumentText(textComponentDataSchema.parse(project.instances[id]?.data).content)
}

export async function readGlx(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const { model, documentId, epoch, revision, undoDepth, redoDepth, dirty } = await window.desktopAPI.documents!.read(id)
    if (model.kind !== 'course-v10') throw new Error('Expected a GLX document')
    return { project: model.project, documentId, epoch, revision, undoDepth, redoDepth, dirty }
  }, documentId)
}

export async function launchGlx(project: CourseProjectV10, output: string) {
  const base = resolve('output/g20', output)
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  const name = project.title + '.glx', filename = join(workspace, name)
  writeFileSync(filename, createCourseProjectV10Archive({ project, resources: { assets: {}, components: {} } }))
  const { app, page } = await launchM20({ directory, workspace, profile: join(directory, 'profile') })
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const frame = page.locator('.course-editor-frame:visible')
  const tools = frame.locator('.course-light-tools')
  const open = async () => {
    await chooseM20Workspace(app, page, workspace)
    await m20OpenFile(page, name, 'course')
    await expect(tools).toBeVisible()
    const documentId = await frame.getAttribute('data-document-id')
    if (!documentId) throw new Error('GLX did not bind a DocumentSession')
    return documentId
  }
  return { app, page, directory, workspace, filename, name, pageErrors, frame, tools, open }
}

// The canvas hit plane owns pointer events above the displayed component.
export async function selectSlideText(page: Page, id: string) {
  const item = page.locator(`.canvas-stage [data-component-instance="${id}"]:visible`)
  await expect(item).toBeVisible()
  const box = await item.boundingBox()
  if (!box) throw new Error('Slide text is not painted')
  await page.mouse.click(box.x + box.width * 0.06, box.y + box.height * 0.25)
  const selection = page.getByRole('toolbar', { name: '选中对象快捷工具' })
  await expect(selection).toBeVisible()
  return selection
}

export async function editSlideText(page: Page, id: string, text: string) {
  const selection = await selectSlideText(page, id)
  await selection.getByRole('button', { name: '编辑文字', exact: true }).click()
  const overlay = page.locator('.text-edit-overlay[data-component-professional-editor]:visible')
  const input = overlay.locator('[contenteditable=true],textarea').first()
  await input.press('Control+a')
  await page.keyboard.insertText(text)
  await input.press('Escape')
  await expect(overlay).toBeHidden()
}
