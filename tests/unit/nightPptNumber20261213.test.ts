import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { textComponentDataSchema } from '../../src/components/text/data'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { createCourseFromPptx, pptxCourseArchive } from '../../src/renderer/project/pptxCourseCreation'
import { parsePptxImport } from '../../src/renderer/project/pptxImport'
import { pptxImportFixture } from '../fixtures/pptxImport'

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
  const course = await createCourseFromPptx(source, '练习')
  const { project } = openCourseProjectV10Archive(pptxCourseArchive(course))
  const textId = project.instances[project.rootIds[0]].childIds![0]
  const { content } = textComponentDataSchema.parse(project.instances[textId].data)
  expect(content.inlines.map(run => run.type === 'text' ? run.text : '').join(''))
    .toBe('练习\n1. 甲\nA) 选项一\nB) 选项二\n2. 乙\nA) 选项三\n• 提示\n1. 新题')
})

it('continues repeated or omitted starts and preserves run positions across changes of scheme and start', async () => {
  const roman = '<a:buAutoNum type="romanLcParenBoth" startAt="4"/>'
  const draft = await parsePptxImport(deck([
    paragraph('标题😀'), paragraph('甲', roman), paragraph('乙', roman),
    paragraph('丙', '<a:buAutoNum type="romanLcParenBoth"/>'),
    paragraph('丁', '<a:buAutoNum type="romanLcParenBoth" startAt="9"/>'),
    paragraph('戊', '<a:buAutoNum type="alphaUcPeriod"/>'),
    paragraph('己', '<a:buAutoNum type="circleNumDbPlain"/>'),
  ]))
  const item = draft.slides[0].items[0]
  if (item.kind !== 'native' || item.content.nativeType !== 'text') throw Error('editable text expected')
  const { text, runs } = item.content.data
  expect(text).toBe('标题😀\n(iv) 甲\n(v) 乙\n(vi) 丙\n(ix) 丁\nA. 戊\n① 己')
  expect(runs.map(run => Array.from(text).slice(run.start, run.end).join(''))).toEqual(['标题😀', '甲', '乙', '丙', '丁', '戊', '己'])
})
