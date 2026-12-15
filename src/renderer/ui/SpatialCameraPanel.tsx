import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ComponentInstance, ComponentSpatialAuthoring, ComponentSpatialPose } from '../../shared/contracts/component-platform'
type SpatialCameraFrame = ComponentSpatialAuthoring['frames'][number]
type SpatialCameraPose = ComponentSpatialPose
type SpatialPathDocument = NonNullable<ComponentSpatialAuthoring['paths']>[number]
type SpatialSemanticZoomRule = NonNullable<ComponentSpatialAuthoring['semanticZoom']>[number]
import { BufferedInput, PropertyDraftBoundary } from './properties/PropertyControls'

const EMPTY_DRAFT_BINDINGS: ReadonlyMap<string, string> = new Map()

export interface SpatialCameraPanelProps {
  readonly surfaceTitle: string
  readonly frames: readonly SpatialCameraFrame[]
  readonly home: SpatialCameraPose
  readonly sessionCamera: SpatialCameraPose | null
  readonly activeCameraFrameId: string | null
  readonly showCameraFrames: boolean
  readonly worldInstances: readonly ComponentInstance[]
  readonly paths?: readonly SpatialPathDocument[]
  readonly playbackPathId?: string | null
  readonly defaultPathId?: string | null
  readonly semanticZoomRules: readonly SpatialSemanticZoomRule[]
  readonly disabled?: boolean
  readonly sessionCameraLabel?: string
  readonly disabledReason?: string
  readonly draftBindingKey?: string
  readonly frameDraftBindings?: ReadonlyMap<string, string>
  readonly semanticRuleDraftBindings?: ReadonlyMap<string, string>
  readonly onDraftStale?: () => void
  readonly onShowCameraFramesChange: (show: boolean) => void
  readonly onAddFrame: () => void
  readonly onRenameFrame: (frameId: string, name: string) => void
  readonly onReorderFrame: (frameId: string, toIndex: number) => void
  readonly onDeleteFrame: (frameId: string) => void
  readonly onSetHome: () => void
  readonly onUpdateActiveFromSession?: () => void
  readonly onUpdateFrameTarget?: (frameId: string, instanceId: string | null) => void
  readonly onActivateFrame: (frameId: string) => void
  readonly onFitWorldContent?: (scope?: 'visible' | 'all') => void
  readonly onPlaybackPathIdChange?: (pathId: string | null) => void
  readonly onDefaultPathIdChange?: (pathId: string | null) => void
  readonly onEditPath?: (pathId: string) => void
  readonly onAddSemanticZoomRule: (rule: {
    instanceIds: string[]
    minZoom: number
    maxZoom: number
    visible: boolean
  }) => unknown | Promise<unknown>
  readonly onUpdateSemanticZoomRule: (
    ruleId: string,
    patch: Partial<Omit<SpatialSemanticZoomRule, 'id'>>,
  ) => void
  readonly onDeleteSemanticZoomRule: (ruleId: string) => void
}

/**
 * Lightweight camera / semantic-zoom section. R5-Z must mount this *inside*
 * Properties as a page-level segment. Do not import into App / RightSidebar
 * as a replacement for element Properties.
 */
