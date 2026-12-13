// @vitest-environment node
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { builtinChoiceExpression, choiceOptionLabel } from '../../src/core/course/courseRecipeRuntimeSource'
import { measuredChoiceData } from '../../src/main/workbench/contentApply/application/typedProfessionalHtml'
import { captureHtmlDesignViewport } from '../../src/main/workbench/contentApply/measurement/browserCapture'
import { measuredSlideTextDiagnostics } from '../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'
import { slideChoiceMeasurementScript } from '../../src/main/workbench/contentApply/measurement/measureSlideChoices'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import { cssUsesViewport } from '../../src/components/web/measuredFragmentBox'
import { measuredHtmlKind, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'

it('reserves the actual feedback inside a flexible choice and locates overflow when there is no room', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    const measure = async (html: string) => {
      const doc = prepareMeasurementDocument({ html })
      await page.setContent(doc.html)
      const capture: HtmlDesignCapture = await page.evaluate(`(${captureHtmlDesignViewport.toString()})(200,
        (${cssUsesViewport.toString()}),(${measuredHtmlKind.toString()}),(${measuredSlideTextDiagnostics.toString()}),(${slideChoiceMeasurementScript(doc)}))`)
      return { warnings: capture.diagnostics.filter(item => item.level === 'warning'),
        choice: capture.elements.find(element => element.tagName === 'guoling-native')! }
    }
    const source = `<style>main{display:flex;flex-direction:column;justify-content:center;height:540px;width:560px}
      guoling-native{display:block;font:20px/1.3 sans-serif;padding:12px;border:3px solid;box-sizing:border-box;min-height:160px}</style>
      <main><guoling-native><script type="application/json">${JSON.stringify({ nativeType: 'choice', inputs: { choice: {
        prompt: '哪个图案重复？', options: [{ text: '叶' }, { text: '星', correct: true }],
        feedback: { success: '正确。', failure: '请对照图案和位置，再从头看一次。'.repeat(7) },
      } } })}</script></guoling-native></main><button data-guoling-nav="step.next">继续</button>`
    const flexible = await measure(source)
    expect(flexible.warnings).toEqual([])
    expect(flexible.choice.frame!.height).toBeGreaterThan(160)
    expect(flexible.choice.sourceHtml).not.toContain('teaching-interaction')
    expect(flexible.choice.sourceHtml).not.toContain('style=')
    expect(await page.getByText('继续').evaluate(node => node.getBoundingClientRect().top)).toBe(540)
    const fixed = await measure(source.replace('min-height:160px', 'height:160px'))
    expect(fixed.choice.frame!.height).toBe(160)
    expect(fixed.warnings).toEqual([expect.objectContaining({ code: 'html-choice-content-overflow',
      sourcePath: fixed.choice.sourcePath, message: expect.stringMatching(/哪个图案重复.*130px.*答错后/) })])
    expect(fixed.warnings[0]!.message).not.toContain('首屏')
    const perOption = source.replace('min-height:160px', 'height:160px')
      .replace('{"text":"叶"}', JSON.stringify({ text: '叶', feedback: '看下一格。' }) + ','
        + JSON.stringify({ text: '花', feedback: '再检查花和星的位置。'.repeat(16) }))
    expect((await measure(perOption)).warnings).toEqual([expect.objectContaining({
      code: 'html-choice-content-overflow', message: expect.stringMatching(/选 B 后/) })])
    expect((await measure(perOption.replace('"prompt":', '"selectionMode":"multiple","prompt":'))).warnings)
      .toContainEqual(expect.objectContaining({ code: 'html-choice-content-overflow', message: expect.stringMatching(/答错后/) }))
    const outside = await measure(source.replace('height:540px', 'margin-top:745px;height:160px'))
    expect(outside.warnings).toContainEqual(expect.objectContaining({ code: 'html-choice-outside-viewport',
      sourcePath: outside.choice.sourcePath, message: expect.stringMatching(/1280×720.*y=745–905/) }))
    expect(outside.warnings).toContainEqual(expect.objectContaining({ code: 'html-navigation-outside-viewport' }))
    const tight = await measure(source.replace('height:540px', 'display:block;height:160px;overflow:hidden'))
    expect(tight.choice.frame!.height).toBe(160)
    expect(tight.warnings).toContainEqual(expect.objectContaining({ code: 'html-choice-content-overflow' }))
    expect(slideChoiceMeasurementScript(prepareMeasurementDocument({ html: source + '<script>window.x = 1</script>' }))).toBe('undefined')
  } finally { await browser.close() }
})

