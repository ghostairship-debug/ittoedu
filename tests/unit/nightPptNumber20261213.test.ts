// @vitest-environment jsdom
import { parse, formatDrawingAutoNumber } from '@web-ppt/core'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { pptxGlx } from '../helpers/pptxGlx'
import { prepareLocalPreview } from '../../src/renderer/documentFiles/office/pptxLocalPreview'
import { pptxImportFixture } from '../fixtures/pptxImport'

async function read(source: Uint8Array) {
  const presentation = await parse(await pptxGlx(source), { edit: true })
  try {
    prepareLocalPreview(presentation, formatDrawingAutoNumber)
    const first = presentation.slides[0].elements[0]
    if (!('text' in first) || !first.text) throw new Error('editable text expected')
    const p = first.text.paragraphs
    return { text: p.map(item => (item.bullet ? item.bullet + ' ' : '') + item.runs.map(r => r.text).join('')).join('\n'),
      runs: p.flatMap(item => item.runs.map(run => run.text)) }
  } finally { presentation.dispose?.() }
}

function deck(paragraphs: string[], listStyle = '') {
  const files = unzipSync(pptxImportFixture()), part = 'ppt/slides/slide1.xml'
  files[part] = strToU8(strFromU8(files[part]).replace(/<a:lstStyle\/><a:p>.*?<\/a:p>/,
    '<a:lstStyle>' + listStyle + '</a:lstStyle>' + paragraphs.join('')))
  return zipSync(files)
}

function paragraph(text: string, marker = '', level = 0) {
  return '<a:p><a:pPr lvl="' + level + '">' + marker + '</a:pPr><a:r><a:rPr sz="1200"/><a:t>' + text + '</a:t></a:r></a:p>'
}

it('counts only list items, resumes the outer level and restarts subitems in editable GLX text', async () => {
  const number = '<a:buAutoNum type="arabicPeriod" startAt="1"/>'
  const source = deck([
    paragraph('练习'), paragraph('甲', number), paragraph('选项一', '', 1), paragraph('选项二', '', 1),
    paragraph('乙', number), paragraph('选项三', '', 1), paragraph('提示', '<a:buChar char="•"/>'),
    paragraph('新题', number),
  ], '<a:lvl2pPr><a:buAutoNum type="alphaUcParenR"/></a:lvl2pPr>')

  expect((await read(source)).text)
    .toBe('练习\n1. 甲\nA) 选项一\nB) 选项二\n2. 乙\nA) 选项三\n• 提示\n1. 新题')
})

it('continues repeated or omitted starts and preserves run positions across changes of scheme and start', async () => {
  const roman = '<a:buAutoNum type="romanLcParenBoth" startAt="4"/>'
  const { text, runs } = await read(deck([
    paragraph('标题😀'), paragraph('甲', roman), paragraph('乙', roman),
    paragraph('丙', '<a:buAutoNum type="romanLcParenBoth"/>'),
    paragraph('丁', '<a:buAutoNum type="romanLcParenBoth" startAt="9"/>'),
    paragraph('戊', '<a:buAutoNum type="alphaUcPeriod"/>'),
    paragraph('己', '<a:buAutoNum type="circleNumDbPlain"/>'),
  ]))

  expect(text).toBe('标题😀\n(iv) 甲\n(v) 乙\n(vi) 丙\n(ix) 丁\nA. 戊\n① 己')
  expect(runs).toEqual(['标题😀', '甲', '乙', '丙', '丁', '戊', '己'])
})