export function SpatialCameraPanel({
  surfaceTitle,
  frames,
  home,
  sessionCamera,
  activeCameraFrameId,
  showCameraFrames,
  worldInstances,
  paths = [],
  playbackPathId = null,
  defaultPathId = null,
  semanticZoomRules,
  disabled = false,
  sessionCameraLabel,
  disabledReason,
  draftBindingKey = 'spatial-camera-unbound',
  frameDraftBindings = EMPTY_DRAFT_BINDINGS,
  semanticRuleDraftBindings = EMPTY_DRAFT_BINDINGS,
  onDraftStale = () => undefined,
  onShowCameraFramesChange,
  onAddFrame,
  onRenameFrame,
  onReorderFrame,
  onDeleteFrame,
  onSetHome,
  onUpdateActiveFromSession,
  onUpdateFrameTarget,
  onActivateFrame,
  onFitWorldContent,
  onPlaybackPathIdChange,
  onDefaultPathIdChange,
  onEditPath,
  onAddSemanticZoomRule,
  onUpdateSemanticZoomRule,
  onDeleteSemanticZoomRule,
}: SpatialCameraPanelProps) {
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null)
  const [ruleLayerItemIds, setRuleLayerItemIds] = useState<string[]>([])
  const [ruleMinZoom, setRuleMinZoom] = useState('0')
  const [ruleMaxZoom, setRuleMaxZoom] = useState('1')
  const [ruleVisible, setRuleVisible] = useState(true)
  const [ruleError, setRuleError] = useState('')
  const [addingRule, setAddingRule] = useState(false)

  useEffect(() => {
    setRuleLayerItemIds([])
    setRuleMinZoom('0')
    setRuleMaxZoom('1')
    setRuleVisible(true)
  }, [draftBindingKey])

  const layerLabel = (instanceId: string): string => {
    const instance = worldInstances.find(candidate => candidate.id === instanceId)
    if (instance?.name?.trim()) return instance.name
    const data = instance?.data
    return data && typeof data === 'object' && !Array.isArray(data) && typeof data.title === 'string' ? data.title : instanceId
  }

  const defaultPath = paths.find(path => path.id === defaultPathId)
  const routeLabels = defaultPath?.instanceIds?.length ? defaultPath.instanceIds.map(layerLabel)
    : defaultPath?.frameIds.map(id => frames.find(frame => frame.id === id)?.title ?? id)
  const parsedRuleMinZoom = Number(ruleMinZoom)
  const parsedRuleMaxZoom = Number(ruleMaxZoom)
  const canAddRule = ruleLayerItemIds.length > 0
    && Number.isFinite(parsedRuleMinZoom)
    && Number.isFinite(parsedRuleMaxZoom)
    && parsedRuleMinZoom >= 0
    && parsedRuleMaxZoom > 0
    && parsedRuleMinZoom < parsedRuleMaxZoom

  const moveFrameToward = (frameId: string, direction: -1 | 1) => {
    const orderedIds = frames.map((frame) => frame.id)
    const fromIndex = orderedIds.indexOf(frameId)
    const neighborId = fromIndex >= 0 ? orderedIds[fromIndex + direction] : undefined
    if (fromIndex < 0 || !neighborId) return
    const toIndex = orderedIds.indexOf(neighborId)
    if (toIndex < 0) return
    onReorderFrame(frameId, toIndex)
  }

  return (
    <section className="property-section" aria-label="镜头调度">
      <h3 className="property-title">镜头调度</h3>
      <p className="property-hint">
        「{surfaceTitle}」的镜头随课程保存。平移和缩放只影响当前画面。选中画布上的对象，可以直接添加跟随镜头。
      </p>
      {sessionCameraLabel && (
        <p className="property-hint">当前会话画面：{sessionCameraLabel}</p>
      )}
      {disabled && disabledReason && (
        <p className="property-hint" role="status">{disabledReason}</p>
      )}

      <label className="property-hint">
        <input
          type="checkbox"
          aria-label="显示已保存镜头框"
          disabled={disabled}
          checked={showCameraFrames}
          onChange={(event) => onShowCameraFramesChange(event.currentTarget.checked)}
        />
        显示已保存镜头框（当前示意框始终显示）
      </label>

      <div className="form-field">
        <label htmlFor="spatial-default-path">默认播放路线</label>
        <select id="spatial-default-path" className="form-input" aria-label="默认播放路线"
          disabled={disabled || !onDefaultPathIdChange} value={defaultPathId ?? ''}
          onChange={event => onDefaultPathIdChange?.(event.currentTarget.value || null)}>
          <option value="">按镜头顺序</option>
          {paths.map(path => <option value={path.id} key={path.id}>{path.title ?? path.id}</option>)}
        </select>
        {defaultPath && <>
          <p className="property-hint">{routeLabels?.join(' → ') || '这条路线还没有停靠点'}</p>
          {onEditPath && <button type="button" className="secondary-button" disabled={disabled}
            onClick={() => onEditPath(defaultPath.id)}>编辑默认路线</button>}
        </>}
        <p className="property-hint">试运行和预览使用这条路线。</p>
      </div>
      <div className="form-field">
        <label htmlFor="spatial-playback-path">临时查看路径（仅编辑）</label>
        <select
          id="spatial-playback-path"
          className="form-input"
          aria-label="临时查看路径"
          disabled={disabled || !onPlaybackPathIdChange}
          value={playbackPathId ?? ''}
          onChange={(event) => onPlaybackPathIdChange?.(event.currentTarget.value || null)}
        >
          <option value="">按镜头顺序</option>
          {paths.map((path) => (
            <option value={path.id} key={path.id}>{(path.title ?? path.id)}</option>
          ))}
        </select>
      </div>

      <button
        type="button"
        className="secondary-button"
        disabled={disabled || !sessionCamera}
        onClick={onAddFrame}
      >
        <Plus size={14} />从当前画面添加镜头
      </button>
      {onUpdateActiveFromSession && (
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || !sessionCamera || !activeCameraFrameId}
          onClick={onUpdateActiveFromSession}
        >
          将当前画面保存为固定镜头
        </button>
      )}
      <button type="button" className="secondary-button" disabled={disabled || !sessionCamera} onClick={onSetHome}>
        将当前画面设为初始视图
      </button>
      <p className="property-hint">
        初始自由视图　x {Math.round(home.x)} y {Math.round(home.y)} · {Math.round(home.zoom * 100)}%{home.rotation ? ` · 旋转 ${Math.round(home.rotation)}°` : ''}。不改变播放路线。
      </p>
      {onFitWorldContent && <div className="button-row">
        <button
          type="button"
          className="secondary-button"
          disabled={disabled}
          onClick={() => onFitWorldContent('visible')}
        >
          适配可见内容
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled}
          onClick={() => onFitWorldContent('all')}
        >
          适配全部内容
        </button>
      </div>}

      <p className="property-hint">全部镜头 · 上移和下移不改变命名路线的顺序。</p>
      {frames.map((frame) => (
        <div className="form-field" key={frame.id} data-frame-id={frame.id}>
          {editingFrameId === frame.id ? (
            <PropertyDraftBoundary
              bindingKey={frameDraftBindings.get(frame.id) ?? draftBindingKey}
              onStale={onDraftStale}
            >
              <BufferedInput
                label={`重命名镜头 ${(frame.title ?? frame.id)}`}
                disabled={disabled}
                value={(frame.title ?? frame.id)}
                onCommit={(name) => {
                  onRenameFrame(frame.id, name)
                  setEditingFrameId(null)
                }}
              />
            </PropertyDraftBoundary>
          ) : (
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => onActivateFrame(frame.id)}
            >
              {activeCameraFrameId === frame.id ? '当前 · ' : ''}{(frame.title ?? frame.id)}
            </button>
          )}
          <p className="property-hint">
            {frame.targetInstanceId ? '固定画面备份　' : ''}x {Math.round(frame.pose.x)} y {Math.round(frame.pose.y)} · {Math.round(frame.pose.zoom * 100)}%
            {frame.pose.rotation ? ` · 旋转 ${Math.round(frame.pose.rotation)}°` : ''}
            {!frame.targetInstanceId && ' · 固定画面'}
          </p>
          {onUpdateFrameTarget && <label className="form-field">
            <span>跟随对象</span>
            <select className="form-input" aria-label={`镜头跟随对象 ${frame.title ?? frame.id}`} disabled={disabled}
              value={frame.targetInstanceId ?? ''} onChange={event => onUpdateFrameTarget(frame.id, event.currentTarget.value || null)}>
              <option value="">固定画面</option>
              {worldInstances.map(instance => <option key={instance.id} value={instance.id}>{layerLabel(instance.id)}</option>)}
            </select>
          </label>}
          <div className="button-row">
            <button type="button" className="secondary-button" disabled={disabled}
              aria-label={`重命名镜头 ${frame.title ?? frame.id}`}
              onClick={() => setEditingFrameId(frame.id)}>重命名</button>
            <button type="button" className="secondary-button secondary-button--danger" disabled={disabled}
              aria-label={`删除镜头 ${frame.title ?? frame.id}`}
              onClick={() => onDeleteFrame(frame.id)}><Trash2 size={14} />删除</button>
            <button type="button" className="secondary-button" disabled={disabled || frame.id === frames[0]?.id}
              aria-label={`上移镜头 ${frame.title ?? frame.id}`}
              onClick={() => moveFrameToward(frame.id, -1)}>上移</button>
            <button type="button" className="secondary-button" disabled={disabled || frame.id === frames[frames.length - 1]?.id}
              aria-label={`下移镜头 ${frame.title ?? frame.id}`}
              onClick={() => moveFrameToward(frame.id, 1)}>下移</button>
          </div>
        </div>
      ))}

      <details className="simple-advanced-properties">
        <summary>语义缩放</summary>
        <p className="property-hint">
          只改变当前缩放下的可见/细节策略，不会删除图层，也不会改动选区。
        </p>
        {worldInstances.length === 0 ? (
          <p className="property-hint">当前空间表面还没有可参与语义缩放的世界图层。</p>
        ) : worldInstances.map((item) => (
          <label className="property-hint" key={item.id} data-layer-item-id={item.id}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={ruleLayerItemIds.includes(item.id)}
              onChange={() => setRuleLayerItemIds((current) => (
                current.includes(item.id)
                  ? current.filter((id) => id !== item.id)
                  : [...current, item.id]
              ))}
            />
            {layerLabel(item.id)}
          </label>
        ))}
        <div className="form-field">
          <label htmlFor="spatial-camera-rule-min-zoom">最小缩放</label>
          <input
            id="spatial-camera-rule-min-zoom"
            className="form-input"
            type="number"
            aria-label="最小缩放"
            disabled={disabled}
            value={ruleMinZoom}
            onChange={(event) => setRuleMinZoom(event.currentTarget.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="spatial-camera-rule-max-zoom">最大缩放</label>
          <input
            id="spatial-camera-rule-max-zoom"
            className="form-input"
            type="number"
            aria-label="最大缩放"
            disabled={disabled}
            value={ruleMaxZoom}
            onChange={(event) => setRuleMaxZoom(event.currentTarget.value)}
          />
        </div>
        <label className="property-hint">
          <input
            type="checkbox"
            disabled={disabled}
            checked={ruleVisible}
            onChange={(event) => setRuleVisible(event.currentTarget.checked)}
          />
          范围内可见
        </label>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || !canAddRule || addingRule}
          onClick={async () => {
            const submittedIds = ruleLayerItemIds
            setAddingRule(true); setRuleError('')
            try { await onAddSemanticZoomRule({
              instanceIds: ruleLayerItemIds,
              minZoom: parsedRuleMinZoom,
              maxZoom: parsedRuleMaxZoom,
              visible: ruleVisible,
            })
            setRuleLayerItemIds(previous => previous === submittedIds ? [] : previous)
            } catch (error) { setRuleError(error instanceof Error ? error.message : String(error)) }
            finally { setAddingRule(false) }
          }}
        >
          <Plus size={14} />添加语义缩放规则
        </button>
        {ruleError && <p role="alert">{ruleError}</p>}
        {semanticZoomRules.map((rule) => (
          <div className="form-field" key={rule.id} data-semantic-zoom-rule-id={rule.id}>
            <p className="property-hint">
              {rule.instanceIds.map((layerItemId) => layerLabel(layerItemId)).join('、') || '未选择图层'}
            </p>
            <PropertyDraftBoundary
              bindingKey={semanticRuleDraftBindings.get(rule.id) ?? draftBindingKey}
              onStale={onDraftStale}
            >
              <BufferedInput
                label={`规则最小缩放 ${rule.id}`}
                type="number"
                min={0}
                disabled={disabled}
                value={rule.minZoom}
                onCommit={(minZoom) => onUpdateSemanticZoomRule(rule.id, { minZoom: Number(minZoom) })}
              />
              <BufferedInput
                label={`规则最大缩放 ${rule.id}`}
                type="number"
                min={0.01}
                disabled={disabled}
                value={rule.maxZoom}
                onCommit={(maxZoom) => onUpdateSemanticZoomRule(rule.id, { maxZoom: Number(maxZoom) })}
              />
            </PropertyDraftBoundary>
            <label className="property-hint">
              <input
                type="checkbox"
                disabled={disabled}
                checked={rule.visible}
                onChange={(event) => onUpdateSemanticZoomRule(rule.id, {
                  visible: event.currentTarget.checked,
                })}
              />
              范围内可见
            </label>
            <button
              type="button"
              className="secondary-button secondary-button--danger"
              disabled={disabled}
              onClick={() => onDeleteSemanticZoomRule(rule.id)}
            >
              <Trash2 size={14} />删除规则
            </button>
          </div>
        ))}
      </details>
    </section>
  )
}

