import { useEffect, useRef, useState } from 'react'
import { Boxes, Code2, Layers3, MousePointer2, Settings2, Workflow, X } from 'lucide-react'
import { ElementsTab } from './ElementsTab'
import type { CapturedFlowMenuTarget, FlowInsertCommand } from './flow/flowInsertCommands'
import { NodesTab } from './NodesTab'
import { PropertiesTab } from './PropertiesTab'
import { AutomationTab } from './AutomationTab'
import { DeveloperTab } from './DeveloperTab'
import { ComponentsTab } from './ComponentsTab'
import type { ComponentLibraryAddOptions } from '../components/insertComponentPackages'
import { useEditorStore } from '../store/editorStore'
import type { SidebarTab } from '../store/slices/editorShellSlice'
import { isProEditorTool, proEditorRailController, useProEditorRailState } from './proEditorRailController'
import type {
  AvailableComponentCatalogPackage,
  ComponentCatalogSnapshot,
} from '../../shared/componentCatalog'
import './proEditorRail.css'
import './courseToolPanels.css'

export interface FlowDeepInsertPayload {
  readonly assetId?: string; readonly packageId?: string; readonly presetId?: string; readonly sourceInstanceId?: string
  readonly chartType?: 'bar' | 'line' | 'area' | 'pie' | 'donut'
  readonly catalogEntry?: import('../../shared/componentCatalog').AvailableComponentCatalogPackage
}
export type FlowDeepInsertPort = (command: FlowInsertCommand, payload?: FlowDeepInsertPayload, captured?: CapturedFlowMenuTarget) => void

interface RightSidebarProps {
  onFlowInsert?: FlowDeepInsertPort
  onAddImage(x?: number, y?: number): void
  onReplaceImage(): void
  onAddVideo(x?: number, y?: number): void
  onImportImage?(): void
  onImportAudio(): void
  onImportVideo(): void
  onImportExternalComponents?(): void
  onReplaceComponent?(packageId: string): void
  componentCatalog?: ComponentCatalogSnapshot
  onRefreshComponentCatalog?(): void
  onAddCatalogComponents?(
    entries: AvailableComponentCatalogPackage[],
    options?: ComponentLibraryAddOptions,
  ): boolean | Promise<boolean>
  onUpdateCatalogComponent?(entry: AvailableComponentCatalogPackage): void
  onExtractSelection?(title: string, kind?: 'objects' | 'page' | 'structure', surfaceIds?: readonly string[]): Promise<void>
  onDeleteCatalogComponent?(entry: AvailableComponentCatalogPackage): Promise<void>
}

const sidebarTabs = [
  { id: 'elements', label: '元素', icon: MousePointer2 },
  { id: 'components', label: '组件', icon: Boxes },
  { id: 'layers', label: '图层', icon: Layers3 },
  { id: 'properties', label: '属性', icon: Settings2 },
  { id: 'automation', label: '互动与动画', icon: Workflow },
  { id: 'developer', label: '开发', icon: Code2 },
] as const satisfies ReadonlyArray<{ id: SidebarTab; label: string; icon: typeof MousePointer2 }>

export function RightSidebar({
  onFlowInsert,
  onAddImage,
  onReplaceImage,
  onAddVideo,
  onImportImage,
  onImportAudio,
  onImportVideo,
  onImportExternalComponents,
  onReplaceComponent,
  componentCatalog,
  onRefreshComponentCatalog,
  onAddCatalogComponents,
  onUpdateCatalogComponent,
  onExtractSelection,
  onDeleteCatalogComponent,
}: RightSidebarProps) {
  const generating = useEditorStore(state => state.courseView.snapshot?.humanEditingBlocked === true)
  const { activePanel } = useProEditorRailState()
  const activeTab = isProEditorTool(activePanel) ? activePanel : null
  const [visited, setVisited] = useState<ReadonlySet<SidebarTab>>(() => new Set())
  const railButtons = useRef<Partial<Record<SidebarTab, HTMLButtonElement>>>({})

  useEffect(() => {
    if (!activeTab) return
    setVisited((current) => current.has(activeTab) ? current : new Set([...current, activeTab]))
  }, [activeTab])

  const closePanel = () => {
    if (!activeTab) return
    proEditorRailController.close(activeTab)
    railButtons.current[activeTab]?.focus()
  }

  return (
    <aside
      inert={generating || undefined}
      className={`panel right-sidebar${activeTab ? ' right-sidebar--expanded' : ''}${
        activeTab === 'developer' ? ' right-sidebar--developer' : ''
      }`}
      aria-label="编辑面板"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !activeTab) return
        event.preventDefault()
        event.stopPropagation()
        closePanel()
      }}
    >
      <div className="sidebar-tabs" role="tablist" aria-label="编辑工具" aria-orientation="vertical">
        {sidebarTabs.map((tab) => {
          const Icon = tab.icon
          return <button
            key={tab.id}
            ref={(node) => { railButtons.current[tab.id] = node ?? undefined }}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-expanded={activeTab === tab.id}
            aria-controls="pro-editor-tool-panel"
            className={`sidebar-tab${activeTab === tab.id ? ' sidebar-tab--active' : ''}`}
            onClick={() => proEditorRailController.toggle(tab.id)}
          >
            <Icon size={17} aria-hidden="true" />
            <span className={tab.label.length > 4 ? 'sidebar-tab__long-label' : undefined}>{tab.label}</span>
          </button>
        })}
      </div>
      <div className="sidebar-content" id="pro-editor-tool-panel" hidden={!activeTab}>
        <header className="sidebar-content__header">
          <strong>{sidebarTabs.find((tab) => tab.id === activeTab)?.label}</strong>
          <button type="button" aria-label="收起编辑面板" onClick={closePanel}><X size={16} /></button>
        </header>
        {visited.has('elements') && <div className="sidebar-section" hidden={activeTab !== 'elements'}>
          <ElementsTab onFlowInsert={onFlowInsert} onAddImage={onAddImage} onAddVideo={onAddVideo}
            onImportImage={onImportImage} onImportAudio={onImportAudio} onImportVideo={onImportVideo} />
        </div>}
        {visited.has('components') && <div className="sidebar-section" hidden={activeTab !== 'components'}>
          <ComponentsTab onFlowInsert={onFlowInsert} componentCatalog={componentCatalog}
            onImportExternalComponents={onImportExternalComponents}
            onRefreshComponentCatalog={onRefreshComponentCatalog}
            onAddCatalogComponents={onAddCatalogComponents}
            onUpdateCatalogComponent={onUpdateCatalogComponent}
            onReplaceComponent={onReplaceComponent}
            onExtractSelection={onExtractSelection}
            onDeleteCatalogComponent={onDeleteCatalogComponent} />
        </div>}
        {visited.has('layers') && <div className="sidebar-section" hidden={activeTab !== 'layers'}><NodesTab /></div>}
        {visited.has('properties') && <div className="sidebar-section" hidden={activeTab !== 'properties'}>
          <PropertiesTab onReplaceImage={onReplaceImage} />
        </div>}
        {visited.has('automation') && <div className="sidebar-section" hidden={activeTab !== 'automation'}><AutomationTab /></div>}
        {visited.has('developer') && <div className="sidebar-section" hidden={activeTab !== 'developer'}><DeveloperTab /></div>}
      </div>
    </aside>
  )
}
