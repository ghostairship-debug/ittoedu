import { MoreHorizontal, Save, SaveAll, Undo2, Redo2, Plus, MonitorPlay, PanelsTopLeft } from 'lucide-react'
import { Fragment, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useCourseEditorActions, type ProgramOffsetTarget } from './CourseEditorActionsContext'
import { usePropertiesContext } from '../ui/properties/PropertiesContextAdapter'
import { useEditorStore } from '../store/editorStore'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import type { PortableOfficePreview, IndependentCopyReceipt } from '../../shared/workbench/portableOffice'
import { PortableOfficeDialog } from './PortableOfficeDialog'
import { CourseOriginalsDialog } from './CourseOriginalsDialog'
import { ExportMenu, type ExportFormat } from '../ui/ExportMenu'
import { CourseImportMenu } from '../ui/CourseImportMenu'
import type { SingleHtmlExportMode } from '../export/course/coursePackagePreflight'
import { CourseNavigationToolbarHost, useCourseEditorChrome } from './CourseEditorChromeContext'
import { proEditorRailController, useProEditorRailState } from '../ui/proEditorRailController'
import { FitRow } from '../ui/FitRow'
import { ElementCardIndicator, type ElementCardNavigation } from '../workbench/elementCards/ElementCardIndicator'
import { FlowInsertMenu } from '../ui/flow/FlowInsertMenu'
import { useWorkspaceProgramInsertion } from '../composition/InsertWorkspaceProgram'
import type { FlowInsertCommand } from '../ui/flow/flowInsertCommands'
import './courseEditorChrome.css'
import '../ui/courseToolbar.css'

export interface CourseLightToolbarProps {
  projectMenu?: ReactNode
  documentId: string | null
  isCurrentDocument(id: string): boolean
  canUndo: boolean
  canRedo: boolean
  canUndoLatestAgent?: boolean
  undo(): void
  redo(): void
  undoLatestAgent?(): void
  save(): void
  saveAs(): void
  autoSave?: boolean
  setAutoSave?(enabled: boolean): void
  onReplaceImage(): void
  onAddText(): void
  onAddRegion?(kind: 'flow' | 'spatial'): void
  onAddImage(): void
  onAddVideo(): void
  onAddAudio(): void
  onImportHtml?(): void
  onImportFlow?(): void
  onImportPptx?(): void
  /** Shapes and formulas inserted from the workbench (M21); omitted where they cannot go. */
  onAddShape?(shapeType: LightShapeType): void
  onAddFormula?(): void
  /** Flow page insertion is routed by destination and kind through one current-document port. */
  flowInsertMenu?: { readonly onInsert: (command: FlowInsertCommand) => void; readonly disabledReason?: string }
  insertSurface: 'slide' | 'flow' | 'spatial' | 'program' | null
  editingScope: 'scene' | 'global'
  spatialScope: 'world' | 'surface' | 'global' | null
  mode: 'edit' | 'run'
  reportError(message: string): void
  /** Whole-course preview and export. */
  busy?: boolean
  hasFlowSurface?: boolean
  onPreview?(): void
  onExport?(format: ExportFormat, singleHtmlMode?: SingleHtmlExportMode): void
  onExportSettings?(): void
  onOpenPageProperties?(): void
  /** Finds the elements of AI cards that are working or waiting (M15); shows the top bar's indicator. */
  elementCards?: ElementCardNavigation
}

export type LightShapeType = 'rectangle' | 'rounded-rectangle' | 'ellipse' | 'triangle' | 'line' | 'arrow-right'
/** The shapes a teacher reaches for most; the editor's element library has the rest. */
const LIGHT_SHAPES: ReadonlyArray<readonly [LightShapeType, string]> = [
  ['rectangle', '矩形'], ['rounded-rectangle', '圆角矩形'], ['ellipse', '椭圆'], ['triangle', '三角形'], ['line', '直线'], ['arrow-right', '箭头'],
]

