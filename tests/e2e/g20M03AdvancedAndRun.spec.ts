import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createInteractionComponentPackage, normalizeInteractionInput } from '../../src/core/course/interactionComponentFactory'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentRuleEdits, interactionBehavior, interactionRules } from '../../src/shared/componentInteractionData'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { InteractionRule } from '../../src/shared/interactionTypes'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { addSlideText, launchGlx, readGlx, selectSlideText } from './helpers/g20M03Glx'
import { closeM20, m20OpenFile } from './helpers/g20M20Harness'

function firstPage(project: CourseProjectV10) {
  return { kind: 'instance' as const, instanceId: project.rootIds[0]! }
}

function withRule(project: CourseProjectV10, rule: InteractionRule) {
  const edits = componentRuleEdits(project, firstPage(project), [rule])
  return applyComponentOperation(project, captureComponentOperation(project, edits))
}

function rules(project: CourseProjectV10) {
  return interactionRules(interactionBehavior(project, firstPage(project)))
}

function advancedCourse() {
  const project = createBlankCourseProjectV10('高级能力课件')
  const choice = createInteractionComponentPackage(normalizeInteractionInput('choice', {
    prompt: '这是幻灯片题', options: [{ text: '甲', correct: true }, { text: '乙' }],
  }))
  Object.assign(project.definitions, choice.definitions)
  project.instances.quiz = { ...choice.example.instances.example!, id: 'quiz',
    frame: { width: 640, height: 360, transform: [1, 0, 0, 1, 300, 200] } }
  const slide = testContainerInstance(project, 0)
  addSlideText(project, 'global-title', '已有全局标题')
  slide.childIds = ['quiz']
  project.global.overlay.push('global-title')
  return withRule(project, {
    id: 'm03-existing-rule', name: '已有入场交互', enabled: true, trigger: { type: 'scene.enter' }, conditions: [],
    actions: [{ id: 'show-quiz', start: 'after-previous', delayMs: 0, action: {
      type: 'node.enter', nodeId: 'quiz', effect: 'none', durationMs: 0, easing: 'linear',
    } }],
  })
}

function runCourse() {
  const project = createBlankCourseProjectV10('编辑运行分离')
  appendRootContainers(project, { id: 'destination', kind: 'slide', title: '点击后到达的场景', childIds: [],
    designSize: { width: 1280, height: 720 } })
  addSlideText(project, 'm03-click-button', '点击进入下一场景')
  addSlideText(project, 'm03-destination', '试运行已进入目标场景', 1)
  return withRule(project, {
    id: 'm03-click-navigation', enabled: true, trigger: { type: 'node.click', nodeId: 'm03-click-button' }, conditions: [],
    actions: [{ id: 'm03-go', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: 'destination' } }],
  })
}

