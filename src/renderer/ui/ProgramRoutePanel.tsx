import { ListOrdered } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ProgramStructureEditors } from './ProgramStructureEditors'
import type { VisibleComponentAuthorHit } from '../components/componentAuthorHit'
import { changeProgramRoute, focusProgramSource, programRouteSources, type ProgramRouteSource } from '../course/programRouteCommands'
import { programCellReadings } from '../course/programCellReadings'
import { useEditorStore } from '../store/editorStore'
import { proEditorRailController } from './proEditorRailController'
import { ProgramCanvasMove } from './ProgramCanvasMove'

const listAddress = (source: ProgramRouteSource) => JSON.stringify([source.instanceId, source.module?.path, source.list?.key])

export function ProgramRouteShortcut({ collapsed }: { collapsed?: boolean }) {
  const view = useEditorStore(state => state.courseView)
  const sources = useMemo(() => programRouteSources(view), [view.editingProject, view.surfaceId, view.rootInstanceId])
  const [pick, setPick] = useState<VisibleComponentAuthorHit>()
  useEffect(() => {
    setPick(undefined)
    const pointer = (event: Event) => {
      const detail = (event as CustomEvent<VisibleComponentAuthorHit | null>).detail
      setPick(detail?.canvasRow ? detail : undefined)
    }
    window.addEventListener('program-canvas-pick', pointer)
    return () => window.removeEventListener('program-canvas-pick', pointer)
  }, [view.activeDocumentId, view.rootInstanceId, view.surfaceId, view.activeStateId, view.snapshot?.epoch, view.snapshot?.revision])
  if (!sources.length) return null
  const hit = pick?.canvasRow
  const source = hit && sources.find(item => item.instanceId === pick.instanceId && item.module?.path === hit.path &&
    item.module.text === hit.moduleText && item.list?.key === hit.group)
  const row = source?.list?.rows.find(item => item.id === hit?.id)
  const hasPages = sources.some(source => source.routes)
  return <>
    {row && source && !source.locked && hit?.box && pick.canvasRoot &&
      <ProgramCanvasMove source={source} row={row} box={hit.box} root={pick.canvasRoot} />}
    {!collapsed && <button className="bottom-scene-card__child bottom-scene-card__location-picker program-route__shortcut" type="button"
    aria-label={hasPages ? '管理程序页序与交互' : '管理程序数据列表'} aria-controls="embedded-editor-structure"
    title={row ? '编辑数据「' + row.title + '」' : hasPages ? '管理程序页序、固定跳转与判断条件' : '调整数据顺序和内容'} onClick={() => {
      proEditorRailController.open('structure')
      requestAnimationFrame(() => {
        const panels = document.querySelectorAll<HTMLElement>('#embedded-editor-structure .program-route')
        const current = useEditorStore.getState().courseView
        if (source && row && current.activeDocumentId === view.activeDocumentId && current.rootInstanceId === view.rootInstanceId &&
          current.snapshot?.epoch === view.snapshot?.epoch && current.snapshot?.revision === view.snapshot?.revision) {
          const panel = [...panels].find(node => node.dataset.listAddress === listAddress(source))
          const target = [...panel?.querySelectorAll<HTMLElement>('[data-row-id]') ?? []].find(node => node.dataset.rowId === row.id)
          target?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
          if (target) { target.scrollIntoView?.({ block: 'center' }); return }
        }
        panels[0]?.scrollIntoView?.({ block: 'start' })
      })
    }}><ListOrdered size={13} aria-hidden="true" />{row ? <span>数据 · {row.title}</span> : hasPages ? '页序' : '数据'}</button>}
  </>
}

export function ProgramRoutePanel() {
  const view = useEditorStore(state => state.courseView)
  const sources = useMemo(() => programRouteSources(view), [view.editingProject, view.surfaceId, view.rootInstanceId])
  const multiple = new Set(sources.map(source => source.instanceId)).size > 1
  const blocked = useEditorStore(state => state.canvasMode === 'run' || state.courseView.snapshot?.humanEditingBlocked === true)
  return <ProgramStructureEditors blocked={blocked} onIssue={message => useEditorStore.getState().setError(message)}
    sources={sources.map(source => ({
      ...source,
      key: JSON.stringify([source.instanceId, source.surfaceId, source.activeStateId, source.list?.key, source.module?.path]),
      html: source.module?.text ?? source.html,
      caption: [source.module?.path, multiple && source.name].filter(Boolean).map(name => ' · ' + name).join(''),
      listAddress: source.list && listAddress(source),
      readings: () => {
        const project = view.editingProject, item = project?.instances[source.instanceId]
        return project && item ? programCellReadings(project, item) : []
      },
      change: edit => changeProgramRoute(view, source, edit),
      focus: busy => (multiple || view.rootInstanceId !== source.instanceId) && <button type="button" className="secondary-button"
        disabled={blocked || busy} aria-pressed={view.selectedInstanceId === source.instanceId}
        onClick={() => void focusProgramSource(view, source)}>{view.selectedInstanceId === source.instanceId ? '已选中画布中的程序' : '在画布中选中程序'}</button>,
    }))} />
}
