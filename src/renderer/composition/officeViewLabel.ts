import type { ComponentInstance } from '../../shared/contracts/component-platform/project'

export function officeViewLabel(instance: ComponentInstance | undefined) {
  const author = instance?.authoring
  if (author?.designView) return '分层设计'
  if (author?.workbook) return 'Excel 工作簿'
  if (author?.officeView) return author.officeView.format === 'docx' ? 'Word 文档' : 'PPT 幻灯片'
}
