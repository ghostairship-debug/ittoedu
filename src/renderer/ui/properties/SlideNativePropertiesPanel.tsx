import { LessonPathProperties, type LessonPathContext } from './LessonPathProperties'
import { createPortal } from 'react-dom'
import { SvgSourceEditor } from '../SvgSourceEditor'

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Box,
  FlipHorizontal2,
  FlipVertical2,
  Highlighter,
  ImageIcon,
  Italic,
  Layers3,
  Lock,
  Sigma,
  SlidersHorizontal,
  Strikethrough,
  Trash2,
  Type,
  Underline,
  Unlock,
  Video,
  Workflow,
} from 'lucide-react'
import { nanoid } from 'nanoid'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isCourseComponentInputFailure, settleCourseComponentInput } from '../../documents/CourseV10DocumentBridge'
import type {
  ArrowHead,
  FeatherMode,
  FormulaNode,
  FormulaAstNode,
  ImageFit,
  ImageNode,
  NativeRenderableNode,
  ShapeLineStyle,
  ShapeNode,
  ShapeType,
  TextAlign,
  TextNode,
  TextOverflowMode,
  VerticalAlign,
  VideoNode,
  WritingMode,
} from '../../../shared/contracts/native-v1'
import { SharedShapeProperties } from './SharedShapeProperties'
import { TrialFigureProperties, type TrialFigureContext } from './TrialFigureProperties'
import { EmbeddedWorkbookProperties, type EmbeddedWorkbookContext } from './EmbeddedWorkbookProperties'
import { EmbeddedOfficeSource } from './EmbeddedWorkbookPropertiesSource'
import type { WorkspaceSourcePanel } from '../../composition/embeddedWorkbookLinks'
import { EmbeddedDesignProperties, EmbeddedOfficeProperties, type EmbeddedOfficeContext, type EmbeddedDesignContext } from './EmbeddedOfficeProperties'
import { NativeColorPreviewContext } from './NativeColorPreview'
import { SlideInputProperties, type SlideInputPropertiesCommands, type SlideInputPropertiesView } from './SlideInputProperties'
import { FORMULA_SLOT, formulaAstToAccessibleText } from '../../../shared/formulaLinear'
import { describeDocumentMath, parseDocumentMath } from '../../../shared/document/math'
import { isVerticalWritingMode } from '../../../shared/textLayout'
import type { TextRunEdit } from '../../../shared/textRuns'
import {
  opacityToTransparencyPercent,
  transparencyPercentToOpacity,
} from '../../../shared/opacity'
import type { AssetMeta } from '../../../shared/contracts/media-v1'
import type { ComponentManifest } from '../../../shared/componentTypes'
import { NativeColorInput as ColorInput } from './NativeColorPreview'
import { ComponentPropertiesEditor } from '../ComponentPropertiesEditor'
import type { ComponentAsset, ComponentDefinition, ComponentFrameLink, ComponentInstance, JsonValue } from '../../../shared/contracts/component-platform/project'
import type { ImageData } from '../../../components/image/data'
import type { ImageTransformOperation } from '../../../shared/imageTransformContract'
import { ImagePixelTransformProperties } from './ImagePixelTransformProperties'
import { RuntimePropertiesPanel, type RuntimePropertiesContext } from './RuntimePropertiesPanel'
import { FormulaAuthoringEditor, type FormulaAuthoringBinding } from '../FormulaAuthoringEditor'
import {
  InteractionEditor,
  type InteractionEditorProps,
} from '../InteractionEditor'
import { ComponentMotionProperties, type ComponentMotionPropertiesContext } from './ComponentMotionProperties'
import { FlowSpatialInteractionUnavailableSection } from './FlowSpatialInteractionUnavailableSection'
import { ComponentClickNavigationProperties, type ComponentClickNavigationPropertiesContext } from './ComponentClickNavigationProperties'
import {
  BufferedInput,
  FontFamilyPicker,
  PropertyDraftBoundary,
  PropertyDraftFieldBoundary,
  RangeField,
  SelectField,
  TextContentTextarea,
  ToggleRow,
  usePropertyDraftBindingKey,
  usePropertyDraftFlush,
  type PropertyCommitFailure,
} from './PropertyControls'
import {
  ChartProperties,
  type ChartPropertiesCommands,
  type ChartPropertiesView,
} from './ChartProperties'
import {
  NativeTableProperties,
  type NativeTablePropertiesCommands,
  type NativeTablePropertiesView,
} from './NativeTableProperties'
import { ContainerProperties, type PropertiesContainerView } from './ContainerProperties'

type OpenSvg = () => { source: string; onApply(source: string): Promise<void> }

export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

export interface PropertiesItemBase {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  visible: boolean
  locked: boolean
  ownLocked?: boolean
  playbackInitialVisibility: 'inherit' | 'hidden'
}

export type PropertiesComponentView = PropertiesItemBase & {
  type: 'external-component'
  component: { packageId: string; version: string }
  props: Record<string, unknown>
}

export type PropertiesRuntimeView = PropertiesItemBase & {
  type: 'runtime'
}

export type PropertiesCompositionView = PropertiesItemBase & {
  type: 'composition'
  /** Existing native Flow layout declarations; never component data. */
  layoutStyle?: { gap: string | number; padding: string | number }
}

export type PropertiesItemView = (
  | Exclude<NativeRenderableNode, FormulaNode | ImageNode>
  | PropertiesImageView
  | PropertiesFormulaView
  | NativeTablePropertiesView
  | (PropertiesItemBase & ChartPropertiesView)
  | SlideInputPropertiesView
  | PropertiesComponentView
  | PropertiesRuntimeView
  | PropertiesCompositionView
  | PropertiesContainerView
) & { ownLocked?: boolean }

export type PropertiesFormulaView = Omit<FormulaNode, 'ast'> & {
  ast: FormulaAstNode | null
  /** Formal LaTeX remains editable when it has no representation in the linear AST. */
  latex?: string
}

export type PropertiesImageView = ImageNode & Partial<Pick<ImageData, 'originalAssetId' | 'filters'>>

export type PropertiesPatch = DeepPartial<PropertiesItemView> & { fontSizeStep?: 1 | -1; solidFillColor?: string }

export interface SlideNativeTextCommands {
  /** Returns true when the control must rebind after a canonical source transition. */
  readonly beginEdit: (source: 'properties' | 'canvas') => boolean | void
  readonly commitEdit: (text?: string) => void | Promise<void>
  readonly cancelEdit: () => void
  readonly setComposing?: (composing: boolean) => void
  readonly updateDraft: (text: string, edit?: TextRunEdit) => void
  readonly toggleStyle: (
    key: 'bold' | 'italic' | 'underline' | 'strike',
    selection: { start: number; end: number },
  ) => void
}

export interface SlideNativeNoticesView {
  readonly surfaceBaseEditing: boolean
  readonly sceneOwner: boolean
  readonly presentationStateName: string | null
  readonly stateOverrideApplied: boolean
}

const frameLinkPosition: Record<ComponentFrameLink['relation'], string> = {
  behind: '背后', front: '前面', above: '上方', below: '下方', left: '左侧', right: '右侧',
}

