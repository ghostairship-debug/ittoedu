// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'

async function pack(text: string, siblingFiles?: Map<string, Uint8Array>) {
  const closure = extractHtmlResources({ html: text, siblingFiles })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure }, [], { readerProfile: 'uncompressed' })
  return new TextDecoder().decode(bytes)
}

it.each([false, true])('keeps each classic script URL and parser order when reopened offline (with defer: %s)', async withDefer => {
  const script = `"use strict"
    var strictMode = (function () { return this === undefined })()
    var active = document.currentScript
    var url = new URL(document.currentScript.src)
    results.push([active.id, url.pathname, url.searchParams.get("class"), url.hash, strictMode, active.src === url.href])`
  const html = '<script>var results = []</script>'
    + '<script id="plain" src="./scripts/lesson.js?v=1&amp;class=A%2BB#first"></script>'
    + (withDefer ? '<script defer id="later" src="scripts/lesson.js?class=C#second"></script>' : '')
    + '<script>results.push(strictMode ? "following" : "sloppy")</script>'
  const packed = await pack(html, new Map([['scripts/lesson.js', Buffer.from(script)]]))
  const reopened = await pack(packed)
  const { window } = new JSDOM(reopened, { url: 'file:///offline/lesson.html', runScripts: 'dangerously', resources: 'usable' })
  try {
    await new Promise<void>(resolve => window.addEventListener('load', () => resolve()))
    expect(window.results).toEqual([
      ['plain', '/scripts/lesson.js', 'A+B', '#first', true, true],
      'following',
      ...(withDefer ? [['later', '/scripts/lesson.js', 'C', '#second', true, true]] : []),
    ])
  } finally { window.close() }
})

it('keeps the authored src for a shared classic helper before and after re-export', async () => {
  const helper = `var results = []
    function record() {
      const script = document.currentScript
      const url = new URL(script.src)
      results.push([script.getAttribute('id'), script.getAttribute('SRC'), url.searchParams.get('class'), url.hash])
    }`
  const html = '<script src="helper.js"></script>'
    + '<script id="plain" src="./scripts/lesson.js?v=1&amp;class=A%2BB#first"></script>'
    + '<script defer id="later" src="scripts/lesson.js?class=C#second"></script>'
  const packed = await pack(html, new Map([
    ['helper.js', Buffer.from(helper)],
    ['scripts/lesson.js', Buffer.from('record()')],
  ]))
  for (const text of [packed, await pack(packed)]) {
    const { window } = new JSDOM(text, { url: 'file:///offline/lesson.html', runScripts: 'dangerously', resources: 'usable' })
    try {
      await new Promise<void>(resolve => window.addEventListener('load', () => resolve()))
      expect(window.results).toEqual([
        ['plain', './scripts/lesson.js?v=1&class=A%2BB#first', 'A+B', '#first'],
        ['later', 'scripts/lesson.js?class=C#second', 'C', '#second'],
      ])
    } finally { window.close() }
  }
})
