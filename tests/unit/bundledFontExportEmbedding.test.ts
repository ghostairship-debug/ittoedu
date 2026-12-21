// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { lessonFont } from '../fixtures/projectFontDelivery'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('serves a declared variable face after a dynamic text change and leaves unreferenced font files private', async () => {
  const html = '<style>@font-face{font-family:Lesson;src:url(./latin.woff2) format("woff2");'
    + 'font-weight:100 900;unicode-range:U+0000-007F}button{font:700 24px Lesson}</style>'
    + '<button onclick="this.textContent=\'After\'">Before</button>'
  const unused = Buffer.from('another author font')
  const project = modelToProjectData(createGlxModel({ title: 'Explicit font', files: {
    'index.html': Buffer.from(html), 'latin.woff2': await lessonFont(), 'private.woff2': unused,
  } }))
  const reader = await compileDelivery(project)
  expect(reader.diagnostics).toEqual([])
  expect(reader.html).toContain('data:font/woff2;base64,')
  expect(reader.html).not.toContain(unused.toString('base64'))
  const page = await (await htmlGlxFixture(html)).offline(project)
  await page.getByRole('button').click()
  expect(await page.getByRole('button').evaluate(async element => {
    const text = element.textContent!
    const fonts = await document.fonts.load('700 24px Lesson', text)
    return { text, font: getComputedStyle(element).fontFamily, face: fonts.map(f => [f.status, f.weight, f.unicodeRange]) }
  })).toEqual({ text: 'After', font: 'Lesson', face: [['loaded', '100 900', 'U+0-7F']] })
})

it('preserves an embedded font URL and avoids introducing fonts into unrelated pages', async () => {
  const url = 'data:font/woff2;base64,' + (await lessonFont()).toString('base64')
  const reader = await compileDelivery('<style>@font-face{font-family:Example;src:url("' + url + '")}</style>')
  expect(reader.html).toContain(url)
  const plain = await compileDelivery('<p style="font-family:system-ui">正文</p>')
  expect(plain.html).not.toMatch(/@font-face|data:font/)
})
