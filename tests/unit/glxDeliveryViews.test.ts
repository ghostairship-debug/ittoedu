// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('离线切页保留源码中的脚本边界文本和特殊字符，不提前结束读者脚本', async () => {
  const literal = '</ScRiPt ><b>文本</b><!--<script>单\'双"\\行\u2028段\u2029'
  const project = modelToProjectData(createGlxModel({ title: '阅读', files: {
    'index.html': Buffer.from('<button onclick="reader.next()">继续</button>'),
    'words.html': Buffer.from('<textarea>' + literal + '</textarea><script>document.title="原页启动"</script>'),
  } }))
  project.deck.pages.push({ ...project.deck.pages[0], id: 'words', path: 'words.html' })
  project.deck.toc[0].pageIds.push('words')
  const { html } = await compileDelivery(project)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3_000)
  await page.setContent(html)
  const frame = page.frameLocator('section[data-page]:not([hidden]) iframe')
  await frame.getByText('继续').click()
  expect(await frame.locator('textarea').inputValue()).toBe(literal)
  expect(await frame.locator('textarea').evaluate(node => node.ownerDocument.title)).toBe('原页启动')
  expect(await page.locator('body > b').count()).toBe(0)
})
