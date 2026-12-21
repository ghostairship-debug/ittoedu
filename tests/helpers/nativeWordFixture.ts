import { strToU8, zipSync } from 'fflate'
import { NS } from '../../src/main/workbench/office/officePackage'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OMML_NAMESPACE } from '../../src/shared/document/omml'

export function inspectWord(bytes: Uint8Array) {
  const doc = inspectOfficeContent(bytes, 'docx')
  if (doc.format !== 'docx') throw new Error('Expected Word')
  return doc
}

export function wordFixture(body: string, numbering?: string) {
  return zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="main" Type="${NS.officeRelationship}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${NS.word}" xmlns:m="${OMML_NAMESPACE}"><w:body>${body}</w:body></w:document>`),
    ...(numbering ? {
      'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="list" Type="${NS.officeRelationship}/numbering" Target="numbering.xml"/></Relationships>`),
      'word/numbering.xml': strToU8(`<w:numbering xmlns:w="${NS.word}">${numbering}</w:numbering>`),
    } : {}),
  })
}

export function independentWordLists(layout: 'full' | 'short' = 'full') {
  const item = (numId: number, text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const body = layout === 'short' ? item(1, '甲') + item(1, '乙') + item(3, '独立')
    : item(1, '第七题') + item(1, '第八题') + item(2, '重新开始')
    + '<w:tbl><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc></w:tr>'
    + '<w:tr><w:tc><w:p><w:r><w:t>0</w:t></w:r></w:p><w:p><w:r><w:t>-2.50</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + item(3, '从零计数')
  return wordFixture(body,
    '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>'
    + [7, 1, 0].map((start, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join(''))
}