/** Close a toolbar popover on an outside press or Escape. */
function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => { if (event.target instanceof Node && !ref.current?.contains(event.target)) close() }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown) }
  }, [open])
}

export function CourseLightToolbar(props: CourseLightToolbarProps) {
  const insertMenuId = 'course-insert-menu'
  const chrome = useCourseEditorChrome()
  const { activePanel } = useProEditorRailState()
  const context = usePropertiesContext({ onReplaceImage: props.onReplaceImage })
  const [insertOpen, setInsertOpen] = useState(false), [moreOpen, setMoreOpen] = useState(false)
  const [copying, setCopying] = useState(false)
  const insertRef = useRef<HTMLDivElement>(null), moreRef = useRef<HTMLDivElement>(null)
  useDismiss(insertOpen, insertRef, () => setInsertOpen(false))
  useDismiss(moreOpen, moreRef, () => setMoreOpen(false))
  const invoke = (action: () => unknown) => {
    if (!props.documentId || chrome.documentId !== props.documentId || !props.isCurrentDocument(props.documentId)) {
      props.reportError('文档已切换，请在当前文件重新选择操作。'); return
    }
    action()
  }
  const saveCopy = window.desktopAPI?.documents?.saveIndependentCopy
  const previewCopy = window.desktopAPI?.documents?.previewOfficeCopy
  const inspect = window.desktopAPI?.documents?.inspectCourseSources
  const [originals, setOriginals] = useState<{ documentId: string; epoch: string; offsetTarget?: ProgramOffsetTarget }>()
  const { directory } = useWorkspaceMediaSource()
  const program = useWorkspaceProgramInsertion(useEditorStore(state => state.courseKernel), 'embed')
  const originalsKind = useEditorStore(state => {
    const assets = Object.values(state.courseView.project?.assets ?? {})
    if (assets.some(asset => asset.officeVersion)) return 'office'
    if (assets.some(asset => asset.workbookVersion || asset.designVersion || asset.programFileVersion ||
        asset.kind === 'image' || asset.mimeType?.startsWith('image/'))) return 'other'
  })
  const [offer, setOffer] = useState<{ documentId: string; epoch: string; directory?: string; preview: PortableOfficePreview }>()
  useEffect(() => { setOffer(undefined); setOriginals(undefined) }, [props.documentId, directory])
  function receipt(saved: IndependentCopyReceipt) {
    const transferred = saved.converted ? '已转入 ' + saved.converted + ' 处工程内联动。' : ''
    const remaining = saved.remaining ? '取出的 Office 文件仍有 ' + saved.remaining + ' 处外部引用。' : ''
    useEditorStore.getState().setStatus('已另存到 ' + saved.path + '。' + transferred + remaining +
      '副本已断开 ' + saved.detached + ' 个工程来源，原稿保持打开。')
  }
  async function independentCopy(office = false) {
    const current = useEditorStore.getState().courseView.snapshot
    if (!saveCopy || copying || !current || current.documentId !== props.documentId) return
    setCopying(true)
    try {
      await useEditorStore.getState().flushAllCourseDocuments([current.documentId])
      if (office && previewCopy) {
        const preview = await previewCopy(current.documentId, current.epoch, directory ?? undefined)
        if (props.isCurrentDocument(current.documentId))
          setOffer({ documentId: current.documentId, epoch: current.epoch, directory: directory ?? undefined, preview })
      } else {
        const saved = await saveCopy(current.documentId, current.epoch)
        if (saved) receipt(saved)
      }
    } catch (error) {
      props.reportError(error instanceof Error ? error.message : '独立副本保存失败，原稿已保留。')
    } finally { setCopying(false) }
  }
  const editing = props.mode === 'edit'
  const unavailable = props.insertSurface === null
    ? '当前没有可编辑的位置。'
    : props.insertSurface === 'spatial' && props.spatialScope !== 'world'
      ? '请切换到无限画布世界层后插入对象。'
      : null
  const flowMediaUnavailable = props.insertSurface === 'flow' && props.editingScope === 'global'
    ? 'Flow 全局层不支持正文媒体；请切换到当前文档页。'
    : null
  const insert = (action: () => void) => { setInsertOpen(false); invoke(action) }
  const more = (action: () => void) => { setMoreOpen(false); invoke(action) }
  const openOriginals = (offsetTarget?: ProgramOffsetTarget) => {
    const snapshot = useEditorStore.getState().courseView.snapshot
    if (snapshot && snapshot.documentId === props.documentId) setOriginals({ documentId: snapshot.documentId, epoch: snapshot.epoch, offsetTarget })
  }
  const editorActions = useCourseEditorActions()
  useImperativeHandle(editorActions?.originals, () => (offsetTarget?: ProgramOffsetTarget) => {
    if (editing && inspect && !props.busy) invoke(() => openOriginals(offsetTarget))
  })
  const audioToDocument = props.insertSurface === 'flow'
  const flowInsertMenu = props.insertSurface === 'flow' && props.editingScope === 'scene' ? props.flowInsertMenu : undefined
  const undoLatestAgent = props.undoLatestAgent
  const fitWorld = context.kind === 'spatial-page' || context.kind === 'spatial-graph' ? context.commands.fitWorldContent : null
  const overflow: ReactNode[] = [
    editing && inspect && <button key="originals" type="button" role="menuitem" disabled={props.busy} onClick={() => more(openOriginals)}>工程原件与关联</button>,
    editing && props.onOpenPageProperties && <button key="page" type="button" role="menuitem" onClick={() => more(props.onOpenPageProperties!)}>页面属性</button>,
    <button key="agent" type="button" role="menuitem" disabled={props.busy || !props.canUndoLatestAgent || !undoLatestAgent || !editing} onClick={() => { if (undoLatestAgent) more(undoLatestAgent) }}>撤销最近 AI 修改</button>,
    ...(fitWorld ? [
      <button key="fit-visible" type="button" role="menuitem" onClick={() => more(() => fitWorld('visible'))}>适配可见内容</button>,
      <button key="fit-all" type="button" role="menuitem" onClick={() => more(() => fitWorld('all'))}>适配全部内容</button>,
    ] : []),
  ]
  return <FitRow className="course-light-tools" data-testid="top-toolbar" aria-label="常用工具">
    {program.dialog}
    {originals && inspect && originals.documentId === props.documentId && <CourseOriginalsDialog
      {...originals} inspect={inspect} close={() => setOriginals(undefined)}
      place={!unavailable && (props.insertSurface === 'slide' || props.insertSurface === 'spatial')} />}
    {offer && saveCopy && offer.documentId === props.documentId && offer.directory === (directory ?? undefined)
      && <PortableOfficeDialog preview={offer.preview} close={() => setOffer(undefined)} save={async selected => {
        if (!props.isCurrentDocument(offer.documentId)) throw new Error('当前工程已切换，请重新打开。')
        const saved = await saveCopy(offer.documentId, offer.epoch, {
          revision: offer.preview.revision, selected, directory: offer.directory,
        })
        if (saved) receipt(saved)
        return !!saved
      }} />}
    <div className="course-light-tools__row">
      <Fragment key={props.documentId}>{props.projectMenu}</Fragment>
      <button type="button" className="course-light-tools__pages" aria-label="页面" title="页面列表"
        aria-controls="embedded-editor-structure" aria-expanded={activePanel === 'structure'}
        onClick={() => invoke(() => proEditorRailController.toggle('structure'))}><PanelsTopLeft size={16} aria-hidden="true" />页面</button>
      <span className="file-save-pair">
        <button type="button" aria-label="保存" title="保存（Ctrl+S）" disabled={props.busy} onClick={() => invoke(props.save)}><Save size={17} /></button>
        <button type="button" aria-label="另存为" title="另存为" disabled={props.busy} onClick={() => invoke(props.saveAs)}><SaveAll size={17} /></button>
      </span>
      <label className="course-light-tools__autosave" title="自动保存当前文件，未命名文档需要先手动保存一次"><input type="checkbox" role="switch" checked={props.autoSave ?? false} disabled={!props.setAutoSave} onChange={event => props.setAutoSave?.(event.currentTarget.checked)} />自动保存</label>
      <button type="button" aria-label="撤销" title="撤销（Ctrl+Z）" disabled={props.busy || !props.canUndo || !editing} onClick={() => invoke(props.undo)}><Undo2 size={17} /></button>
      <button type="button" aria-label="重做" title="重做（Ctrl+Y）" disabled={props.busy || !props.canRedo || !editing} onClick={() => invoke(props.redo)}><Redo2 size={17} /></button>
      <div className="course-light-tools__insert" ref={insertRef}>
        <button type="button" aria-label="插入" aria-expanded={insertOpen} aria-controls={insertMenuId} disabled={props.busy || !editing} title={editing ? '插入' : '运行状态下不能插入内容'} data-flow-preserve-caret={flowInsertMenu ? true : undefined} onMouseDown={flowInsertMenu ? event => event.preventDefault() : undefined} onClick={() => setInsertOpen(open => !open)}><Plus size={18} /></button>
        {insertOpen && editing && <div id={insertMenuId} className="course-light-tools__insert-menu" aria-label="插入内容">
          {props.onAddRegion && !unavailable && props.editingScope === 'scene' && <>
            <button type="button" aria-label="插入正文区" onClick={() => insert(() => props.onAddRegion!('flow'))}>
              <span>正文区</span><small>同页排版，文字随宽度换行</small>
            </button>
            <button type="button" aria-label="插入空间区" onClick={() => insert(() => props.onAddRegion!('spatial'))}>
              <span>空间区</span><small>可平移、缩放和设置镜头</small>
            </button>
            {(directory || program.hasDrafts) && <button type="button" aria-label="插入局部网页" onClick={() => insert(program.open)}>
              <span>局部网页…</span><small>{program.hasDrafts ? '选择已打开的网页或工作空间文件' : '从工作空间选择 HTML 程序'}</small>
            </button>}
          </>}
          {flowInsertMenu ? <FlowInsertMenu disabled={Boolean(flowInsertMenu.disabledReason)} onInsert={command => insert(() => flowInsertMenu.onInsert(command))} /> : <>
          <button type="button" aria-label="添加文字" disabled={Boolean(unavailable)} title={unavailable ?? undefined} onClick={() => insert(props.onAddText)}>
            <span>文字</span><small>{props.insertSurface === 'flow' ? '当前文档页的段落' : props.insertSurface === 'spatial' ? '世界文本' : '自由文本'}</small>
          </button>
          <button type="button" aria-label="添加图片" disabled={Boolean(unavailable || flowMediaUnavailable)} title={unavailable ?? flowMediaUnavailable ?? undefined} onClick={() => insert(props.onAddImage)}>
            <span>图片</span><small>{props.insertSurface === 'flow' ? '文中图片块' : '当前画布'}</small>
          </button>
          <button type="button" aria-label="添加视频" disabled={Boolean(unavailable || flowMediaUnavailable)} title={unavailable ?? flowMediaUnavailable ?? undefined} onClick={() => insert(props.onAddVideo)}>
            <span>视频</span><small>{props.insertSurface === 'flow' ? '文中视频块' : '当前画布'}</small>
          </button>
          <button type="button" aria-label={audioToDocument ? '插入音频到正文' : props.insertSurface === 'slide' ? '放置音频' : '导入音频到声音库'} disabled={props.insertSurface === null || Boolean(audioToDocument && flowMediaUnavailable)} title={flowMediaUnavailable ?? undefined} onClick={() => insert(props.onAddAudio)}>
            <span>音频</span><small>{audioToDocument ? '文中音频块' : props.insertSurface === 'slide' ? '放置点击播放按钮' : '加入声音库供互动播放'}</small>
          </button>
          {props.onAddFormula && <button type="button" aria-label="插入公式" disabled={Boolean(unavailable || flowMediaUnavailable)} title={unavailable ?? flowMediaUnavailable ?? undefined} onClick={() => { const add = props.onAddFormula; if (add) insert(add) }}>
            <span>公式</span><small>{props.insertSurface === 'flow' ? '文中公式块' : '可编辑的数学公式'}</small>
          </button>}
          {props.onAddShape && <div className="course-light-tools__insert-shapes" role="group" aria-label="形状">
            <span>形状{props.insertSurface === 'flow' ? '（页面浮层）' : ''}</span>
            {LIGHT_SHAPES.map(([shape, label]) => <button key={shape} type="button" aria-label={`插入${label}`} disabled={Boolean(unavailable)} title={unavailable ?? undefined}
              onClick={() => { const add = props.onAddShape; if (add) insert(() => add(shape)) }}>{label}</button>)}
          </div>}
          {unavailable && <p role="status">{unavailable}</p>}
          {flowMediaUnavailable && <p role="status">{flowMediaUnavailable}</p>}
          </>}
          {props.onImportHtml && (props.insertSurface === 'slide' || props.insertSurface === 'flow') && <button type="button" aria-label="导入 HTML 页面" disabled={Boolean(unavailable || flowMediaUnavailable)} title={unavailable ?? flowMediaUnavailable ?? undefined}
            onClick={() => insert(props.onImportHtml!)}><span>HTML 页面…</span><small>导入到指定演示页或流式布局</small></button>}
          {flowInsertMenu?.disabledReason && <p role="status">{flowInsertMenu.disabledReason}</p>}
        </div>}
      </div>
      <div className="course-light-tools__document-actions">
        {props.elementCards && <ElementCardIndicator documentId={props.documentId} navigation={props.elementCards} />}
        {chrome.workbench && <span className="course-light-tools__status">{chrome.workbench.documentStatus}</span>}
        <CourseNavigationToolbarHost />
        {props.onPreview && <button type="button" aria-label="整课预览" title="整课预览" disabled={props.busy} onClick={() => { if (props.onPreview) invoke(props.onPreview) }}><MonitorPlay size={18} /></button>}
        <div className="course-transfer-actions" role="group" aria-label="导入与导出">
        <CourseImportMenu label="导入" busy={props.busy} onFlow={props.onImportFlow} onPptx={props.onImportPptx} onHtml={props.onImportHtml} />
        {props.onExport && <ExportMenu busy={Boolean(props.busy || copying)} hasFlowSurface={props.hasFlowSurface ?? false}
          onIndependentCopy={saveCopy ? () => invoke(independentCopy) : undefined}
          onOfficeCopy={saveCopy && previewCopy && originalsKind === 'office' ? () => invoke(() => independentCopy(true)) : undefined}
          onOriginals={editing && inspect && originalsKind ? () => invoke(openOriginals) : undefined}
          onExportSettings={props.onExportSettings ? () => invoke(props.onExportSettings!) : undefined}
          onExport={(format, mode) => invoke(() => { if (mode) props.onExport?.(format, mode); else props.onExport?.(format) })} />}
        </div>
        <div className="course-light-tools__more" ref={moreRef}>
          <button type="button" aria-label="更多工具" title="更多工具" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)}><MoreHorizontal size={15} /></button>
          {moreOpen && <div className="course-light-tools__more-menu" role="menu" aria-label="更多工具">{overflow}</div>}
        </div>
      </div>
    </div>
  </FitRow>
}
