import type { TextRun, TextRunStyle } from '../../../shared/contracts/native-v1'
import { flowRichTextSegments } from '../../../shared/flowRichTextSegments'
import { outputXmlText } from '../xmlText'

/** A literal CR in w:t becomes another newline when the XML is read back. */
export function wordRunTextXml(text: string): string {
  return text.split(/(\r\n?|\n|\t)/).map((part, index) => {
    if (index % 2) return part === '\t' ? '<w:tab/>' : '<w:br/>'
    const preserve = /^\s|\s$|\s{2}/.test(part) ? ' xml:space="preserve"' : ''
    return `<w:t${preserve}>${outputXmlText(part)}</w:t>`
  }).join('')
}

/** Text runs use character positions in the entire box, including line endings. */
export function wordTextBoxParagraphs(
  text: string, options: TextRunStyle & { runs?: readonly TextRun[] }, alignment: string,
  render: (text: string, style: TextRunStyle) => string,
): string {
  const { fontFamily, fontSize, color, bold, italic } = options
  const paragraphs = ['']
  let afterCR = false
  for (const segment of flowRichTextSegments(text, options.runs)) {
    // A formatting boundary can fall between CR and LF.
    const value = afterCR ? segment.text.replace(/^\n/, '') : segment.text
    afterCR = segment.text.endsWith('\r')
    const style = { fontFamily, fontSize, color, bold, italic, ...segment.style }
    value.split(/\r\n?|\n/).forEach((line, index) => {
      if (index) paragraphs.push('')
      if (line) paragraphs[paragraphs.length - 1] += render(line, style)
    })
  }
  const properties = alignment ? `<w:pPr>${alignment}</w:pPr>` : ''
  return paragraphs.map(runs => `<w:p>${properties}${runs}</w:p>`).join('')
}