export interface SlideNativePropertiesContext {
  readonly kind: 'slide-native'
  readonly draftBindingKey: string
  readonly view: PropertiesItemView
  readonly target: { readonly layerItemId: string }
  readonly disabledReason: string | null
  readonly contentEditingEnabled: boolean
  readonly spatialMode: boolean
  readonly flowOrSpatial: boolean
  readonly editingScopeGlobal: boolean
  readonly frameEditingEnabled?: boolean
  readonly trialFigure?: TrialFigureContext
  readonly workbook?: EmbeddedWorkbookContext
  readonly office?: EmbeddedOfficeContext
  readonly design?: EmbeddedDesignContext
  readonly fileSource?: WorkspaceSourcePanel
  readonly lessonPath?: LessonPathContext
  readonly tableLink?: {
    readonly source: string
    readonly detach?: () => void
  }
  readonly frameLink?: {
    readonly anchorName: string
    readonly relation: ComponentFrameLink['relation']
    readonly overridden: boolean
    readonly detach?: () => void
  }
  readonly frameDimensionsEditingEnabled?: boolean
  readonly flowLayoutEditingEnabled?: boolean
  readonly runtime?: RuntimePropertiesContext | null
  readonly notices: SlideNativeNoticesView
  readonly videoDiagnostics: readonly string[]
  readonly animation: ComponentMotionPropertiesContext | null
  readonly interaction: InteractionEditorProps | null
  readonly globalInteraction: InteractionEditorProps | null
  readonly clickNavigation?: ComponentClickNavigationPropertiesContext | null
  readonly component: {
    readonly definition: ComponentDefinition
    readonly instance: ComponentInstance
    readonly assets: Readonly<Record<string, ComponentAsset>>
    readonly onChange: (data: JsonValue) => void | Promise<void>
    readonly onPreview?: (data: JsonValue | null) => void
  } | null
  readonly commands: {
    readonly patch: (patch: PropertiesPatch) => void | Promise<void>
    readonly preview?: (patch: PropertiesPatch | null) => void
    readonly replaceImage: () => void
    readonly transformImage?: (operations: readonly ImageTransformOperation[]) => Promise<void>
    readonly openSvg?: OpenSvg
    readonly clearPresentationOverride: () => void
    readonly openAutomation: () => void
    readonly openProfessionalAutomation: () => void
    readonly text: SlideNativeTextCommands
    readonly table: NativeTablePropertiesCommands | null
    readonly chart: ChartPropertiesCommands | null
    readonly input?: SlideInputPropertiesCommands | null
  }
  readonly onFeedback: (feedback: { kind: 'error' | 'status'; message: string }) => void
}

export function TableLinkNotice({ link, locked }: { link: NonNullable<SlideNativePropertiesContext['tableLink']>; locked: boolean }) {
  return <section className="property-section" aria-label="关联表格">
    <div className="property-subsection-header">
      <strong>数据来源</strong>
      {link.detach && <button type="button" className="text-button" disabled={locked}
        title={locked ? '请先解锁图层' : '解除关联并保留当前数值'} onClick={link.detach}>解除关联</button>}
    </div>
    <div>{link.source}</div>
    <p className="property-hint">数值随原表更新。{link.detach ? '解除关联后可单独修改。' : '请切回母版解除关联。'}</p>
  </section>
}

export function CommonNodeProperties({
  node,
  frameLink,
  showGeometryFields = true,
  showDimensions = true,
  showPlaybackInitialState = true,
  update,
}: {
  node: PropertiesItemView
  frameLink?: SlideNativePropertiesContext['frameLink']
  /** Reading layout owns Flow body position; its root X/Y and rotation are not free-frame controls. */
  showGeometryFields?: boolean
  showDimensions?: boolean
  /** Flow 节点不参与互动播放的初始显隐；传 false 可隐藏该字段。 */
  showPlaybackInitialState?: boolean
  update(patch: PropertiesPatch): void
}) {
  const autoSizedText = node.type === 'text' &&
    node.style.overflow === 'auto-height'
  const verticalAutoSizedText = autoSizedText &&
    isVerticalWritingMode(node.style.writingMode)
  return (
    <section className="property-section">
      <h3 className="property-title"><SlidersHorizontal size={14} />通用</h3>
      <BufferedInput label="名称" value={node.name} onCommit={(name) => update({ name })} />
      {frameLink && <div className="property-hint" style={{ marginBottom: 8 }}>
        <strong>{frameLink.overridden ? '母版跟随' : '跟随'}「{frameLink.anchorName}」 · {frameLinkPosition[frameLink.relation]}</strong>
        {frameLink.detach && <button type="button" className="text-button" style={{ marginLeft: 6, fontSize: 11 }}
          disabled={node.locked} title={node.locked ? '请先解锁图层' : '解除关联并保留当前位置'} onClick={frameLink.detach}>解除关联</button>}
        <div>{frameLink.detach ? '单独移动、缩放或旋转会解除关联。'
          : frameLink.overridden ? '当前状态已单独定位，不跟随母版。'
          : '单独移动只会覆盖当前状态的位置。可在母版解除关联。'}</div>
      </div>}
      {showGeometryFields && <div className="coordinate-grid">
        <BufferedInput label="X" type="number" step={0.1} value={Number(node.x.toFixed(1))} onCommit={(x) => update({ x: Number(x) })} />
        <BufferedInput label="Y" type="number" step={0.1} value={Number(node.y.toFixed(1))} onCommit={(y) => update({ y: Number(y) })} />
      </div>}
      {showDimensions && <div className="coordinate-grid">
        <BufferedInput
          label={node.type === 'container' ? '外框宽' : '宽'}
          type="number"
          min={16}
          step={0.1}
          value={Number(node.width.toFixed(1))}
          disabled={verticalAutoSizedText}
          title={verticalAutoSizedText
            ? '当前由竖排文字内容自动计算宽度'
            : undefined}
          onCommit={(width) => update({ width: Number(width) })}
        />
        <BufferedInput
          label={node.type === 'container' ? '外框高' : '高'}
          type="number"
          min={16}
          step={0.1}
          value={Number(node.height.toFixed(1))}
          disabled={autoSizedText && !verticalAutoSizedText}
          title={autoSizedText && !verticalAutoSizedText
            ? '当前由横排文字内容自动计算高度'
            : undefined}
          onCommit={(height) => update({ height: Number(height) })}
        />
      </div>}
      {showDimensions && autoSizedText && (
        <p className="property-hint">
          {verticalAutoSizedText
            ? '竖排时宽度自动适应内容；高度可直接输入或拖动画布上下边缘调整。'
            : '横排时高度自动适应内容；宽度可直接输入或拖动画布左右边缘调整。'}
        </p>
      )}
      <div className="coordinate-grid">
        {showGeometryFields && <BufferedInput label="旋转角度" type="number" min={-36000} max={36000} step={1} value={Number(node.rotation.toFixed(1))} onCommit={(rotation) => update({ rotation: Number(rotation) })} />}
        <BufferedInput
          label="透明度 %"
          type="number"
          min={0}
          max={100}
          step={1}
          value={opacityToTransparencyPercent(node.opacity)}
          onCommit={(transparency) => update({
            opacity: transparencyPercentToOpacity(Number(transparency)),
          })}
        />
      </div>
      <ToggleRow label="显示图层" checked={node.visible} onChange={(visible) => update({ visible })} />
      <button type="button" className="secondary-button" style={{ width: '100%' }} onClick={() => update({ locked: !(node.ownLocked ?? node.locked) })}>
        {(node.ownLocked ?? node.locked) ? <Unlock size={14} /> : <Lock size={14} />}
        {(node.ownLocked ?? node.locked) ? '解锁图层' : '锁定图层'}
      </button>
      {showPlaybackInitialState && <div className="form-field" style={{ marginTop: 12 }}>
        <label>互动播放初始状态</label>
        <SelectField<PropertiesItemView['playbackInitialVisibility']>
          label="播放开始时"
          value={node.playbackInitialVisibility}
          options={[
            { value: 'inherit', label: '跟随作者可见性' },
            { value: 'hidden', label: '先隐藏，等待入场动作' },
          ]}
          onChange={(playbackInitialVisibility) => update({
            playbackInitialVisibility,
          })}
        />
        <p className="property-hint">
          “等待入场”只影响互动 Player；编辑画布、缩略图和 PDF/PPTX 仍显示作者设定的稳定画面。何时出现或退出请在规则的动作步骤中配置。
        </p>
      </div>}
    </section>
  )
}

