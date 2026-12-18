import {
  ChevronDown, FilePlus2, Files, FolderOpen, History, LayoutTemplate, Library, Pencil, ShieldCheck,
} from 'lucide-react'
import { useRef, useState } from 'react'
import type { RecentProjectEntry } from '../../shared/ipcTypes'
import type { CourseProjectHealthSummary } from '../../shared/courseProjectHealth'
import { selectActiveCourseProjectDocument, selectHasUnsavedCourseChanges, useEditorStore } from '../store/editorStore'
import { useDismissableDetails } from './useDismissableDetails'
import './courseToolbar.css'

interface TopToolbarProps {
  busy: boolean
  onNew?(): void
  onNewSpatial?(): void
  onNewFlow?(): void
  onNewProgram?(): void
  onOpen(): void
  recentProjects: RecentProjectEntry[]
  onOpenRecent(path: string): void
  healthSummary: CourseProjectHealthSummary | null
  onOpenHealth(): void
  onOpenRecipes?(): void
  onOpenProductivity?(): void
  onOpenMaterials?(): void
}

/** Project commands occupy a single menu in the course toolbar. */
export function TopToolbar({
  busy, onNew, onNewSpatial, onNewFlow, onNewProgram, onOpen, recentProjects, onOpenRecent,
  healthSummary, onOpenHealth, onOpenRecipes, onOpenProductivity, onOpenMaterials,
}: TopToolbarProps) {
  const menu = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(menu)
  const dirty = useEditorStore(selectHasUnsavedCourseChanges)
  const renameProject = useEditorStore(state => state.renameProject)
  const projectTitle = useEditorStore(state => selectActiveCourseProjectDocument(state)?.title ?? '')
  const [editingTitle, setEditingTitle] = useState(false)
  const choose = (action: () => void) => {
    if (menu.current) menu.current.open = false
    action()
  }
  const health = !healthSummary ? '' : healthSummary.total === 0 ? '未发现问题'
    : `${healthSummary.error} 个错误，${healthSummary.warning} 个提醒`

  return <details ref={menu} className="course-project-menu">
    <summary aria-label="课件" title="课件与创作工具">
      课件<ChevronDown size={13} aria-hidden="true" />
      {healthSummary && healthSummary.error > 0 && <span className="course-project-menu__warning" title={health} />}
    </summary>
    <div className="course-project-menu__panel" role="group" aria-label="课件与创作工具">
      {editingTitle ? <input autoFocus aria-label="名称" defaultValue={projectTitle} maxLength={80}
        onFocus={event => event.currentTarget.select()}
        onBlur={event => {
          const title = event.currentTarget.value.trim()
          if (title && title !== projectTitle) renameProject(title)
          setEditingTitle(false)
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') event.currentTarget.value = projectTitle
          if (event.key === 'Escape' || event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }} /> : <button type="button" className="course-project-menu__title" title={projectTitle} aria-label="重命名"
          disabled={busy} onClick={() => setEditingTitle(true)}>
          <strong>{projectTitle || '未命名课件'}{dirty ? ' *' : ''}</strong><Pencil size={14} aria-hidden="true" />
        </button>}
      {onNew && <button type="button" disabled={busy} onClick={() => choose(onNew)}>
        <FilePlus2 size={16} />新建空白工程<small>Ctrl+N</small>
      </button>}
      <button type="button" disabled={busy} onClick={() => choose(onOpen)}>
        <FolderOpen size={16} />打开工程<small>Ctrl+O</small>
      </button>
      {(onNewSpatial || onNewFlow || onNewProgram) && <details name="course-project-section">
        <summary><LayoutTemplate size={16} />更多创作方式<ChevronDown size={14} /></summary>
        {onNewFlow && <button type="button" disabled={busy} data-testid="new-flow-project" onClick={() => choose(onNewFlow)}>编排长文</button>}
        {onNewSpatial && <button type="button" disabled={busy} data-testid="new-spatial-project" onClick={() => choose(onNewSpatial)}>在无限画布上取景</button>}
        {onNewProgram && <button type="button" disabled={busy} data-testid="new-program-project" onClick={() => choose(onNewProgram)}>编写独立网页</button>}
      </details>}
      <details name="course-project-section">
        <summary title="打开最近工程"><History size={16} />最近工程<ChevronDown size={14} /></summary>
        {recentProjects.length === 0 ? <p>还没有最近工程</p> : recentProjects.map(project =>
          <button type="button" disabled={busy} key={project.path} className="course-project-menu__recent"
            title={project.path} onClick={() => choose(() => onOpenRecent(project.path))}>
            <span>{project.name}</span><small>{project.path}</small>
          </button>)}
      </details>
      <hr />
      {onOpenMaterials && <button type="button" disabled={busy} onClick={() => choose(onOpenMaterials)}>
        <Library size={16} />教学材料库
      </button>}
      {onOpenRecipes && <button type="button" disabled={busy} onClick={() => choose(onOpenRecipes)}>
        <LayoutTemplate size={16} />新建配方页
      </button>}
      {onOpenProductivity && <button type="button" disabled={busy} onClick={() => choose(onOpenProductivity)}>
        <Files size={16} />批量编辑与参考页
      </button>}
      <button type="button" disabled={busy} onClick={() => choose(onOpenHealth)}>
        <ShieldCheck size={16} />工程检查{health && <small className={healthSummary?.error ? 'is-error' : undefined}>{health}</small>}
      </button>
    </div>
  </details>
}
