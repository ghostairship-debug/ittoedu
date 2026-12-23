// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { previewNavigation } from '../../../src/core/delivery/navigation'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { checkGlxPaths, pathEvidence, type GlxTrailStep } from '../../../src/renderer/glx/glxPathCheck'
import { htmlGlxFixture } from '../../helpers/htmlGlxFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('uses trusted preview input to separate a keyboard-only step from the same route with touch support', async () => {
  const f = await htmlGlxFixture('')
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  for (const dual of [false, true]) {
    const source = '<script>document.addEventListener("keydown", e => { if (e.key === "Enter") reader.go("page-2") })</script>' +
      (dual ? '<button id="answer" onclick="reader.go(\'page-2\')">查看答案</button>' : '<p id="answer">按回车查看答案</p>')
    const draft = await f.workflow({ slides: [source, '<h1>答案</h1>'] })
    const project = modelToProjectData(draft.model)
    const page = await browser.newPage({ hasTouch: true })
    await page.context().setOffline(true)
    await page.setContent('<script>' + previewNavigation(project, 'start') +
      'const trail = []; addEventListener("message", ({data}) => { if (data.type === "glx.navigate")' +
      ' trail.push({...data, from:"start", to:data.pageId}); if (data === "flush") postMessage({trail}, "*") });</script>' + source)
    await page.keyboard.press('Enter')
    await page.locator('#answer').tap()
    // Flush the bridge queue, also when the tap did not cause a navigation.
    const trail = await page.evaluate(() => new Promise<GlxTrailStep[]>(resolve => {
      window.addEventListener('message', event => {
        if (event.data.trail) resolve(event.data.trail)
      })
      window.postMessage('flush', '*')
    }))
    expect(trail.map(t => t.input)).toEqual(dual ? ['keyboard', 'touch'] : ['keyboard'])
    const report = checkGlxPaths(project, pathEvidence(project), 'start', 'page-2', trail)
    expect(report.keyboardOnly.size).toBe(dual ? 0 : 1)
    expect(report.successful.size).toBe(dual ? 1 : 0)
    expect(report.issues).toHaveLength(dual ? 0 : 1)
    if (!dual) expect(report.issues[0]).toMatchObject({ pageId: 'start', edgeId: expect.any(String), detail: expect.stringMatching(/必经操作/) })
    await page.close()
  }
}, 30000)
