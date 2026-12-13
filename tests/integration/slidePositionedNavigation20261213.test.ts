// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { cssUsesViewport } from '../../src/components/web/measuredFragmentBox'
import { assembleMeasuredHtml, measuredHtmlKind, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { captureHtmlDesignViewport } from '../../src/main/workbench/contentApply/measurement/browserCapture'
import { measuredSlideTextDiagnostics } from '../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'
import { prepareMeasurementDocument, retainedMeasurementScopeHtml } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

it('keeps slide navigation over ordinary paint without swallowing a native question', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const viewport = { width: 1280, height: 720 }
    const page = await browser.newPage({ offline: true, viewport })
    const source = `<style>
      main{position:relative;width:1280px;height:720px;overflow:hidden;font:24px Arial}
      .panel{margin-left:800px;border:3px solid navy;background:white;height:660px}
      guoling-native{display:block;height:300px}
      p{margin:300px 0 0;line-height:36px}
      .controls{position:absolute;right:0;bottom:18px;display:flex}
      button{width:450px;height:52px;background:orange}
    </style><main><div class="panel">
      <guoling-native><script type="application/json">
        {"nativeType":"choice","inputs":{"choice":{"graded":false,"prompt":"Guess","options":[{"text":"Fox"},{"text":"Owl"}]}}}
      </script></guoling-native>
      <p>Follow both switches along the track.</p>
    </div><div class="controls"><button data-guoling-nav="course.restart">Restart</button></div></main>`
    const measure = async (html: string) => {
      const prepared = prepareMeasurementDocument({ html })
      await page.setContent(prepared.html)
      const capture: HtmlDesignCapture = await page.evaluate(`(${captureHtmlDesignViewport.toString()})(200,
        (${cssUsesViewport.toString()}),(${measuredHtmlKind.toString()}),(${measuredSlideTextDiagnostics.toString()}))`)
      for (const scope of capture.sourceScopes ?? [])
        scope.html = retainedMeasurementScopeHtml({ html }, capture.elements[scope.index]!.sourcePath)
      return assembleMeasuredHtml(capture, { html }, 'content')
    }
    const blank = createBlankCourseProjectV10()
    const project = (assembly: Awaited<ReturnType<typeof measure>>) => assemblyContentDraft(assembly, {}, {
      createFormulaId: randomUUID, definitions: blank.definitions, page: { ...viewport, adoptBackground: true },
    })
    const border = await measure(source)
    expect(border.diagnostics.some(issue => issue.code === 'html-navigation-text-overlap')).toBe(false)
    const rendered = project(border)
    const roots = rendered.drafts ?? [rendered.draft]
    expect(JSON.stringify(roots)).toContain('com.ittoedu.teaching.choice.v3')
    expect(roots.at(-1)).toMatchObject({ definitionId: 'guoling.web', data: { html: expect.stringContaining('course.restart') } })
    const text = await measure(source.replace('margin:300px', 'margin:350px'))
    expect(text.diagnostics).toContainEqual(expect.objectContaining({
      code: 'html-navigation-text-overlap', message: expect.stringMatching(/Restart.*650–702.*Follow both switches/),
    }))
    expect(() => project(text)).not.toThrow()
    const interleaved = await measure(source.replace('margin:300px', 'position:relative;z-index:2;margin:350px'))
    expect(interleaved.root.retainedSource?.reason).toContain('positioned-paint-order')
    expect(interleaved.diagnostics.some(issue => issue.code === 'html-navigation-text-overlap')).toBe(false)
    expect(() => project(interleaved)).toThrow(/guoling-native/)
  } finally { await browser.close() }
})