export function TextProperties({
  node,
  update,
  contentEditingEnabled = true,
  linked = false,
  textCommands,
}: {
  node: TextNode
  update(patch: PropertiesPatch): void
  contentEditingEnabled?: boolean
  linked?: boolean
  textCommands: SlideNativeTextCommands
}) {
  const style = node.style
  const selectionRef = useRef({ start: 0, end: 0 })
  const textBinding=usePropertyDraftBindingKey()
  const ownerKey=textBinding+':'+node.id
  const selectionOwner=useRef(ownerKey)
  const [,refreshSelection]=useState(0)
  if(selectionOwner.current!==ownerKey){selectionOwner.current=ownerKey;selectionRef.current={start:0,end:0}}
  const captureSelection = () => {
    const active = document.activeElement
    if (active instanceof HTMLTextAreaElement) {
      selectionRef.current = {
        start: active.selectionStart,
        end: active.selectionEnd,
      }
      refreshSelection(value=>value+1)
    }
  }
  const pressed=(key:'bold'|'italic'|'underline'|'strike')=>{
    const {start,end}=selectionRef.current
    if(start===end)return style[key]
    const from=Array.from(node.text.slice(0,start)).length,to=Array.from(node.text.slice(0,end)).length
    return Array.from(node.text).slice(from,to).every((_character,index)=>node.runs.find(run=>run.start<=from+index && run.end>from+index)?.style[key] ?? style[key])
  }
  return (
    <section className="property-section" onSelectCapture={captureSelection}>
      <h3 className="property-title"><Type size={14} />文本</h3>
      {linked ? <div className="form-field"><label>当前读数</label><div className="readonly-value">{node.text}</div></div> : contentEditingEnabled ? (
        <>
          <TextContentTextarea
            label="文字内容"
            value={node.text}
            onBegin={() => textCommands.beginEdit('properties')}
            onChange={textCommands.updateDraft}
            onCommit={textCommands.commitEdit}
            onCancel={textCommands.cancelEdit}
            onCompositionChange={textCommands.setComposing}
          />
          <button
            type="button"
            className="secondary-button"
            style={{ width: '100%', marginBottom: 10 }}
            onClick={() => textCommands.beginEdit('canvas')}
          >
            <Type size={14} />编辑局部文字格式
          </button>
          <p className="property-hint">也可以双击画布中的文字，选中部分内容后设置局部格式。</p>
        </>
      ) : (
        <p
          className="property-hint"
          data-testid="spatial-text-content-unavailable"
          role="status"
        >
          当前 Spatial 范围只支持整节点文字样式；文字内容与局部格式不会提供无法保存的控件。
        </p>
      )}
      <FontFamilyPicker value={style.fontFamily} onCommit={(fontFamily) => update({ style: { fontFamily } })} />
      <div className="button-row">
        <button type="button" className="secondary-button" aria-pressed={node.flipX ?? false} onClick={() => update({ flipX: !node.flipX })}>水平翻转文字</button>
        <button type="button" className="secondary-button" aria-pressed={node.flipY ?? false} onClick={() => update({ flipY: !node.flipY })}>垂直翻转文字</button>
      </div>
      <div className="coordinate-grid">
        <BufferedInput label="字号" type="number" min={8} max={400} value={style.fontSize} onCommit={(fontSize) => update({ style: { fontSize: Number(fontSize) } })} />
        <BufferedInput label="行距" type="number" min={0} max={200} value={style.lineSpacing} onCommit={(lineSpacing) => update({ style: { lineSpacing: Number(lineSpacing) } })} />
        <BufferedInput label="字距" type="number" min={-20} max={100} value={style.letterSpacing} onCommit={(letterSpacing) => update({ style: { letterSpacing: Number(letterSpacing) } })} />
        <BufferedInput label="内边距" type="number" min={0} max={200} value={style.padding} onCommit={(padding) => update({ style: { padding: Number(padding) } })} />
      </div>
      <ColorInput previewPatch={color => ({ style: { color } })} id="text-color" label="文字颜色" value={style.color} onChange={(color) => update({ style: { color } })} />
      <div className="form-field">
        <label>文字样式</label>
        <div className="segmented-control text-style-control">
          {[
            ['bold', '加粗', Bold], ['italic', '斜体', Italic], ['underline', '下划线', Underline], ['strike', '删除线', Strikethrough],
          ].map(([key, label, Icon]) => (
            <button type="button" key={String(key)} title={String(label)} aria-label={String(label)} aria-pressed={pressed(key as 'bold')} className={`segment-button${pressed(key as 'bold') ? ' segment-button--active' : ''}`} onMouseDown={captureSelection} onClick={() => textCommands.toggleStyle(key as 'bold' | 'italic' | 'underline' | 'strike', selectionRef.current)}>
              <Icon size={15} />
            </button>
          ))}
        </div>
      </div>
      <div className="form-field">
        <label>高亮</label>
        <div className="inline-control">
          <button type="button" className={`secondary-button${style.highlightColor ? ' secondary-button--active' : ''}`} onClick={() => update({ style: { highlightColor: style.highlightColor ? null : '#fff3a3' } })}>
            <Highlighter size={14} />{style.highlightColor ? '取消高亮' : '启用高亮'}
          </button>
          {style.highlightColor && <ColorInput previewPatch={highlightColor => ({ style: { highlightColor } })} id="text-highlight" label="高亮颜色" value={style.highlightColor} onChange={(highlightColor) => update({ style: { highlightColor } })} />}
        </div>
      </div>
      <ToggleRow
        label="文字着重号"
        checked={style.emphasis}
        onChange={(emphasis) => update({ style: { emphasis } })}
      />
      <p className="property-hint">
        横排显示在字下，竖排显示在字右；局部内容可在画布文字编辑器中单独设置。
      </p>
      <div className="form-field">
        <label>水平对齐</label>
        <div className="segmented-control">
          {([
            ['left', '左对齐', AlignLeft], ['center', '居中', AlignCenter], ['right', '右对齐', AlignRight],
          ] as Array<[TextAlign, string, typeof AlignLeft]>).map(([value, label, Icon]) => (
            <button type="button" key={value} aria-label={label} title={label} className={`segment-button${style.align === value ? ' segment-button--active' : ''}`} onClick={() => update({ style: { align: value } })}><Icon size={15} /></button>
          ))}
        </div>
      </div>
      <SelectField<VerticalAlign> label="垂直对齐" value={style.verticalAlign} options={[{ value: 'top', label: '顶部' }, { value: 'middle', label: '居中' }, { value: 'bottom', label: '底部' }]} onChange={(verticalAlign) => update({ style: { verticalAlign } })} />
      <SelectField<WritingMode>
        label="文字方向"
        value={style.writingMode}
        options={[
          { value: 'horizontal', label: '横排' },
          { value: 'vertical-rl', label: '竖排（列从右向左）' },
          { value: 'vertical-lr', label: '竖排（列从左向右）' },
        ]}
        onChange={(writingMode) => update({ style: { writingMode } })}
      />
      <SelectField<TextOverflowMode>
        label="溢出策略"
        value={style.overflow}
        options={[
          {
            value: 'auto-height',
            label: isVerticalWritingMode(style.writingMode)
              ? '自动增宽'
              : '自动增高',
          },
          { value: 'fixed', label: '固定尺寸并裁切' },
          { value: 'shrink', label: '自动缩小字体' },
        ]}
        onChange={(overflow) => update({ style: { overflow } })}
      />
      <ColorInput previewPatch={backgroundColor => ({ style: { backgroundColor, backgroundOpacity: style.backgroundOpacity || 1 } })} id="text-background" label="文本框背景" value={style.backgroundColor} onChange={(backgroundColor) => update({
        style: { backgroundColor, backgroundOpacity: style.backgroundOpacity || 1 },
      })} />
      <RangeField
        label="背景透明度"
        value={opacityToTransparencyPercent(style.backgroundOpacity)}
        min={0}
        max={100}
        suffix="%"
        onChange={(value) => update({
          style: { backgroundOpacity: transparencyPercentToOpacity(value) },
        })}
      />
      <RangeField label="文本框圆角" value={style.cornerRadius} min={0} max={node.width && node.height ? Math.min(node.width, node.height) / 2 : Math.max(200, style.cornerRadius)} suffix="px" onChange={(cornerRadius) => update({ style: { cornerRadius } })} />
    </section>
  )
}

