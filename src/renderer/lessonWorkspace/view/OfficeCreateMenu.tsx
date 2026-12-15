import { ChevronDown, FileCode2, FileInput, FilePlus2, FileText, Layers, Plus, Presentation, Table2, Text } from 'lucide-react'
import { useRef, useState } from 'react'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { sections } from '../../workbench/studio/studioSections'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { useWorkbenchSurface } from './WorkbenchSurface'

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

/** Shared by the home, studio and document views through the window header. */
export function WorkspaceCreateMenu({ props, layout, pickPptx }: {
  props: LessonWorkspaceViewProps
  layout: WorkbenchLayoutController
  pickPptx?(): void
}) {
  const { state, actions, tabs } = props
  const surface = useWorkbenchSurface()
  const menu = useRef<HTMLDetailsElement>(null)
  const [name, setName] = useState('')
  useDismissableDetails(menu)
  const close = () => { if (menu.current) menu.current.open = false }
  const create = (action: () => Promise<void | boolean>) => {
    close()
    void actions.run(async () => {
      if (await action() === false) return
      setName('')
      if (surface) surface.showDocument()
      else { layout.setContentClosed(false); actions.setMobilePane('workbench') }
    })
  }
  const filename = name.trim() || undefined
  const busy = state.busy || state.importingCourse
  return <details ref={menu} name="workspace-window-menu" className="lesson-new-tab lesson-workspace-more workspace-studio-menu">
    <summary aria-label="新建标签页" title="新建文件、导入内容或打开创作工具">
      <Plus size={19} aria-hidden="true" />
    </summary>
    <div className="lesson-new-tab-popover">
      <div className="workspace-new-files" role="group" aria-label="新建文件">
        <p className="lesson-eyebrow">新建文件</p>
        <button type="button" disabled={busy} onClick={() => create(actions.newCourse)}>
          <Layers size={16} aria-hidden="true" />新建 果铃工程
        </button>
        <label>文档名
          <input value={name} onChange={event => setName(event.target.value)} placeholder="未命名文档" />
        </label>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createMarkdown(filename))}>
          <FileText size={16} aria-hidden="true" />新建 MD 文档
        </button>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createText(filename))}>
          <Text size={16} aria-hidden="true" />新建 TXT 文档
        </button>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createHtml(filename))}>
          <FileCode2 size={16} aria-hidden="true" />新建 HTML 网页
        </button>
        <OfficeCreateButtons busy={busy} onCreate={format => create(() => actions.createOffice(format, filename))} />
      </div>
      <div className="workspace-new-tools">
        <div className="workspace-studio-menu__panel" role="group" aria-label="可用创作工具">
          <p className="lesson-eyebrow">打开创作工具</p>
          {sections.map(([id, label, Icon]) => <button key={id} type="button" disabled={!window.desktopAPI?.execution || !surface}
            onClick={() => { close(); surface?.openStudio(id) }}><Icon size={16} aria-hidden="true" />{label}</button>)}
        </div>
        {(pickPptx || props.onImportFlow || props.onImportHtml) && <p className="lesson-eyebrow">导入内容</p>}
        {pickPptx && <button type="button" disabled={busy} onClick={() => { close(); pickPptx() }}>
          <Presentation size={16} aria-hidden="true" />PowerPoint 演示
        </button>}
        {props.onImportFlow && <button type="button" disabled={busy} onClick={() => { close(); props.onImportFlow?.() }}>
          <FileInput size={16} aria-hidden="true" />Word、MD、TXT → Flow
        </button>}
        {props.onImportHtml && <button type="button" disabled={busy} onClick={() => { close(); props.onImportHtml?.() }}>
          <FileCode2 size={16} aria-hidden="true" />HTML 页面
        </button>}
      </div>
    </div>
  </details>
}
