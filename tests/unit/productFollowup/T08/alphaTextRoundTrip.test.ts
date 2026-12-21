// @vitest-environment node
import { expect, it } from 'vitest'
import { compileHtml } from '../../../../src/core/delivery/html'
import { readHtmlDocumentText } from '../../../../src/shared/document/htmlText'
import { renderDocumentText } from '../../../../src/shared/document/render'
import { programSession } from '../../../helpers/glxProgramSession'
import { launchTestChromium } from '../../../helpers/launchTestChromium'

it('preserves half-transparent HTML text through import, GLX reopen and reader rendering', async () => {
  const parsed = readHtmlDocumentText([{ kind: 'element', tagName: 'span', attributes: { style: 'color:rgba(18,52,86,0.5)' }, children: [{ kind: 'text', text: '半透明正文' }] }],
    { createFormulaId: () => 'formula' })
  const html = '<!doctype html><html><body><p>' + renderDocumentText(parsed) + '</p></body></html>'
  const h = await programSession({ 'index.html': html })
  const saved = await h.save()
  const source = saved.files['index.html']
  if (typeof source !== 'string') throw new Error('Missing HTML source')
  const reader = await compileHtml(source, 'index.html')
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    for (const document of [source, reader]) {
      await page.setContent(document)
      const runs = await page.locator('p span').evaluateAll(nodes => nodes.map(node =>
        ({ text: node.textContent, color: getComputedStyle(node).color })))
      expect(runs).toEqual([{ text: '半透明正文', color: 'rgba(18, 52, 86, 0.5)' }])
    }
  } finally { await browser.close() }
})
