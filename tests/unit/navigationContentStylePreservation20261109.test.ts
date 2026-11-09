import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { preserveHtmlOuterStyle } from '../../src/main/workbench/contentApply/application/html'

describe('navigation edits in existing Web content', () => {
  it('keeps fragment styles and resources while retaining the existing outer frame', () => {
    const previous = '<style>.card{display:grid;color:#137f78}</style><section class="card" style="width:640px;height:360px"><p>雨水去哪儿</p></section>'
    const css = '.card{display:grid;color:#137f78}.next{background:#137f78;color:white}'
    const next = '<meta name="author" content="teacher"><link rel="stylesheet" href="lesson.css">'
      + `<style>${css}</style><section class="card" style="width:1px"><p>雨水去哪儿</p><button class="next">进入方案比较</button></section>`
    const result = preserveHtmlOuterStyle(previous, next)
    const { window } = new JSDOM(result), document = window.document, card = document.querySelector('section')!
    expect(document.querySelector('style')?.textContent).toBe(css)
    expect(document.querySelector('meta[name="author"]')?.getAttribute('content')).toBe('teacher')
    expect(document.querySelector('link[rel="stylesheet"]')?.getAttribute('href')).toBe('lesson.css')
    expect(card.getAttribute('style')).toBe('width:640px;height:360px')
    expect(window.getComputedStyle(card).display).toBe('grid')
    expect(window.getComputedStyle(document.querySelector('button')!).backgroundColor).toBe('rgb(19, 127, 120)')
    expect(card.textContent).toBe('雨水去哪儿进入方案比较')
    expect(result).not.toMatch(/<(?:html|head|body)(?:\s|>)/i)
    window.close()
  })
})
