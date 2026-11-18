import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { launchM20, chooseM20Workspace, m20OpenFile, closeM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test('same product canvas receives formal writes while generation keeps browsing and blocks authoring', async () => {
  test.setTimeout(120_000)
  const base = resolve('output/creation-remediation-20261111/generation-ui'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const project = createBlankCourseProjectV10('生成期实际工作台验收'), first = testContainerInstance(project, 0)
  first.name = '第一页'
  appendRootContainers(project, { id: 'second-page', kind: 'slide', title: '第二页', childIds: [] })
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  for (const [index, id] of project.rootIds.entries()) {
    const textId = 'fixture-title-' + index
    project.instances[textId] = { id: textId, definitionId: TEXT_DEFINITION.id, name: '标题',
      data: JSON.parse(JSON.stringify(createTextComponentData('生成期画布 ' + (index + 1)))), frame: { width: 800, height: 100, transform: [1, 0, 0, 1, 60, 60] } }
    testContainerInstance(project, id).childIds.push(textId)
  }
  const name = 'generation-ui.glx', filename = join(workspace, name)
  writeFileSync(filename, createCourseProjectV10Archive({ project, resources: { assets: {}, components: {} } }))
  const { app, page } = await launchM20({ directory, workspace, profile }, { visible: true })
  const facts: any = { status: 'running', directory, modelRequests: 0, checks: [] }
  let documentId = ''
  try {
    await chooseM20Workspace(app, page, workspace); await m20OpenFile(page, name, 'course')
    documentId = await page.evaluate(async filename => (await window.desktopAPI.documents!.list()).find(value => value.binding.kind === 'file' && value.binding.path === filename)!.documentId, filename)
    const mode = page.getByRole('group', { name: '画布模式' })
    await expect(mode.getByRole('button', { name: /^编辑$/ })).toHaveAttribute('aria-pressed', 'true')
    const canvas = page.locator('.canvas-stage-stack').filter({ visible: true }).first(), originalCanvas = await canvas.elementHandle()
    const view = page.locator('.canvas-viewport').filter({ visible: true }).first()
    const initialRect = await view.boundingBox()
    await page.getByRole('button', { name: '放大画布', exact: true }).click()
    const beforeZoom = await page.getByLabel('画布缩放比例', { exact: true }).textContent()
    await app.evaluate(async ({ app }, documentId) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      await host.tools.beginRun({ runId: 'generation-ui', actor: 'agent', holdHumanEditing: true,
        documents: [{ documentId, writable: [{ kind: 'document' }] }] })
      host.tools.setInitialToolProfile('generation-ui', 'glx')
    }, documentId)
    await expect(mode.getByText('生成中 · 只读预览')).toBeVisible()
    await expect(mode.getByRole('button', { name: /^编辑$/ })).toHaveCount(0)
    expect(await originalCanvas!.evaluate(element => element.isConnected)).toBe(true)
    expect(await page.getByLabel('画布缩放比例', { exact: true }).textContent()).toBe(beforeZoom)
    const duringRect = await view.boundingBox()
    expect(duringRect!.height).toBeGreaterThan(initialRect!.height - 3)
    expect(await canvas.evaluate(element => !!element.closest('[inert]'))).toBe(false)
    facts.checks.push({ name: 'same-canvas-mode-size-and-zoom', initialRect, duringRect, beforeZoom })
    await page.getByRole('button', { name: '放大画布', exact: true }).click()
    expect(await page.getByLabel('画布缩放比例', { exact: true }).textContent()).not.toBe(beforeZoom)
    const beforePan = await canvas.boundingBox(), panArea = await view.boundingBox()
    await page.mouse.move(panArea!.x + panArea!.width / 2, panArea!.y + panArea!.height / 2)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(panArea!.x + panArea!.width / 2 + 40, panArea!.y + panArea!.height / 2 + 30, { steps: 4 })
    await page.mouse.up({ button: 'middle' })
    const afterPan = await canvas.boundingBox()
    expect(afterPan!.x - beforePan!.x).toBeCloseTo(40, 0); expect(afterPan!.y - beforePan!.y).toBeCloseTo(30, 0)
    facts.checks.push({ name: 'actual-middle-button-pan-remains-usable', beforePan, afterPan })
    await page.getByRole('button', { name: '适合窗口', exact: true }).click()
    await mode.getByRole('button', { name: '下一步', exact: true }).click()
    await expect(page.locator('.canvas-label').filter({ visible: true })).toContainText('第二页')
    facts.checks.push({ name: 'navigation-and-zoom-remain-usable' })
    const result = await app.evaluate(async ({ app }, documentId) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      const target = await host.tools.issueTarget('generation-ui', documentId, { kind: 'course-surface', surfaceId: 'second-page' })
      const applied = await host.tools.execute('generation-ui', 'formal-live-content', { name: 'object.insert', input: {
        target, kind: 'text', text: '正式生成内容已经实时到达', x: 60, y: 210, width: 800, height: 100 } })
      const snapshot = host.registry.get(documentId).read()
      const human = await host.registry.get(documentId).execute({ documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        operationId: 'human-rejected-during-generation', actor: 'human', mutation: { type: 'undo' } })
      return { applied, human, revision: snapshot.revision, humanEditingBlocked: snapshot.humanEditingBlocked }
    }, documentId)
    expect(result.applied.kind, JSON.stringify(result)).not.toBe('error')
    expect(result.human).toMatchObject({ status: 'denied', code: 'generation-in-progress' })
    await expect(canvas.getByText('正式生成内容已经实时到达', { exact: true })).toBeVisible()
    facts.checks.push({ name: 'live-formal-write-and-human-rejection', result })
    const lightThumbnails = await page.locator('.bottom-scene-nav').filter({ visible: true }).evaluateAll(elements => elements.map(element => {
      const parent = element.getBoundingClientRect()
      return { height: parent.height, cards: [...element.querySelectorAll('.bottom-scene-card')].map(card => {
        const box = card.getBoundingClientRect(); return { top: box.top - parent.top, bottom: box.bottom - parent.top }
      }) }
    }))
    expect(lightThumbnails).toHaveLength(1); expect(lightThumbnails[0]!.cards).toHaveLength(2)
    for (const track of lightThumbnails) for (const card of track.cards) { expect(card.top).toBeGreaterThanOrEqual(-1); expect(card.bottom).toBeLessThanOrEqual(track.height + 1) }
    const stateActions = await page.locator('.bottom-scene-card__state-actions button').evaluateAll(elements => elements.map(element => (element as HTMLButtonElement).disabled))
    expect(stateActions).toHaveLength(6); expect(stateActions.every(Boolean)).toBe(true)
    facts.checks.push({ name: 'light-thumbnails-contained-and-state-writes-disabled', lightThumbnails, stateActions })
    await page.screenshot({ path: join(directory, 'light-generating.png') })
    const openDeep = page.getByRole('button', { name: '在编辑器中打开', exact: true })
    if (await openDeep.isVisible()) await openDeep.click()
    await expect(page.getByText('生成中 · 只读预览', { exact: true }).filter({ visible: true })).toBeVisible()
    const deepRect = await view.boundingBox(); expect(deepRect!.height).toBeGreaterThan(250)
    await expect(page.getByTestId('add-content-primary')).toBeDisabled()
    await page.screenshot({ path: join(directory, 'deep-generating.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1050, 720))
    await expect(page.getByText('生成中 · 只读预览', { exact: true }).filter({ visible: true })).toBeVisible()
    const narrow = await view.boundingBox(); expect(narrow!.height).toBeGreaterThan(180)
    facts.checks.push({ name: 'light-deep-narrow-layout', deepRect, narrow })
    const thumbnails = await page.locator('.scene-state-strip').filter({ visible: true }).evaluateAll(elements => elements.map(element => {
      const parent = element.getBoundingClientRect()
      return { height: parent.height, cards: [...element.querySelectorAll('.scene-state-card-shell')].map(card => {
        const box = card.getBoundingClientRect(); return { top: box.top - parent.top, bottom: box.bottom - parent.top }
      }) }
    }))
    expect(thumbnails).toHaveLength(1); expect(thumbnails[0]!.cards).toHaveLength(1)
    for (const track of thumbnails) for (const card of track.cards) { expect(card.top).toBeGreaterThanOrEqual(-1); expect(card.bottom).toBeLessThanOrEqual(track.height + 1) }
    facts.checks.push({ name: 'thumbnails-stay-within-navigation-height', thumbnails })
    await page.screenshot({ path: join(directory, 'narrow-generating.png') })
    const canvasBeforeSettlement = await canvas.elementHandle()
    await app.evaluate(async ({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      await load('./dist-electron/main/workbench/documentHost.js').documentHost().tools.stop('generation-ui')
    })
    await expect(page.getByRole('group', { name: '画布模式' }).getByRole('button', { name: /^编辑$/ })).toHaveAttribute('aria-pressed', 'true')
    expect(await canvasBeforeSettlement!.evaluate(element => element.isConnected)).toBe(true)
    facts.status = 'passed'; facts.checks.push({ name: 'actual-writer-settlement-restores-edit' })
  } catch (error) { facts.status = 'failed'; facts.failure = String(error); await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined); throw error }
  finally { writeFileSync(join(directory, 'RESULT.json'), JSON.stringify(facts, null, 2)); await closeM20(app) }
})