/** The property control owns the existing editor draft; the captured Session callback owns the write. */
function FormalFormulaPropertyEditor({ node, update, accessibilityAutomatic }: {
  node: PropertiesFormulaView & { latex: string }
  update(patch: PropertiesPatch): void | Promise<void>
  accessibilityAutomatic: boolean
}) {
  const bindingKey = usePropertyDraftBindingKey()
  const [draft, setDraft] = useState(node.latex), [error, setError] = useState('')
  const [, setInputEpoch] = useState(0)
  const resumeRequired = useRef(false)
  const fresh = () => ({ key: bindingKey, baseline: node.latex, raw: node.latex, dirty: false, composing: false,
    serial: 0, update, pending: undefined as Promise<boolean> | undefined, failure: undefined as PropertyCommitFailure | undefined })
  const session = useRef(fresh())
  useLayoutEffect(() => {
    const owner = session.current
    if (owner.dirty || owner.composing || owner.pending) {
      if (owner.key === bindingKey) owner.update = update
      return
    }
    session.current = fresh()
    setDraft(node.latex)
  }, [bindingKey, node.latex, update])
  const resetCurrent = () => { resumeRequired.current = false; session.current = fresh(); setDraft(node.latex); setError('') }
  const reset = () => {
    const owner = session.current
    if (owner.pending) return
    const failure = owner.failure
    if (!failure) { resetCurrent(); return }
    const raw = owner.raw
    const pending = failure.error.resolveInput('cancel').then(outcome => {
      if (outcome === 'pending') { setError(failure.error.message); return false }
      if (session.current !== owner || owner.raw !== raw) return false
      resetCurrent(); return true
    }, reason => { setError(reason instanceof Error ? reason.message : String(reason)); return false })
      .finally(() => { if (owner.pending === pending) owner.pending = undefined })
    owner.pending = pending
  }
  const commit = (source = session.current.raw, explicit = false): boolean | Promise<boolean> => {
    const owner = session.current
    if (owner.pending) return owner.pending
    if (owner.failure && !explicit) return false
    if (resumeRequired.current || owner.composing) return false
    if (!owner.dirty && source === owner.baseline && !owner.failure) return true
    if (owner.key !== bindingKey || !owner.failure && node.latex !== owner.baseline && node.latex !== source) {
      setError('公式草稿对应的目标或源文已改变；输入保留，请按 Esc 放弃后重试。')
      return false
    }
    let accessibleText: string
    try {
      const parsed = parseDocumentMath(source)
      if (source.includes(FORMULA_SLOT)) return false
      accessibleText = accessibilityAutomatic ? describeDocumentMath(parsed) : node.accessibleText
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
    const serial = owner.serial
    const finish = () => {
      if (session.current !== owner) return true
      owner.failure = undefined
      owner.baseline = source
      owner.dirty = owner.serial !== serial || owner.composing
      setError(''); setInputEpoch(epoch => epoch + 1)
      return !owner.dirty
    }
    const fail = (reason: unknown) => {
      if (isCourseComponentInputFailure(reason)) owner.failure = { error: reason, value: source, bindingKey: owner.key, label: '公式 LaTeX', kind: 'text' }
      setError(reason instanceof Error ? reason.message : String(reason))
      return isCourseComponentInputFailure(reason) ? settleCourseComponentInput(reason).then(outcome => outcome === 'applied' && owner.failure?.error === reason ? finish() : false,
        error => { setError(error instanceof Error ? error.message : String(error)); return false }) : false
    }
    try {
      const failure = owner.failure
      const result = failure ? failure.error.resolveInput('retry').then(outcome => {
        if (outcome === 'pending') { setError(failure.error.message); return false }
        if (session.current !== owner || owner.key !== bindingKey || owner.raw !== source) return false
        if (outcome === 'applied') {
          owner.failure = undefined; owner.baseline = failure.value
          if (source !== failure.value) { setError(''); return false }
          return true
        }
        owner.failure = undefined
        return Promise.resolve(owner.update({ latex: source, accessibleText })).then(() => true)
      }) : owner.update({ latex: source, accessibleText })
      if (!result) return finish()
      const pending = Promise.resolve(result).then(applied => { owner.pending = undefined; return applied === false ? false : finish() }, failure => {
        owner.pending = undefined; return fail(failure)
      })
      owner.pending = pending
      return pending
    } catch (failure) { return fail(failure) }
  }
  usePropertyDraftFlush(() => commit(), {
    hasDirty: () => resumeRequired.current || session.current.dirty || session.current.composing || Boolean(session.current.pending) || Boolean(session.current.failure),
    isComposing: () => session.current.composing,
    inFlight: () => session.current.pending,
    commitFailure: () => session.current.failure,
    readDraft: () => ({ bindingKey: session.current.key, label: '公式 LaTeX', kind: 'text', raw: session.current.raw,
      baseline: session.current.baseline, composing: resumeRequired.current || session.current.composing }),
    restoreDraft: (record, resume) => {
      session.current.key = record.bindingKey; session.current.baseline = record.baseline ?? node.latex
      session.current.raw = record.raw; session.current.dirty = true; resumeRequired.current = record.composing
      setDraft(record.raw)
      if (record.composing) setError('恢复的输入法草稿尚未完成，请继续编辑后再应用。')
      const sameSession = resume?.readDraft()?.bindingKey === bindingKey
      const adoptFailure = () => {
        const failure = sameSession ? resume?.commitFailure?.() : undefined
        session.current.failure = failure?.bindingKey === bindingKey && failure.label === '公式 LaTeX' ? failure : undefined
        if (session.current.failure) setError(session.current.failure.error.message)
      }
      adoptFailure()
      if (sameSession && resume?.pending) {
        const pending = resume.pending.then(ready => {
          if (session.current.pending !== pending) return ready
          session.current.pending = undefined; adoptFailure()
          const previous = resume.readDraft(); if (previous?.baseline !== undefined) session.current.baseline = previous.baseline
          if (ready && session.current.raw === session.current.baseline) session.current.dirty = false
          setInputEpoch(epoch => epoch + 1)
          return !session.current.dirty && !session.current.failure
        })
        session.current.pending = pending
      }
    },
  })
  return <><FormulaAuthoringEditor node={node} latexSource={node.latex} draftSource={draft}
    onCommit={() => { throw new Error('公式属性保留正式 LaTeX 源文') }}
    onCommitLatex={source => { void commit(source, true) }} onCancel={reset}
    onBeginEdit={() => { if (!session.current.dirty && !session.current.composing && !session.current.pending) session.current = fresh() }}
    onDraftChange={next => {
      resumeRequired.current = false; session.current.raw = next.source; session.current.dirty = next.source !== session.current.baseline
      session.current.serial++; setDraft(next.source); setError('')
    }}
    onCompositionChange={composing => { resumeRequired.current = false; session.current.composing = composing; setInputEpoch(epoch => epoch + 1) }} />
    {error && <p role="alert" className="property-hint">{error}</p>}</>
}

function FormulaProperties({ node, update, formulaAuthoring }: {
  formulaAuthoring?: FormulaAuthoringBinding
  node: PropertiesFormulaView
  update(patch: PropertiesPatch): void | Promise<void>
}) {
  const generatedAccessibleText = node.latex === undefined
    ? node.ast ? formulaAstToAccessibleText(node.ast) : node.accessibleText
    : describeDocumentMath(parseDocumentMath(node.latex))
  const normalizeAccessibleText = (value: string) => value.replace(/\s+/gu, '')
  const accessibilityAutomatic = normalizeAccessibleText(node.accessibleText) ===
    normalizeAccessibleText(generatedAccessibleText)

  return (
    <section className="property-section" data-testid="formula-properties">
      <h3 className="property-title"><Sigma size={14} />公式</h3>
      {node.latex !== undefined && !formulaAuthoring ? <FormalFormulaPropertyEditor node={{ ...node, latex: node.latex }} update={update} accessibilityAutomatic={accessibilityAutomatic} /> : <FormulaAuthoringEditor
        node={node}
        latexSource={node.latex}
        onCommitLatex={(latex, accessibleText) => update({ latex, accessibleText })}
        onCommit={(ast, accessibleText) => update({
          ast,
          accessibleText,
        } as PropertiesPatch)}
        {...formulaAuthoring}
      />}
      <BufferedInput
        label="无障碍描述"
        value={node.accessibleText}
        onCommit={(accessibleText) => update({ accessibleText } as PropertiesPatch)}
      />
      <div className="formula-accessibility-status">
        <span className={accessibilityAutomatic
          ? 'formula-accessibility-status__automatic'
          : 'formula-accessibility-status__custom'}>
          {accessibilityAutomatic ? '随公式自动更新' : '使用自定义描述'}
        </span>
        {!accessibilityAutomatic && (
          <button
            type="button"
            className="text-button"
            onClick={() => update({
              accessibleText: generatedAccessibleText,
            } as PropertiesPatch)}
          >
            恢复自动描述
          </button>
        )}
      </div>
      <p className="property-hint">
        {accessibilityAutomatic
          ? '当公式结构改变时，读屏和检索描述会在同一次提交中更新。'
          : '自定义描述不会被覆盖；修改公式后请复核它是否仍然准确。'}
      </p>
      <BufferedInput
        label="公式字号"
        type="number"
        min={12}
        max={200}
        value={node.style.fontSize}
        onCommit={(fontSize) => update({
          style: { fontSize: Number(fontSize) },
        } as PropertiesPatch)}
      />
      <ColorInput
        id="formula-color"
        previewPatch={color => ({ style: { color } })}
        label="公式颜色"
        value={node.style.color}
        onChange={(color) => update({ style: { color } } as PropertiesPatch)}
      />
      <div className="form-field">
        <label>水平对齐</label>
        <div className="segmented-control">
          {([
            ['left', '左对齐', AlignLeft],
            ['center', '居中', AlignCenter],
            ['right', '右对齐', AlignRight],
          ] as Array<[TextAlign, string, typeof AlignLeft]>).map(([value, label, Icon]) => (
            <button
              type="button"
              key={value}
              aria-label={`公式${label}`}
              title={label}
              className={`segment-button${node.style.align === value ? ' segment-button--active' : ''}`}
              onClick={() => update({ style: { align: value } } as PropertiesPatch)}
            >
              <Icon size={15} />
            </button>
          ))}
        </div>
      </div>
      <p className="property-hint">
        PPTX 会按当前共享渲染结果静态化，Formula ID 和无障碍描述仍会保留。
      </p>
    </section>
  )
}

function EditSvgButton({ open }: { open: OpenSvg }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<ReturnType<OpenSvg>>()
  const [error, setError] = useState('')
  useLayoutEffect(() => { if (draft) dialog.current?.showModal() }, [draft])
  const close = () => setDraft(undefined)
  return <>
    <button type="button" className="secondary-button" onClick={() => {
      try { setDraft(open()); setError('') }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    }}>编辑 SVG</button>
    {error && <p role="alert">{error}</p>}
    {draft && createPortal(<dialog ref={dialog} aria-label="编辑 SVG" onCancel={close}
      style={{ width: '92vw', height: '88vh', margin: 'auto', padding: 0, border: 0, borderRadius: 12 }}
      onKeyDown={event => event.stopPropagation()}>
      <SvgSourceEditor source={draft.source} onClose={close} onApply={async source => {
        await draft.onApply(source)
        close()
      }} />
    </dialog>, document.body)}
  </>
}

export function ImageProperties({ node, update, onReplaceImage, onTransformImage, imageAsset, openSvg }: {
  openSvg?: OpenSvg
  node: PropertiesImageView
  update(patch: PropertiesPatch): void
  onReplaceImage(): void
  onTransformImage?: (operations: readonly ImageTransformOperation[]) => Promise<void>
  imageAsset?: ComponentAsset
}) {
  const replaceSafeArea = (
    index: number,
    patch: Partial<ImageNode['safeAreas'][number]>,
  ) => update({
    safeAreas: node.safeAreas.map((area, areaIndex) => (
      areaIndex === index ? { ...area, ...patch } : area
    )),
  })
  return (
    <section className="property-section">
      <h3 className="property-title"><ImageIcon size={14} />图片</h3>
      <button type="button" className="secondary-button" style={{ width: '100%', marginBottom: 12 }} onClick={onReplaceImage}><ImageIcon size={14} />替换图片</button>
      {openSvg && imageAsset && (imageAsset.mimeType === 'image/svg+xml' || (!imageAsset.mimeType && /\.svg$/i.test(imageAsset.filename ?? imageAsset.path))) &&
        <EditSvgButton open={openSvg} />}
      {node.originalAssetId && <button type="button" className="secondary-button"
        disabled={node.assetId === node.originalAssetId && Object.values(node.crop).every(value => value === 0)}
        onClick={() => update({ assetId: node.originalAssetId, crop: { left: 0, top: 0, right: 0, bottom: 0 } })}>恢复原图</button>}
      <SelectField<ImageFit> label="显示方式" value={node.fit} options={[{ value: 'contain', label: '适应（完整显示）' }, { value: 'cover', label: '填充（允许裁剪）' }, { value: 'stretch', label: '拉伸' }]} onChange={(fit) => update({ fit })} />
      <ToggleRow label="保持宽高比" checked={node.preserveAspectRatio} onChange={(preserveAspectRatio) => update({ preserveAspectRatio })} />
      <div className="button-row">
        <button type="button" className={`secondary-button${node.flipX ? ' secondary-button--active' : ''}`} onClick={() => update({ flipX: !node.flipX })}><FlipHorizontal2 size={14} />水平翻转</button>
        <button type="button" className={`secondary-button${node.flipY ? ' secondary-button--active' : ''}`} onClick={() => update({ flipY: !node.flipY })}><FlipVertical2 size={14} />垂直翻转</button>
      </div>
      <p className="property-hint">源图裁剪（从对应边缘裁去）</p>
      <RangeField label="左裁剪" value={node.crop.left * 100} min={0} max={(0.98 - node.crop.right) * 100} suffix="%" onChange={(left) => update({ crop: { left: left / 100 } })} />
      <RangeField label="右裁剪" value={node.crop.right * 100} min={0} max={(0.98 - node.crop.left) * 100} suffix="%" onChange={(right) => update({ crop: { right: right / 100 } })} />
      <RangeField label="上裁剪" value={node.crop.top * 100} min={0} max={(0.98 - node.crop.bottom) * 100} suffix="%" onChange={(top) => update({ crop: { top: top / 100 } })} />
      <RangeField label="下裁剪" value={node.crop.bottom * 100} min={0} max={(0.98 - node.crop.top) * 100} suffix="%" onChange={(bottom) => update({ crop: { bottom: bottom / 100 } })} />
      <button
        type="button"
        className="secondary-button"
        style={{ width: '100%', marginBottom: 8 }}
        disabled={Object.values(node.crop).every((value) => value === 0)}
        onClick={() => update({ crop: { left: 0, top: 0, right: 0, bottom: 0 } })}
      >
        重置裁剪
      </button>
      {node.fit !== 'stretch' && (
        <>
          <RangeField label={node.fit === 'cover' ? '填充焦点 X' : '框内位置 X'} value={node.cropX * 100} min={0} max={100} suffix="%" onChange={(cropX) => update({ cropX: cropX / 100 })} />
          <RangeField label={node.fit === 'cover' ? '填充焦点 Y' : '框内位置 Y'} value={node.cropY * 100} min={0} max={100} suffix="%" onChange={(cropY) => update({ cropY: cropY / 100 })} />
        </>
      )}
      <RangeField label="圆角" value={node.cornerRadius} min={0} max={node.width && node.height ? Math.min(node.width, node.height) / 2 : Math.max(200, node.cornerRadius)} suffix="px" onChange={(cornerRadius) => update({ cornerRadius })} />
      <SelectField<FeatherMode> label="羽化形状" value={node.feather.mode} options={[{ value: 'rectangle', label: '矩形边缘' }, { value: 'ellipse', label: '椭圆/径向' }]} onChange={(mode) => update({ feather: { mode } })} />
      <RangeField label="羽化强度" value={node.feather.amount} min={0} max={100} suffix="%" onChange={(amount) => update({ feather: { amount } })} />
      {node.filters && <>
        <RangeField label="亮度" value={node.filters.brightness * 100} min={0} max={300} suffix="%" onChange={brightness => update({ filters: { brightness: brightness / 100 } })} />
        <RangeField label="对比度" value={node.filters.contrast * 100} min={0} max={300} suffix="%" onChange={contrast => update({ filters: { contrast: contrast / 100 } })} />
        <RangeField label="饱和度" value={node.filters.saturation * 100} min={0} max={300} suffix="%" onChange={saturation => update({ filters: { saturation: saturation / 100 } })} />
        <RangeField label="灰度" value={node.filters.grayscale * 100} min={0} max={100} suffix="%" onChange={grayscale => update({ filters: { grayscale: grayscale / 100 } })} />
        <RangeField label="模糊" value={node.filters.blur} min={0} max={30} suffix="px" onChange={blur => update({ filters: { blur } })} />
      </>}
      {onTransformImage&&<ImagePixelTransformProperties key={node.assetId} asset={imageAsset} transform={onTransformImage}/>}
      <div className="property-subsection-header">
        <div>
          <strong>图片安全区</strong>
          <small>只在编辑器中显示，不进入成品画面</small>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={node.safeAreas.length >= 16}
          onClick={() => update({
            safeAreas: [...node.safeAreas, {
              id: `safe_area_${nanoid(10)}`,
              label: `安全区 ${node.safeAreas.length + 1}`,
              x: 0.1,
              y: 0.1,
              width: 0.8,
              height: 0.8,
            }],
          })}
        >
          添加安全区
        </button>
      </div>
      {node.safeAreas.map((area, index) => (
        <div className="safe-area-card" key={area.id}>
          <PropertyDraftFieldBoundary fieldKey={['safeArea',area.id]}>
          <div className="safe-area-card__header">
            <BufferedInput
              label={`安全区 ${index + 1} 名称`}
              value={area.label}
              onCommit={(label) => replaceSafeArea(index, { label })}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`删除安全区 ${area.label}`}
              onClick={() => update({
                safeAreas: node.safeAreas.filter((_, areaIndex) => areaIndex !== index),
              })}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <RangeField label="左侧位置" value={area.x * 100} min={0} max={(1 - area.width) * 100} suffix="%" onChange={(x) => replaceSafeArea(index, { x: x / 100 })} />
          <RangeField label="顶部位置" value={area.y * 100} min={0} max={(1 - area.height) * 100} suffix="%" onChange={(y) => replaceSafeArea(index, { y: y / 100 })} />
          <RangeField label="安全区宽度" value={area.width * 100} min={1} max={(1 - area.x) * 100} suffix="%" onChange={(width) => replaceSafeArea(index, { width: width / 100 })} />
          <RangeField label="安全区高度" value={area.height * 100} min={1} max={(1 - area.y) * 100} suffix="%" onChange={(height) => replaceSafeArea(index, { height: height / 100 })} />
          </PropertyDraftFieldBoundary>
        </div>
      ))}
    </section>
  )
}

