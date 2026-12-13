// @vitest-environment node
import path from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { RECIPE_SUPPORT_IMPORT, recipeRuntimeSource, recipeSupportSource } from '../../src/core/course/courseRecipeRuntimeSource'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { pagePlaybackChecks } from '../../src/core/projectFiles/componentPlatform/pagePlaybackChecks'

// The source, type and measured frame of the 12-page museum presentation's fifth page.
const choice = {
  mode: 'choice', contractVersion: 3, selectionMode: 'single', graded: true, correctOptionIds: ['a'],
  prompt: '照片本身直接支持哪句结论？',
  options: [{ id: 'a', text: '画面中可见黑色羽状流及羽状颗粒。' }, { id: 'b', text: '这张照片记录了精确温度和逐帧深度。' },
    { id: 'c', text: '画面直接证明了羽状流的具体化学成分。' }],
  success: '对。你选择的是画面中可见的黑色羽状流与颗粒。可见现象是视觉证据；温度、精确深度和成分要查考察记录或其他测量，不能由这张照片直接读出。',
  failure: '请把视觉证据与考察记录分开。画面可支持对黑色羽状流及羽状颗粒的谨慎描述；精确温度、逐帧深度和化学成分并未由照片直接提供。',
}
const moduleUrl = (code: string) => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')

it('suggests testing both explanations even without an authored next button or destination', () => {
  const project = createBlankCourseProjectV10(), surfaceId = project.rootIds[0]!
  const definitionId = 'com.ittoedu.teaching.choice.v3'
  project.definitions[definitionId] = { id: definitionId, role: 'content',
    implementation: { kind: 'source', language: 'javascript', source: recipeRuntimeSource('choice', true) } }
  project.instances.q = { id: 'q', definitionId, data: choice }
  project.instances[surfaceId]!.childIds = ['q']
  const checks = pagePlaybackChecks(project, [{ surfaceId, path: 'pages/quiz.json' }])
  expect(checks.reveal.available).toBe(false)
  expect(checks.choice.available && checks.choice.input.steps).toMatchObject([
    { target: { label: 'B. ' + choice.options[1]!.text }, expect: { label: choice.failure, role: 'status' } },
    { target: { label: 'A. ' + choice.options[0]!.text }, expect: { label: choice.success, role: 'status' } },
  ])
})

it('keeps the prompt, choices, reset and both explanations visible in a 240px choice and allows longer explanations to scroll', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    page.setDefaultTimeout(3000)
    await page.route('https://fixture.invalid/**', route => route.request().url().endsWith('.otf')
      ? route.fulfill({ path: path.resolve('public/vendor/compute-runtime/fonts/NotoSansSC-Regular.otf'), contentType: 'font/otf' })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>@font-face{font-family:"Noto Sans SC";src:url(/font.otf)}#choice{width:505.65625px;height:240px}</style><div id="choice"></div>' }))
    await page.goto('https://fixture.invalid/')
    const url = moduleUrl(recipeRuntimeSource('choice', true).replace(RECIPE_SUPPORT_IMPORT, moduleUrl(recipeSupportSource)))
    const mount = (data: typeof choice) => page.evaluate(async ({ url, data }) => {
      await document.fonts.load('16px "Noto Sans SC"')
      const source = (await new Function('url', 'return import(url)')(url)).default
      source.mount({ root: document.getElementById('choice'), instance: { id: 'q', data, style: {
        'font-family': '"Noto Sans SC", "Microsoft YaHei", sans-serif', 'font-size': '16px', 'line-height': 'normal', 'font-weight': '400',
      } }, scope: { state: new Map(), isActive: () => true, events: { emit() {} }, cleanup() {} } })
    }, { url, data })
    await mount(choice)
    const shell = page.locator('.page-choice'), status = page.getByRole('status')
    const reset = page.getByRole('button', { name: '重置' })
    for (const [id, feedback] of [['b', choice.failure], ['a', choice.success]]) {
      await page.locator('[data-option-id="' + id + '"]').click()
      expect(await status.textContent()).toBe(feedback)
      expect(await shell.evaluate(node => {
        const frame = node.getBoundingClientRect()
        const parts = [...node.querySelectorAll('p,button,[role=status]')]
        return { visible: parts.filter(part => {
          const rect = part.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && rect.left >= frame.left && rect.right <= frame.right
            && rect.top >= frame.top && rect.bottom <= frame.bottom
        }).length, height: node.scrollHeight, scroll: node.scrollTop }
      })).toEqual({ visible: 6, height: 240, scroll: 0 })
    }
    await reset.click()
    expect(await status.textContent()).toBe('已重置')
    await mount({ ...choice, success: choice.success.repeat(10) })
    await page.locator('[data-option-id="a"]').click()
    expect(await status.textContent()).toBe(choice.success.repeat(10))
    const before = await shell.evaluate(node => node.scrollTop)
    await shell.hover()
    await page.mouse.wheel(0, 500)
    await expect.poll(() => shell.evaluate(node => node.scrollTop)).toBeGreaterThan(before)
  } finally { await browser.close() }
}, 15_000)
