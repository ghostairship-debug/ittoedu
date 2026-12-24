// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { exerciseHtml, exerciseKinds, newExercise, type Exercise } from '../../src/shared/html/v2/glxExercise'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('runs authored exercises independently in an offline GLX delivery, including retry and correction', async () => {
  const files: Record<string, Buffer> = { 'index.html': Buffer.from('<!doctype html><body>') }
  const kinds = Object.keys(exerciseKinds) as Exercise['kind'][]
  const blocks = kinds.map((kind, i) => {
    const value = newExercise()
    value.kind = kind
    value.prompt = '选择 <正确> & "答案"'
    value.rows = ['月', '雨', '星'].map((label, n) => ({
      label, correct: n === 0 || kind === 'multiple' && n === 2,
      answer: (kind === 'group' ? ['天体', '天气', '天体'] : ['Moon', 'Rain', 'Star'])[n],
    }))
    value.range = { min: '0', max: '5', step: '0.5', lower: '0.5', upper: '1.5' }
    const path = kind + '.html'
    files[path] = Buffer.from(exerciseHtml(value))
    return { id: kind, path, name: exerciseKinds[kind], pageId: 'start', shared: true,
      frame: { x: i % 3 * 420, y: Math.floor(i / 3) * 360, w: 410, h: 350, z: i + 1 } }
  })
  files['.guoling/canvas.json'] = Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] }))
  const model = createGlxModel({ title: '课堂练习', files })
  const opened = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  const { html } = await compileDelivery(opened)
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true, hasTouch: true })
  page.setDefaultTimeout(2500)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent(html)
  for (const kind of kinds) {
    const frame = page.frameLocator('[data-block="' + kind + '"] iframe')
    expect(await frame.locator('h2').textContent()).toBe('选择 <正确> & "答案"')
    const input = frame.locator('input')
    const selects = frame.locator('select')
    const result = frame.locator('.feedback')
    const check = frame.getByRole('button', { name: '核对' })
    if (kind === 'single' || kind === 'multiple') await input.nth(1).tap()
    else if (kind !== 'range') {
      for (const item of await selects.all()) await item.selectOption({ index: 1 })
    }
    await check.tap()
    expect(await result.textContent()).toBe('再试一次。')
    await frame.getByRole('button', { name: '重试' }).tap()
    expect(await result.textContent()).toBe('')
    if (kind === 'range') {
      await input.press('ArrowRight')
      expect(await frame.locator('.reading').textContent()).toBe('0.5')
    } else if (kind === 'single' || kind === 'multiple') {
      expect(await input.nth(1).isChecked()).toBe(false)
      await input.first().tap()
      if (kind === 'multiple') await input.nth(2).tap()
    } else {
      const answers = kind === 'match' ? ['Moon', 'Rain', 'Star'] : kind === 'group' ? ['天体', '天气', '天体'] : ['2','1','3']
      for (const [i, answer] of answers.entries()) await selects.nth(i).selectOption(answer)
    }
    await check.tap()
    expect(await result.textContent()).toBe('答对了！')
  }
  expect(errors).toEqual([])
}, 18000)