export function VideoProperties({
  node,
  update,
  diagnostics = [],
  onOpenAutomation,
}: {
  node: VideoNode
  update(patch: PropertiesPatch): void
  diagnostics?: readonly string[]
  onOpenAutomation?(): void
}) {
  return (
    <section className="property-section">
      <h3 className="property-title"><Video size={14} />视频</h3>
      <SelectField<ImageFit>
        label="显示方式"
        value={node.fit}
        options={[
          { value: 'contain', label: '适应（完整显示）' },
          { value: 'cover', label: '填充（允许裁剪）' },
          { value: 'stretch', label: '拉伸' },
        ]}
        onChange={(fit) => update({ fit })}
      />
      <ToggleRow label="进入时自动播放" checked={node.autoplay} onChange={(autoplay) => update({ autoplay })} />
      <ToggleRow label="循环播放" checked={node.loop} onChange={(loop) => update({ loop })} />
      <ToggleRow label="视频自身静音" checked={node.muted} onChange={(muted) => update({ muted })} />
      <ToggleRow label="点击切换播放/暂停" checked={node.clickToToggle} onChange={(clickToToggle) => update({ clickToToggle })} />
      <ToggleRow label="显示画布播放控件" checked={node.showControls} onChange={(showControls) => update({ showControls })} />
      <RangeField label="视频音量" value={node.volume * 100} min={0} max={100} suffix="%" onChange={(volume) => update({ volume: volume / 100 })} />
      <BufferedInput label="播放速度" type="number" min={0.25} max={4} step={0.25} value={node.playbackRate} onCommit={(playbackRate) => update({ playbackRate: Number(playbackRate) })} />
      <BufferedInput label="开始时间（秒）" type="number" min={0} step={0.1} value={node.startTime} onCommit={(startTime) => update({ startTime: Number(startTime) })} />
      <BufferedInput label="结束时间（秒，0 表示结尾）" type="number" min={0} step={0.1} value={node.endTime ?? 0} onCommit={(endTime) => update({ endTime: Number(endTime) > 0 ? Number(endTime) : null })} />
      <SelectField<VideoNode['backgroundAudioMode']>
        label="播放时背景音乐"
        value={node.backgroundAudioMode}
        options={[
          { value: 'none', label: '不处理' },
          { value: 'duck', label: '自动降低' },
          { value: 'pause', label: '暂停并恢复' },
          { value: 'stop', label: '停止' },
        ]}
        onChange={(backgroundAudioMode) => update({ backgroundAudioMode })}
      />
      {diagnostics.map((message) => (
        <p key={message} className="property-hint" role="alert">{message}</p>
      ))}
      {onOpenAutomation && (
        <button
          type="button"
          className="secondary-button"
          onClick={onOpenAutomation}
        >
          <Workflow size={14} />配置视频规则
        </button>
      )}
      <p className="property-hint">编辑画布只显示视频封面；真实播放请使用“当前位置试运行”或“整课预览”。PDF/PPTX 会静态化为封面。</p>
    </section>
  )
}

