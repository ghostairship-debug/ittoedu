// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectWord, wordFixture } from '../helpers/nativeWordFixture'

const code = 'if (a < b) {\r\n\tlog("甲 & 乙")\r\n\r\n}\n// 下一行\r// 末行'
const lines = ['if (a < b) {', '\tlog("甲 & 乙")', '', '}', '// 下一行', '// 末行']

it('writes one native Word paragraph per source line, keeping tabs, empty lines and CRLF split between runs', async () => {
  const split = code.indexOf('\n')
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', runs: [{ text: code.slice(0, split) }, { text: code.slice(split) }] }] })
  expect(inspectWord(bytes).paragraphs.map(p => p.text)).toEqual(lines)
  const pkg = new OfficePackage(bytes)
  expect(descendants(pkg.xml(pkg.main()), NS.word, 'p')).toHaveLength(6)
})

it('preserves existing Word break and tab objects while editing the next paragraph', async () => {
  const bytes = wordFixture('<w:p><w:r><w:t>if (a &lt; b) {</w:t><w:br/><w:tab/><w:t>log("甲 &amp; 乙")</w:t>'
    + '<w:br/><w:br/><w:t>}</w:t><w:br/><w:t>// 下一行</w:t><w:br/><w:t>// 末行</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>说明</w:t></w:r></w:p>')
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 1, text: '修订说明' }] })
  expect(inspectWord(saved.bytes).paragraphs[1].text).toBe('修订说明')
  const pkg = new OfficePackage(saved.bytes), xml = pkg.xml(pkg.main())
  expect(descendants(xml, NS.word, 'br')).toHaveLength(5)
  expect(descendants(xml, NS.word, 'tab')).toHaveLength(1)
  const run = descendants(xml, NS.word, 'r')[0]
  const reopened = Array.from(run.childNodes).map(element => element.nodeName === 'w:br' ? '\n'
    : element.nodeName === 'w:tab' ? '\t' : element.textContent).join('')
  expect(reopened).toBe(lines.join('\n'))
})
