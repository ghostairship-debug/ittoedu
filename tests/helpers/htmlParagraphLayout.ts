import { JSDOM } from 'jsdom'
import { expect } from 'vitest'
import type { HtmlParagraphLayout } from '../../src/shared/html/htmlInlineImageStyle'

/** Exercise the saved reader against the test's local HTML. The name of a
 * loop variable in its serialized implementation is not a layout contract. */
export function expectMountedParagraphImage(html: string) {
  const { window } = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true })
  try {
    const image = window.document.querySelector<HTMLImageElement>('p > img')!
    const layout = Reflect.get(image.parentElement!, Symbol.for('flow-bilateral-layout')) as HtmlParagraphLayout
    const resume = layout.pauseForInput()
    expect(image.style.visibility).toBe('hidden')
    resume()
    expect(image.style.visibility).toBe('')
    layout.destroy()
  } finally { window.close() }
}