function compositionSpacingValue(value: string): string | number {
  return value !== '' && Number.isFinite(Number(value)) ? Number(value) : value
}

function compositionSpacingError(property: 'gap' | 'padding', value: string): string | null {
  const spacing = compositionSpacingValue(value)
  if (typeof spacing === 'number' && spacing < 0) return '间距不能小于 0；输入已保留。'
  const cssValue = typeof spacing === 'number' ? `${spacing}px` : spacing
  return cssValue && typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.supports(property, cssValue)
    ? '请输入有效的间距，如 24px 或 12px 24px；输入已保留。' : null
}

export function SlideNativeTypeFields({
  node,
  update,
  contentEditingEnabled,
  linked,
  spatialMode,
  flowLayoutEditingEnabled = false,
  videoDiagnostics,
  onReplaceImage,
  onOpenAutomation,
  textCommands,
  draftBindingKey,
  tableCommands,
  chartCommands,
  formulaAuthoring,
  onTransformImage,
  openSvg,
  imageAsset,
}: {
  formulaAuthoring?: FormulaAuthoringBinding
  node: PropertiesItemView
  update(patch: PropertiesPatch): void
  contentEditingEnabled: boolean
  linked?: boolean
  spatialMode: boolean
  flowLayoutEditingEnabled?: boolean
  videoDiagnostics: readonly string[]
  onReplaceImage(): void
  onTransformImage?: (operations: readonly ImageTransformOperation[]) => Promise<void>
  openSvg?: OpenSvg
  imageAsset?: ComponentAsset
  onOpenAutomation?: () => void
  textCommands: SlideNativeTextCommands
  draftBindingKey: string
  tableCommands: NativeTablePropertiesCommands | null
  chartCommands: ChartPropertiesCommands | null
}) {
  if (node.type === 'container') return <ContainerProperties node={node} update={update} />
  if (node.type === 'composition') {
    const layoutStyle = flowLayoutEditingEnabled ? node.layoutStyle : undefined
    return (
    <section className="property-section">
      <h3 className="property-title">{layoutStyle ? '组合排版' : '组合内容'}</h3>
      {layoutStyle ? <>
        <BufferedInput label="子项间距" value={layoutStyle.gap} allowEmpty placeholder="如 24px"
          validate={value => compositionSpacingError('gap', value)}
          onCommit={value => update({ layoutStyle: { gap: compositionSpacingValue(value) } })} />
        <BufferedInput label="内边距" value={layoutStyle.padding} allowEmpty placeholder="如 12px 24px"
          validate={value => compositionSpacingError('padding', value)}
          onCommit={value => update({ layoutStyle: { padding: compositionSpacingValue(value) } })} />
        <p className="property-hint">数字按像素计算。也可保留 calc、clamp 等表达式；内边距支持上、右、下、左四边设置。</p>
      </> : <p className="property-hint">这里调整组合的整体位置、尺寸与透明度；内部文字、图像和布局通过组合内容编辑入口修改。</p>}
    </section>
    )
  }
  return (
    <>
      {node.type === 'text' && (
        <TextProperties
          node={node}
          update={update}
          linked={linked}
          contentEditingEnabled={contentEditingEnabled}
          textCommands={textCommands}
        />
      )}
      {node.type === 'formula' && (
        <FormulaProperties node={node} update={update} formulaAuthoring={formulaAuthoring} />
      )}
      {node.type === 'image' && (
        <ImageProperties node={node} update={update} onReplaceImage={onReplaceImage} onTransformImage={onTransformImage} imageAsset={imageAsset} openSvg={openSvg} />
      )}
      {node.type === 'video' && (
        <VideoProperties
          node={node}
          update={update}
          diagnostics={videoDiagnostics}
          onOpenAutomation={onOpenAutomation}
        />
      )}
      {node.type === 'shape' && (
        <SharedShapeProperties node={node} update={update} />
      )}
      {node.type === 'table' && tableCommands && (
        <NativeTableProperties
          node={node}
          bindingKey={draftBindingKey}
          commands={tableCommands}
        />
      )}
      {node.type === 'chart' && chartCommands && (
        <ChartProperties
          node={node}
          bindingKey={draftBindingKey}
          linked={linked}
          commands={chartCommands}
        />
      )}
    </>
  )
}

