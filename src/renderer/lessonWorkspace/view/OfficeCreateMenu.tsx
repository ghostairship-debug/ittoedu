import { ChevronDown, FilePlus2, FileText, Presentation, Table2 } from 'lucide-react'
import { useRef } from 'react'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'
import { useDismissableDetails } from '../../ui/useDismissableDetails'

const options = [
  { format: 'docx', title: 'Word 文档', Icon: FileText },
  { format: 'xlsx', title: 'Excel 工作簿', Icon: Table2 },
  { format: 'pptx', title: 'PowerPoint 演示', Icon: Presentation },
] as const

interface OfficeActions {
  busy: boolean
  onCreate(format: OfficeFormat): void
}

export function OfficeCreateButtons({ busy, onCreate }: OfficeActions) {
  return <div className="office-new-actions" role="group" aria-label="Office 文档类型">
    {options.map(({ format, title, Icon }) => <button key={format} type="button" disabled={busy}
      aria-label={`新建 ${title}（${format.toUpperCase()}）`} data-format={format} onClick={() => onCreate(format)}>
      <Icon size={16} aria-hidden="true" />{title}<small>{format.toUpperCase()}</small>
    </button>)}
  </div>
}

export function OfficeCreateMenu({ busy, onCreate }: OfficeActions) {
  const ref = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(ref)
  return <details ref={ref} className="office-new-menu">
    <summary aria-disabled={busy} onClick={event => { if (busy) event.preventDefault() }}>
      <FilePlus2 size={17} aria-hidden="true" />新建 Office<ChevronDown size={12} aria-hidden="true" />
    </summary>
    <OfficeCreateButtons busy={busy} onCreate={format => {
      if (ref.current) ref.current.open = false
      onCreate(format)
    }} />
  </details>
}