test('M03-T04 GLX component, interaction and global layer edits survive saving and reopening in the workbench', async () => {
  test.skip(process.platform !== 'win32', 'M03-T04 checks the Windows Electron workbench.')
  test.setTimeout(150_000)
  const { app, page, frame, tools, name, filename, directory, pageErrors, open } = await launchGlx(advancedCourse(), 'm03/advanced')
  try {
    const documentId = await open()
    const read = () => readGlx(page, documentId)
    const initial = await read()
    expect(rules(initial.project)).toMatchObject([{ trigger: { type: 'scene.enter' } }])
    expect(initial.project.global.overlay).toContain('global-title')
    const rail = frame.getByRole('complementary', { name: '编辑面板' })
    const selectLayer = async (id: string) => {
      await rail.getByRole('tab', { name: '图层', exact: true }).click()
      await rail.getByTestId('node-item-' + id).locator('.node-name').click()
      await expect(rail.getByRole('tab', { name: '属性', exact: true })).toHaveAttribute('aria-expanded', 'true')
    }
    await selectLayer('quiz')
    const prompt = rail.locator('.component-properties-editor').getByLabel('题干', { exact: true })
    await expect(prompt).toHaveValue('这是幻灯片题')
    const newPrompt = '属性面板修改的题干'
    await prompt.fill(newPrompt)
    await prompt.blur()
    await expect.poll(async () => (await read()).project.instances.quiz?.data).toMatchObject({ prompt: newPrompt })

    await tools.getByRole('button', { name: '页面', exact: true }).click()
    await frame.getByTestId('global-layer-entry').click()
    const nav = frame.getByRole('navigation', { name: '场景与页面导航' })
    const returnToPage = nav.getByRole('button', { name: '返回当前内容', exact: true })
    await expect(returnToPage).toHaveAttribute('aria-pressed', 'true')
    await selectLayer('global-title')
    await rail.getByTestId('global-layer-settings').getByLabel('图层位置', { exact: true }).selectOption('underlay')
    await expect.poll(async () => (await read()).project.global.underlay).toContain('global-title')
    await returnToPage.click()
    await expect(nav.getByRole('button', { name: '全局层（整课）' })).toHaveAttribute('aria-pressed', 'false')
    await rail.getByRole('tab', { name: '互动与动画', exact: true }).click()
    await expect(rail.getByRole('group', { name: '规则 1', exact: true })).toBeVisible()
    await rail.getByRole('button', { name: '复制规则 1', exact: true }).click()
    await expect(rail.getByRole('group', { name: '规则 2', exact: true })).toBeVisible()
    await expect.poll(async () => rules((await read()).project)).toHaveLength(2)

    expect((await read()).undoDepth).toBeGreaterThan(initial.undoDepth)
    await tools.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const saved = await read()
    expect(openCourseProjectV10Archive(new Uint8Array(readFileSync(filename))).project).toEqual(saved.project)
    await page.locator('.workspace-document-tabs').getByRole('button', { name: '关闭 ' + name, exact: true }).click()
    await expect(frame).toBeHidden()
    await m20OpenFile(page, name, 'course')
    const reopenedId = await frame.getAttribute('data-document-id')
    if (!reopenedId || reopenedId === documentId) throw new Error('Course did not reopen as a new DocumentSession')
    const reopened = await readGlx(page, reopenedId)
    expect(reopened.dirty).toBe(false)
    expect(reopened.project).toEqual(saved.project)
    expect(pageErrors).toEqual([])
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ documentId, reopenedId,
      initialRevision: initial.revision, savedRevision: saved.revision, componentPrompt: newPrompt,
      interactionCount: rules(reopened.project).length, underlay: reopened.project.global.underlay, pageErrors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    throw error
  } finally { await closeM20(app) }
})

test('M03-T05 selecting an authored button does not run it, while try-run navigates without a document write', async () => {
  test.skip(process.platform !== 'win32', 'M03-T05 checks the Windows Electron workbench.')
  test.setTimeout(90_000)
  const { app, page, frame, tools, directory, pageErrors, open } = await launchGlx(runCourse(), 'm03/try-run')
  try {
    const documentId = await open()
    const before = await readGlx(page, documentId)
    const first = before.project.rootIds[0]!
    const viewport = frame.locator('.canvas-viewport')
    await expect(viewport).toHaveAttribute('data-observation-surface-id', first)
    await selectSlideText(page, 'm03-click-button')
    await expect(viewport).toHaveAttribute('data-observation-surface-id', first)
    expect(await readGlx(page, documentId)).toEqual(before)

    const mode = tools.getByRole('group', { name: '画布模式' })
    const run = mode.getByRole('button', { name: '试运行', exact: true })
    await run.click()
    await expect(run).toHaveAttribute('aria-pressed', 'true')
    const button = frame.locator('.canvas-stage [data-component-instance="m03-click-button"]')
    await button.click({ position: { x: 40, y: 20 } })
    await expect(viewport).toHaveAttribute('data-observation-surface-id', 'destination')
    await expect(frame.locator('.canvas-stage [data-component-instance="m03-destination"]')).toBeVisible()
    const edit = mode.getByRole('button', { name: '编辑', exact: true })
    await edit.click()
    await expect(edit).toHaveAttribute('aria-pressed', 'true')
    await expect(viewport).toHaveAttribute('data-observation-source', 'authoring')
    await expect(frame.getByTestId('bottom-scene-destination').locator('.bottom-scene-card__main'))
      .toHaveAttribute('aria-current', 'page')
    const after = await readGlx(page, documentId)
    expect(after).toEqual(before)
    expect(pageErrors).toEqual([])
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ documentId, firstLocationId: first,
      runDestination: await viewport.getAttribute('data-observation-surface-id'), revisionBefore: before.revision,
      revisionAfterRun: after.revision, undoDepthBefore: before.undoDepth, undoDepthAfterRun: after.undoDepth, pageErrors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    throw error
  } finally { await closeM20(app) }
})