export function SlideNativeNotices({
  notices,
  onClearPresentationOverride,
}: {
  notices: SlideNativeNoticesView
  onClearPresentationOverride(): void
}) {
  return (
    <>
      {notices.surfaceBaseEditing && (
        <section
          className="state-editing-notice"
          data-testid="slide-surface-base-editing-notice"
        >
          <Layers3 size={15} />
          <div>
            <strong>表面共享基础值</strong>
            <span>修改会影响此 Slide 表面的所有场景，不会创建命名状态覆盖。</span>
          </div>
        </section>
      )}
      {notices.sceneOwner && (
        <section className={`state-editing-notice${notices.presentationStateName ? ' state-editing-notice--override' : ''}`}>
          <Layers3 size={15} />
          <div>
            <strong>{notices.presentationStateName ? `状态：${notices.presentationStateName}` : '母版'}</strong>
            <span>{notices.presentationStateName
              ? notices.stateOverrideApplied
                ? '此元素已有当前状态覆盖。'
                : '当前继承母版的值；修改后会创建状态覆盖。'
              : '修改母版元素会影响所有继承它的状态。'}</span>
          </div>
          {notices.presentationStateName && notices.stateOverrideApplied && (
            <button
              type="button"
              className="state-editing-notice__clear"
              onClick={onClearPresentationOverride}
            >
              恢复母版值
            </button>
          )}
        </section>
      )}
    </>
  )
}

