import type { OfficeContentRequest, OfficeFormat } from '../../../shared/workbench/officeFiles'

export function blankOfficeContent(format: OfficeFormat): Extract<OfficeContentRequest, { operation: 'create' }> {
  switch (format) {
    case 'docx': return { format, operation: 'create', blocks: [{ type: 'paragraph', text: '' }] }
    case 'xlsx': return { format, operation: 'create', sheets: [{ name: 'Sheet1', rows: [] }] }
    case 'pptx': return { format, operation: 'create', slides: [{ title: '' }] }
  }
}
