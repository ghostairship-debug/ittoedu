import { componentContainers } from '../../shared/contracts/component-platform/project'
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  Info,
  LocateFixed,
  X,
} from 'lucide-react'
import { useMemo } from 'react'
import { FitRow } from './FitRow'
import { collectComponentProjectHealth } from '../../core/components/componentProjectHealth'
import {
  summarizeCourseProjectHealth,
  type ComponentProjectHealthFinding,
} from '../../shared/componentProjectHealth'
import { resolveCourseProjectHealthRoute, selectCourseProjectDiagnosticRoute } from '../diagnostics/projectHealthNavigation'
import {
  selectActiveCourseProjectDocument,
  selectActiveCourseResources,
  useEditorStore,
} from '../store/editorStore'

export interface ProjectHealthPanelProps {
  open: boolean
  diagnostics?: readonly ComponentProjectHealthFinding[]
  onClose(): void
  onExportDiagnostics?(): void
}

const severityLabel = {
  error: '错误',
  warning: '提醒',
  info: '建议',
} as const

const severityOrder = ['error', 'warning', 'info'] as const

function SeverityIcon({ severity }: { severity: 'error' | 'warning' | 'info' }) {
  if (severity === 'error') return <CircleAlert size={17} aria-hidden="true" />
  if (severity === 'warning') return <AlertTriangle size={17} aria-hidden="true" />
  return <Info size={17} aria-hidden="true" />
}

export function ProjectHealthPanel({
  open,
  diagnostics,
  onClose,
  onExportDiagnostics,
}: ProjectHealthPanelProps) {
  if (!open) return null

  return (
    <OpenProjectHealthPanel
      diagnostics={diagnostics}
      onClose={onClose}
      onExportDiagnostics={onExportDiagnostics}
    />
  )
}

function OpenProjectHealthPanel({
  diagnostics: capturedDiagnostics,
  onClose,
  onExportDiagnostics,
}: Omit<ProjectHealthPanelProps, 'open'>) {
  const courseProject = useEditorStore(selectActiveCourseProjectDocument)
  const resources = useEditorStore(selectActiveCourseResources)
  const diagnostics = useMemo(
    () => capturedDiagnostics ?? (courseProject
      ? collectComponentProjectHealth(courseProject, resources)
      : []),
    [capturedDiagnostics, resources, courseProject],
  )
  const summary = useMemo(
    () => summarizeCourseProjectHealth(diagnostics),
    [diagnostics],
  )
  const grouped = useMemo(
    () => severityOrder.flatMap((severity) => {
      const groups = new Map<string, ComponentProjectHealthFinding[]>()
      for (const item of diagnostics.filter(item => item.severity === severity)) {
        const route = courseProject ? resolveCourseProjectHealthRoute(courseProject, item) : null
        const surface = route?.available && route.surfaceId
          ? (courseProject == null ? undefined : componentContainers(courseProject).find(surface => surface.id === route.surfaceId))
          : undefined
        const label = surface
          ? `${surface.kind === 'slide' ? '演示页' : surface.kind === 'flow' ? '流式布局' : '无限画布'} · ${surface.title}`
          : route?.available && route.rootInstanceId && courseProject
            ? `作品 · ${courseProject.instances[route.rootInstanceId]?.name ?? courseProject.title}`
          : '整课与资源'
        groups.set(label, [...(groups.get(label) ?? []), item])
      }
      return [...groups].map(([label, items]) => ({ severity, label, items }))
    }),
    [diagnostics, courseProject],
  )

  const locate = (diagnostic: ComponentProjectHealthFinding) => {
    const store = useEditorStore.getState()
    const current = selectActiveCourseProjectDocument(store)
    if (!current) return
    const route = resolveCourseProjectHealthRoute(current, diagnostic)
    if (!route.available) { store.setStatus(route.reason); return }
    void store.navigateCourseView(() => {
      selectCourseProjectDiagnosticRoute(store.courseKernel, route, store.setEditingScope)
      store.setActiveTab(route.tab)
      store.setStatus(`已定位：${diagnostic.message}`)
      onClose()
    })
  }

  return (
    <div className="modal-backdrop project-health-backdrop" role="presentation">
      <section
        className="project-health-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-health-title"
      >
        <header className="project-health-panel__header">
          <div>
            <h2 id="project-health-title">工程检查</h2>
            <p>检查引用、交付配置，以及可确定比较的公式、答案、图表数值和来源；不会修改工程。普通自然语言的正确性仍需教师复核。</p>
          </div>
          <button type="button" aria-label="关闭工程检查" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <FitRow className="project-health-summary" aria-label="工程检查摘要">
          <span className="is-error"><CircleAlert size={15} />{summary.error} 个错误</span>
          <span className="is-warning"><AlertTriangle size={15} />{summary.warning} 个提醒</span>
          <span className="is-info"><Info size={15} />{summary.info} 个建议</span>
        </FitRow>

        <div className="project-health-panel__body">
          {diagnostics.length === 0 ? (
            <div className="project-health-empty">
              <CheckCircle2 size={34} />
              <strong>未发现工程问题</strong>
              <span>当前引用关系和交付配置完整。</span>
            </div>
          ) : (
            grouped.map((group) => (
              <section key={`${group.severity}:${group.label}`}>
              <h3>{severityLabel[group.severity]} · {group.label}</h3>
              <ol
                className="project-health-list"
                aria-label={`${severityLabel[group.severity]} · ${group.label}`}
              >
                {group.items.map((diagnostic, index) => (
                  <li
                    key={`${diagnostic.code}:${diagnostic.path.join('.')}:${index}`}
                    className={`project-health-issue is-${diagnostic.severity}`}
                  >
                    <SeverityIcon severity={diagnostic.severity} />
                    <span className="project-health-issue__content">
                      <strong>{severityLabel[diagnostic.severity]}</strong>
                      <span>{diagnostic.message}</span>
                      {diagnostic.evidence && <small>依据：{diagnostic.evidence}</small>}
                      {diagnostic.suggestion && <small>建议：{diagnostic.suggestion}</small>}
                      <small>{diagnostic.code}</small>
                    </span>
                    <button type="button" onClick={() => locate(diagnostic)}>
                      <LocateFixed size={14} />定位
                    </button>
                  </li>
                ))}
              </ol>
              </section>
            ))
          )}
        </div>

        <footer className="project-health-panel__footer">
          <span>{summary.canExport ? '没有阻断导出的错误。' : '请先处理错误，再导出成品。'}</span>
          <div className="project-health-panel__footer-actions">
            {onExportDiagnostics && (
              <button type="button" className="secondary-button" onClick={onExportDiagnostics}>
                导出诊断报告
              </button>
            )}
            <button type="button" className="secondary-button" onClick={onClose}>关闭</button>
          </div>
        </footer>
      </section>
    </div>
  )
}