it('fits long choices and both explanations in the same fixed frame without displacing the next object', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    // A fixed frame from the broadcast lesson. Neither its height nor the
    // following callout can move when the learner changes their answer.
    const question = {
      prompt: '哪份播音稿准确？',
      options: [
        { text: 'A｜全校同学请注意：明天午休，请读书会全体成员带上《山里的信》，到小礼堂交流。' },
        { text: 'B｜请读书会全体成员注意：明天午休，到小礼堂交流。' },
        { text: 'C｜请读书会全体成员注意：明天午休，请带上《山里的信》，到小礼堂交流。', correct: true },
      ],
      feedback: {
        success: '选对了！依据便条：对象是“读书会全体成员”，时间是“明天午休”，还要带《山里的信》到小礼堂交流。',
        failure: '再核对原便条：A把通知对象扩大成全校同学；B漏掉了要带的《山里的信》。看看哪一份把对象、时间、书和地点都传到了。可以重新选择。',
      },
    }
    const html = `<style>guoling-native{display:block;width:557px;height:250px;font:25px Arial,"Microsoft YaHei",sans-serif}</style>
      <guoling-native><script type="application/json">${JSON.stringify({ nativeType: 'choice', inputs: { choice: question } })}</script></guoling-native><div>下方提示</div>`
    const doc = prepareMeasurementDocument({ html })
    await page.setContent(doc.html)
    const below = page.getByText('下方提示')
    const before = await below.boundingBox()
    expect(await page.evaluate(`(${slideChoiceMeasurementScript(doc)})()`)).toEqual([])
    expect(await page.locator('guoling-native').boundingBox()).toMatchObject({ width: 557, height: 250 })
    const data = measuredChoiceData(doc.nativeElements[0]!.node)
    await page.evaluate(`(() => {
      const root = document.querySelector('guoling-native')
      const css = getComputedStyle(root)
      const style = { fontFamily: css.fontFamily, fontSize: css.fontSize, lineHeight: css.lineHeight }
      const builtin = ${builtinChoiceExpression()}
      builtin.mount({ root, instance: { id: 'q', data: ${JSON.stringify(data)}, style },
        scope: { state: new Map(), isActive: () => true, events: { emit() {} }, cleanup() {} } })
    })()`)
    const panel = page.locator('.page-choice')
    for (const [index, expected] of [[-1, ''], [0, question.feedback.failure], [2, question.feedback.success]] as const) {
      if (index >= 0) await panel.locator('[data-option-id]').nth(index).click()
      expect(await panel.getByRole('status').textContent()).toBe(expected)
      expect(await panel.locator('[data-option-id]').allTextContents()).toEqual(
        question.options.map(({ text }, i) => choiceOptionLabel(text, i)))
      expect(await panel.evaluate(node => {
        const box = node.getBoundingClientRect()
        const parts = [...node.querySelectorAll('p,button,[role=status]')].filter(el => el.textContent)
        return { scroll: node.scrollTop, height: node.scrollHeight, visible: parts.filter(el => {
          const bounds = el.getBoundingClientRect()
          return bounds.top >= box.top && bounds.bottom <= box.bottom && bounds.left >= box.left && bounds.right <= box.right
            && bounds.height > 0 && (el.textContent === '重置' || parseFloat(getComputedStyle(el).fontSize) >= 18)
        }).length }
      })).toEqual({ scroll: 0, height: 250, visible: expected ? 6 : 5 })
      expect(await below.boundingBox()).toEqual(before)
    }
  } finally { await browser.close() }
})
