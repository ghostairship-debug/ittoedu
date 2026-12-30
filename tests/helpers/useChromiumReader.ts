import { onTestFinished, vi } from 'vitest'
import * as reader from '../../src/main/workbench/delivery/GlxReaderCheck'
import { launchTestChromium } from './launchTestChromium'

export async function useChromiumReader() {
  const browser = await launchTestChromium()
  const frame = await browser.newPage()
  const check = vi.spyOn(reader, 'withGlxReaderWindow').mockImplementation(async (html, _, script, use) => {
    await frame.setContent(html)
    return use(null!, await frame.evaluate(script), [])
  })
  onTestFinished(async () => { check.mockRestore(); await browser.close() })
}