export function SlideNativePropertiesPanel({
  context,
  afterCommon,
}: {
  context: SlideNativePropertiesContext
  afterCommon?: ReactNode
}) {
  const {
    view: node,
    commands,
    notices,
    animation,
    interaction,
    globalInteraction,
    component,
    spatialMode,
    flowOrSpatial,
    editingScopeGlobal,
    contentEditingEnabled,
    videoDiagnostics,
  } = context
  const update = commands.patch
  return (
    <NativeColorPreviewContext.Provider value={commands.preview}>
    <PropertyDraftBoundary
      bindingKey={context.draftBindingKey}
      onStale={() => context.onFeedback({
        kind: 'error',
        message: '属性草稿对应的编辑目标已经改变，请按 Esc 放弃草稿后重试。',
      })}
    >
      <SlideNativeNotices
        notices={notices}
        onClearPresentationOverride={commands.clearPresentationOverride}
      />
      {context.workbook && <EmbeddedWorkbookProperties context={context.workbook} />}
      {context.fileSource && <EmbeddedOfficeSource key={context.fileSource.key} source={context.fileSource} name={node.name} />}
      {context.office && <EmbeddedOfficeProperties key={'office-' + context.draftBindingKey} context={context.office} />}
      {context.design && <EmbeddedDesignProperties key={'design-' + context.draftBindingKey} context={context.design} />}
      {context.trialFigure && <TrialFigureProperties trial={context.trialFigure} />}
      {context.lessonPath && <LessonPathProperties key={context.draftBindingKey} context={context.lessonPath} />}
      {context.tableLink && <TableLinkNotice link={context.tableLink} locked={node.locked} />}
      <CommonNodeProperties node={node} frameLink={context.frameLink} update={update} showGeometryFields={context.frameEditingEnabled !== false}
        showDimensions={(context.frameDimensionsEditingEnabled ?? context.frameEditingEnabled) !== false} />
      {animation && <ComponentMotionProperties context={animation} />}
      {afterCommon}
      {context.clickNavigation && <ComponentClickNavigationProperties key={context.draftBindingKey} context={context.clickNavigation} />}
      {node.type === 'input' && commands.input && <SlideInputProperties
        key={context.draftBindingKey} node={node} commands={commands.input} patch={update}
      />}
      <SlideNativeTypeFields
        node={node}
        update={update}
        linked={Boolean(context.tableLink)}
        contentEditingEnabled={contentEditingEnabled}
        spatialMode={spatialMode}
        flowLayoutEditingEnabled={context.flowLayoutEditingEnabled}
        videoDiagnostics={videoDiagnostics}
        onReplaceImage={commands.replaceImage}
        onTransformImage={commands.transformImage}
        openSvg={commands.openSvg}
        imageAsset={node.type==='image'?component?.assets[node.assetId]:undefined}
        onOpenAutomation={!notices.surfaceBaseEditing
          ? commands.openAutomation
          : undefined}
        textCommands={commands.text}
        draftBindingKey={context.draftBindingKey}
        tableCommands={commands.table}
        chartCommands={commands.chart}
      />
      {flowOrSpatial && !context.clickNavigation && (
        <FlowSpatialInteractionUnavailableSection
          editingScopeGlobal={editingScopeGlobal}
          onOpenAutomation={commands.openProfessionalAutomation}
        />
      )}
      {globalInteraction && (
        <InteractionEditor {...globalInteraction} />
      )}
      {node.type === 'external-component' && !context.workbook && !context.office && !context.design && (
        <>
          <section className="property-section">
            <h3 className="property-title"><Box size={14} />外部组件</h3>
            <div className="form-field"><label>组件名称</label><div className="readonly-value">{component?.definition.title ?? node.name}</div></div>
            <div className="form-field"><label>组件 ID</label><div className="readonly-value">{node.component.packageId}</div></div>
            <div className="form-field"><label>版本</label><div className="readonly-value">{node.component.version}</div></div>
          </section>
          {component && (
            <ComponentPropertiesEditor
              definition={component.definition}
              node={component.instance}
              assets={component.assets}
              onChange={component.onChange}
              onPreview={component.onPreview}
            />
          )}
        </>
      )}
      {interaction && (
        <InteractionEditor {...interaction} />
      )}
      {context.runtime && <RuntimePropertiesPanel context={context.runtime} />}
    </PropertyDraftBoundary>
    </NativeColorPreviewContext.Provider>
  )
}
