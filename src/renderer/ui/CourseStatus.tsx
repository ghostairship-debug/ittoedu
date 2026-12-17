import { RECOMMENDED_PROJECT_SCENES, RECOMMENDED_SCENE_NODES } from '../../shared/constants'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'
import { componentSurface, componentSurfaces, type ComponentInstance } from '../../shared/contracts/component-platform/project'
import { useRuntimeAuthorSpots } from '../composition/runtime/runtimeLightEditCommands'
import { officeViewLabel } from '../composition/officeViewLabel'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import { selectionMatchesSpot } from '../documents/interactionSelection'
import type { EditingScope } from '../store/editorStore'
import { resolveWorkspaceRoute } from './workspaces/WorkspaceRouteContext'

type StatusView = Pick<CourseV10ViewState, 'project' | 'rootInstanceId' | 'surfaceId' | 'activeDocumentId'
  | 'interactionSelection' | 'selectedInstanceId' | 'selectedInstanceIds'>

function objectSelection(view: StatusView) {
  if (view.selectedInstanceIds.length > 1) return `已选 ${view.selectedInstanceIds.length} 个图层`
  const project = view.project, item = project?.instances[view.selectedInstanceId ?? '']
  if (!item || !project) return
  const office = officeViewLabel(item)
  if (office) return '已选：' + (item.name || office) + ' · ' + office
  const data = item.data && typeof item.data === 'object' && !Array.isArray(item.data) ? item.data : {}
  const name = typeof data.name === 'string' ? data.name : typeof data.text === 'string' ? data.text.slice(0, 60)
    : project.definitions[item.definitionId]?.title ?? item.id
  return name ? `已选：${name}` : undefined
}

const compact = { minWidth: 0, maxWidth: '25%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } as const
function StatusLabels({ title, count, selected, large }: { title: string; count: string; selected: string; large: boolean }) {
  return <>
    <span title={title} style={compact}>{title}</span><span>·</span><span>{count}</span>
    {large && <><span>·</span>
      <span className="status-bar__warning" title="大型 果铃工程建议使用网页包导出，以减少启动和内存压力">
        大型 果铃工程 · 建议网页包
      </span>
    </>}
    <span>·</span><span title={selected} style={compact}>{selected}</span>
  </>
}

// Only a program root follows live fields. Their number describes this frame,
// never the number of independent components or the project's page count.
function ProgramStatus({ view, root, large }: { view: StatusView; root: ComponentInstance; large: boolean }) {
  const spots = useRuntimeAuthorSpots(view.activeDocumentId, root.id)
  const count = ['1 个程序']
  if (root.childIds?.length) count.push(`${root.childIds.length} 个子组件`)
  if (spots.length) count.push(`当前画面 ${spots.length} 处内容`)
  const target = view.interactionSelection
  let selected = objectSelection(view) ?? '未选择内容'
  if (target?.kind === 'author-field') {
    const spot = spots.find(value => selectionMatchesSpot(target, value))
    const label = spot?.displayText ?? (spot?.kind === 'text' && typeof spot.initialValue === 'string' ? spot.initialValue : '')
    const preview = label.replace(/\s+/gu, ' ').trim()
    const graphic = authorInlineGraphic(target.field)
    selected = (graphic ? `已选 ${graphic} 图形` : target.field.kind === 'image' ? '已选图片' : '已选文字') + (preview ? `「${preview}」` : '')
  } else if (target?.kind === 'author-fields') {
    selected = `已选 ${target.fields.length} 处内容`
  } else if (view.selectedInstanceId === root.id && view.selectedInstanceIds.length === 1) {
    selected = '已选整个程序'
  }
  return <StatusLabels title={root.name ?? view.project!.title} count={count.join(' · ')} selected={selected} large={large} />
}

export function CourseStatus({ view, scope }: { view: StatusView; scope: EditingScope }) {
  const project = view.project
  const global = scope === 'global'
  const manySlides = Boolean(project && componentSurfaces(project).filter(surface => surface.kind === 'slide').length > RECOMMENDED_PROJECT_SCENES)
  const route = resolveWorkspaceRoute(view)
  if (!global && project && route.kind === 'program') {
    const root = project.instances[route.rootInstanceId]
    return <ProgramStatus view={view} root={root} large={manySlides || (root.childIds?.length ?? 0) > RECOMMENDED_SCENE_NODES} />
  }
  const scene = project && view.surfaceId ? componentSurface(project, view.surfaceId) : undefined
  const count = global && project ? project.global.underlay.length + project.global.overlay.length : scene?.childIds.length ?? 0
  return <StatusLabels title={global ? '全局层' : scene?.title ?? '未打开课程'}
    count={global ? `${count} 个全局元素` : `${count} 个节点`}
    selected={objectSelection(view) ?? (global ? '未选择全局元素' : '未选择节点')}
    large={manySlides || count > RECOMMENDED_SCENE_NODES} />
}
