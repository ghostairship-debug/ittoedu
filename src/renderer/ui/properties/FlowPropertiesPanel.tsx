import { FlowTableProperties } from './FlowTableProperties'
import type { ChartCanvasTextPort } from '../../authoring/chartCanvasTextBridge'
import { ChartProperties } from './ChartProperties'
import { createChartPropertiesCommands } from './chartPropertiesCommands'
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  Bold,
  ImageIcon,
  Italic,
  Trash2,
  Type,
} from 'lucide-react'
import type {
  FormulaAstNode,
  FormulaNode,
  ImageNode,
  ShapeNode,
  TextNode,
  TextRunStyle,
  VideoNode,
} from '../../../shared/contracts/native-v1'
import { formulaAstToAccessibleText } from '../../../shared/formulaLinear'
import type { propertiesEffectiveBackground } from './componentProperties'
import { FLOW_COMPONENT_BLOCK_HEIGHT } from '../../../shared/flowBodyPresentation'
import { applyTextRunStyle } from '../../../shared/textRuns'
import type {
  FlowBlock,
  FlowMediaBlock,
  LayerItem,
} from '../../../shared/courseProjectTypes'
import type { FlowBodyDestination } from '../../authoring/flowTextInput'
import type { AssetMeta } from '../../../shared/contracts/media-v1'
import type {
  CourseBackgroundFields,
  FlowSurfaceBackgroundFields,
} from '../../../shared/effectiveBackground'
import type { FlowTextRange } from '../../course/flowEditorSlice'
import type { ComponentFlowPlacement } from '../../../shared/contracts/component-platform'
import type { ComponentFlowBodyLayout } from '../../../shared/contracts/component-platform'
import {
  deriveFlowSelectionFormat,
  FLOW_PAPER_TEXT_COLOR,
  type FlowFormulaDraft,
  type FlowSelectionFormatField,
  type FlowTextEditSession,
} from '../../authoring/flowTextInput'
import { ColorInput } from '../ColorInput'
import {
  FormulaAuthoringEditor,
  type FormulaAuthoringDraftChange,
} from '../FormulaAuthoringEditor'
import { SharedBackgroundProperties, type SharedBackgroundImportHandler } from './SharedBackgroundProperties'
import { SharedShapeProperties } from './SharedShapeProperties'
import { NativeColorPreviewContext } from './NativeColorPreview'
import {
  CommonNodeProperties,
  ImageProperties,
  TextProperties,
  VideoProperties,
  SlideNativePropertiesPanel,
  TableLinkNotice,
  type SlideNativePropertiesContext,
  type PropertiesPatch,
  type SlideNativeTextCommands,
} from './SlideNativePropertiesPanel'
import {
  normalizePropertiesPatch,
  propertiesViewFromLayerItem,
} from './propertiesItemView'
import {
  BufferedInput,
  FontFamilyPicker,
  PropertyDraftBoundary,
  PropertyDraftFieldBoundary,
  SelectField,
  ToggleRow,
} from './PropertyControls'

const FLOW_MEDIA_KIND_LABEL: Record<FlowMediaBlock['mediaKind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
}

export type FlowPropertiesKind = 'flow-page' | 'flow-block' | 'flow-component'

export interface FlowPropertiesView {
  readonly surfaceId: string
  readonly surfaceTitle: string
  readonly backgroundMode: 'inherit' | 'own'
  readonly backgroundColor?: string
  readonly backgroundAssetId?: string | null
  readonly effectiveBackground: ReturnType<typeof propertiesEffectiveBackground>
  readonly layout: { readonly toc?: 'auto' | 'hidden'; readonly widthMode: 'fluid' | 'reading'; readonly readingWidth?: number; readonly wideContentWidth?: number }
  readonly blocks: readonly { readonly blockId: string; readonly block: FlowBlock; readonly label: string; readonly parentId: string | null; readonly index: number }[]
}

export type FlowBlockFormatCommand =
  | { readonly kind: 'convert-paragraph' }
  | { readonly kind: 'convert-quote' }
  | { readonly kind: 'convert-heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { readonly kind: 'list-ordered'; readonly ordered: boolean }

export interface FlowImportedMediaBytes {
  readonly name: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

export interface FlowPropertiesCommands {
  readonly connectChartCanvasText?: (port: ChartCanvasTextPort) => () => void
  readonly previewNative?: (patch: PropertiesPatch | null) => void
  readonly previewTextColor?: (color: string | null) => void
  readonly setToc?: (toc: 'auto' | 'hidden') => void
  readonly setWidthMode?: (widthMode: 'fluid' | 'reading') => void
  readonly setPaperWidth?: (width: number) => void | Promise<void>
  readonly renamePage: (surfaceId: string, title: string) => void | Promise<void>
  readonly updateSurfaceBackground: (patch: FlowSurfaceBackgroundFields) => void
  readonly previewSurfaceBackground?: (patch: { backgroundColor?: string | null }) => void
  readonly importSurfaceBackgroundAsset: SharedBackgroundImportHandler
  readonly patchSelectedBlock: (patch: Record<string, unknown>) => void | string | null | Promise<void>
  readonly patchOverlayProperties: (patch: Record<string, unknown>) => void
  readonly replaceMediaAsset: (assetId: string) => void
  readonly importReplacementMedia: (imported: FlowImportedMediaBytes) => Promise<void> | void
  readonly moveSelectedBlock: (direction: 'up' | 'down') => void
  readonly convertSelectedToOverlay: () => void
  readonly convertOverlayToDocument: (
    destination?: FlowBodyDestination,
    signal?: AbortSignal,
  ) => Promise<void> | void
  readonly deleteSelectedBlocks: () => void
  readonly formatBlock: (spec: FlowBlockFormatCommand) => void
  readonly formatTextStyle: (style: TextRunStyle) => void | Promise<void>
  readonly patchOverlayPaperSpace: (paperSpace: 'viewport' | 'paper') => void
  readonly commitOverlayFormula: (ast: FormulaAstNode, accessibleText: string) => void
  readonly beginTableFieldEdit: (field: 'table-caption' | 'table-header', columnId?: string) => void
  readonly updateTableFieldDraft: (field: 'table-caption' | 'table-header', columnId: string | undefined, text: string, composing: boolean) => void
  readonly finishTableFieldEdit: (cancel?: boolean) => void
  readonly beginBlockFormulaEdit: () => void
  readonly updateBlockFormulaDraft: (draft: FormulaAuthoringDraftChange) => void
  readonly setBlockFormulaComposing: (composing: boolean) => void
  readonly cancelBlockFormulaEdit: () => void
  readonly commitBlockFormula: (ast: FormulaAstNode, accessibleText: string) => void
  readonly reportError: (message: string) => void
}

export interface FlowPropertiesContext {
  readonly kind: FlowPropertiesKind
  readonly view: FlowPropertiesView
  readonly assets: Readonly<Record<string, AssetMeta>>
  readonly selection: { readonly selectedBlockId: string | null; readonly selectedBlockIds: readonly string[]; readonly textRange: FlowTextRange | null }
  readonly native?: SlideNativePropertiesContext | null
  readonly flowPlacement?: ComponentFlowPlacement
  readonly flowLayout?: ComponentFlowBodyLayout
  readonly block?: FlowBlock | null
  readonly structureDisabledReason?: string | null
  readonly textEdit: FlowTextEditSession | null
  readonly draftBindingKey: string
  readonly textFormatIdentity?: string
  /** Course-wide background fields, needed only to resolve the Flow surface's effective preview. */
  readonly course: CourseBackgroundFields
  readonly commands: FlowPropertiesCommands
}

function selectedFlowBlock(context: FlowPropertiesContext): FlowBlock | null {
  const blockId = context.selection.selectedBlockId
  if (!blockId) return null
  return context.view.blocks.find((entry) => entry.blockId === blockId)?.block as FlowBlock ?? null
}

function uniformFlowFormatValue<T>(field: FlowSelectionFormatField<T>): T | undefined {
  return field.state === 'uniform' ? field.value : undefined
}

function flowFormatFieldDescription<T>(
  label: string,
  field: FlowSelectionFormatField<T>,
): string {
  if (field.state === 'mixed') return `${label}：混合`
  if (field.state === 'unset') return `${label}：默认`
  return `${label}：${String(field.value)}`
}

/** Buffered fields keep their draft until the existing command accepts the change. */
async function commitBlockProperties(commands: FlowPropertiesCommands, patch: Record<string, unknown>): Promise<void> {
  const error = await commands.patchSelectedBlock(patch)
  if (error) throw new Error(error)
}

function FlowPageProperties({ context }: { context: FlowPropertiesContext }) {
  const { view, commands } = context
  const effective = view.effectiveBackground
  return (
    <section className="property-section" data-testid="flow-page-properties">
      <h3 className="property-title"><Type size={14} />流式页面</h3>
      <BufferedInput
        label="页面标题"
        value={view.surfaceTitle}
        onCommit={(title) => commands.renamePage(view.surfaceId, title)}
      />
      <p className="property-hint">
        标题和段落在稿纸里编辑。这里只改页面名称与流式 Surface 背景；稿纸负责正文宽度和连续排版。
      </p>
      <SelectField
        label="讲义宽度"
        value={view.layout.widthMode ?? 'reading'}
        options={[{ value: 'fluid', label: '宽幅模式' }, { value: 'reading', label: '阅读模式' }]}
        onChange={(mode) => commands.setWidthMode?.(mode as 'fluid' | 'reading')}
      />
      {commands.setToc && <SelectField label="标题目录" value={view.layout.toc ?? 'auto'}
        options={[{ value: 'auto', label: '显示独立目录' }, { value: 'hidden', label: '隐藏（使用作品自带目录）' }]}
        onChange={value => commands.setToc?.(value as 'auto' | 'hidden')} />}
      {commands.setPaperWidth && <BufferedInput key={view.layout.widthMode} label="纸面宽度" type="number" min={1} step={1}
        value={view.layout.widthMode === 'fluid' ? view.layout.wideContentWidth ?? view.layout.readingWidth ?? 1100 : view.layout.readingWidth ?? 860}
        onCommit={value => commands.setPaperWidth!(Number(value))} />}
      <p className="property-hint">单位为设计像素。窗口和观察缩放只改变显示比例，正文会随纸面宽度排版并向下延伸。</p>
      <SharedBackgroundProperties
        key={`flow-surface-background:${view.surfaceId}`}
        ownerLabel="流式布局页"
        color={view.backgroundColor}
        assetId={view.backgroundAssetId}
        assets={context.assets}
        effective={effective}
        mode={{
          value: view.backgroundMode,
          onChange: (backgroundMode) => commands.updateSurfaceBackground({ backgroundMode }),
        }}
        onTransparent={() => commands.updateSurfaceBackground({ backgroundMode: 'own', backgroundColor: 'transparent', backgroundAssetId: null })}
        onColorChange={(backgroundColor) => commands.updateSurfaceBackground({ backgroundColor })}
        onPreviewColorChange={commands.previewSurfaceBackground ? (backgroundColor) => commands.previewSurfaceBackground!({ backgroundColor }) : undefined}
        onAssetChange={(backgroundAssetId) => commands.updateSurfaceBackground({ backgroundAssetId })}
        onImportAsset={commands.importSurfaceBackgroundAsset}
        testId="flow-surface-background-properties"
      />
    </section>
  )
}

function FlowMediaBlockProperties({
  context,
  block,
}: {
  context: FlowPropertiesContext
  block: FlowMediaBlock
}) {
  const { assets, commands } = context
  const fileInputRef = useRef<HTMLInputElement>(null)
  const asset = block.assetId ? assets[block.assetId] : undefined
  const sameKindAssets = Object.values(assets).filter(
    (candidate) => candidate.kind === block.mediaKind,
  )
  const patchMedia = (patch: Partial<Pick<FlowMediaBlock, 'altText' | 'caption' | 'layout' | 'wrap'>>) => {
    commands.patchSelectedBlock(patch)
  }
  return (
    <section className="property-section" data-testid="flow-media-properties">
      <h3 className="property-title"><ImageIcon size={14} />媒体块</h3>
      <p className="property-hint">
        {FLOW_MEDIA_KIND_LABEL[block.mediaKind]}
        {asset?.filename ? ` · ${asset.filename}` : ''}
        {block.source ? ` · ${block.assetId ? '引用' : '待填'} ${block.source}` : ''}
      </p>
      {block.mediaKind === 'image' || block.mediaKind === 'video' ? (
        <BufferedInput
          label="替代文本"
          value={block.altText ?? ''}
          onCommit={(altText) => commitBlockProperties(commands, { altText })}
        />
      ) : null}
      {!block.caption ? <button type="button" onClick={() => patchMedia({ caption: { inlines: [] } })}>添加题注</button> : <p className="property-hint">在正文中编辑题注。</p>}
      <SelectField<FlowMediaBlock['layout']>
        label="版式"
        disabled={Boolean(context.structureDisabledReason)}
        value={block.layout}
        options={[
          { value: 'content-width', label: '正文宽' },
          { value: 'wide', label: '较宽' },
          { value: 'full-width', label: '全宽' },
        ]}
        onChange={(layout) => patchMedia({ layout })}
      />
      <div data-testid="flow-media-wrap">
        <SelectField<'none' | 'left' | 'right' | 'both'>
          label="文字环绕"
          disabled={Boolean(context.structureDisabledReason)}
          value={block.wrap ?? 'none'}
          options={[
            { value: 'none', label: '不环绕（独占一行）' },
            { value: 'left', label: '居左环绕' },
            { value: 'right', label: '居右环绕' }, { value: 'both', label: '中央双侧环绕' },
          ]}
          onChange={(wrap) => patchMedia({ wrap })}
        />
      </div>
      <div data-testid="flow-replace-media">
        <SelectField
          label="替换素材"
          value={block.assetId ?? ''}
          options={[
            ...(block.assetId ? [] : [{ value: '', label: '（待填素材）' }]),
            ...sameKindAssets.map((candidate) => ({
              value: candidate.id,
              label: candidate.filename || candidate.id,
            })),
          ]}
          onChange={(assetId) => { if (assetId) commands.replaceMediaAsset(assetId) }}
        />
      </div>
      <input
        ref={fileInputRef}
        type="file"
        hidden
        data-testid="flow-replace-media-file"
        accept={block.mediaKind === 'image' ? 'image/*' : block.mediaKind === 'video' ? 'video/*' : 'audio/*'}
        onChange={async (event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            await commands.importReplacementMedia({
              name: file.name,
              mimeType: file.type,
              bytes,
            })
          } catch (error) {
            commands.reportError(error instanceof Error ? error.message : '无法替换素材')
          }
        }}
      />
      <button type="button" className="secondary-button" onClick={() => fileInputRef.current?.click()}>
        从文件替换…
      </button>
      <div className="property-button-row">
        <button
          type="button"
          className="secondary-button"
          data-testid="flow-block-move-up"
          disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
          onClick={() => commands.moveSelectedBlock('up')}
        >
          上移
        </button>
        <button
          type="button"
          className="secondary-button"
          data-testid="flow-block-move-down"
          disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
          onClick={() => commands.moveSelectedBlock('down')}
        >
          下移
        </button>
      </div>
      <button
        type="button"
        className="secondary-button"
        data-testid="flow-block-to-overlay"
        disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
        onClick={() => commands.convertSelectedToOverlay()}
      >
        自由摆放
      </button>
      <button
        type="button"
        className="secondary-button"
        data-testid="flow-delete-media-block"
        disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
        onClick={() => commands.deleteSelectedBlocks()}
      >
        <Trash2 size={14} />删除此块
      </button>
    </section>
  )
}

function FlowFormulaBlockProperties({ block }: { context: FlowPropertiesContext; block: Extract<FlowBlock, { type: 'formula' }> }) {
  return <section className="property-section" data-testid="flow-formula-properties">
    <h3 className="property-title">公式</h3>
    <p className="property-hint">在正文中选择公式，编辑 LaTeX 和朗读文字。</p>
    <code>{block.latex}</code>
  </section>
}

function FlowBlockProperties({ context }: { context: FlowPropertiesContext }) {
  const block = selectedFlowBlock(context)
  const { commands, textEdit } = context
  if (!block) {
    return (
      <div className="properties-scroll" data-testid="properties-tab">
        <FlowPageProperties context={context} />
      </div>
    )
  }

  const selectionFormat = deriveFlowSelectionFormat({
    block,
    edit: textEdit?.blockId === block.id ? textEdit : null,
    range: context.selection.textRange?.blockId === block.id ? context.selection.textRange : null,
  })
  const formatDisabled = !selectionFormat.canApplyInlineStyle
  const formatScopeTitle = selectionFormat.mode === 'caret'
    ? '插入点格式'
    : selectionFormat.mode === 'range'
      ? '选区格式'
      : '整块格式'
  const formatScopeHint = selectionFormat.mode === 'caret'
    ? selectionFormat.hasPendingStyle
      ? '当前已设置待输入格式；它只应用于随后输入的文字。'
      : '当前显示插入点格式；修改会成为待输入格式，只应用于随后输入的文字。'
    : selectionFormat.mode === 'range'
      ? selectionFormat.hasMixedValue
        ? '选区包含混合格式；修改会统一所选文字。'
        : '修改只应用到当前选中的文字。'
      : '未进入文字选区；修改会应用到整个文字块。'
  const fontFamilyField = selectionFormat.fields.fontFamily
  const fontSizeField = selectionFormat.fields.fontSize
  const colorField = selectionFormat.fields.color
  const boldField = selectionFormat.fields.bold
  const italicField = selectionFormat.fields.italic
  const boldActive = uniformFlowFormatValue(boldField) === true
  const italicActive = uniformFlowFormatValue(italicField) === true

  const patchBlockLayout = (patch: { textAlign?: 'left' | 'center' | 'right'; lineSpacing?: number }) => {
    commands.patchSelectedBlock(patch)
  }

  return (
    <div className="properties-scroll" data-testid="properties-tab">
      {context.native?.tableLink && <TableLinkNotice link={context.native.tableLink} locked={context.native.view.locked} />}
      <section className="property-section" data-testid="flow-block-properties">
        <h3 className="property-title"><Type size={14} />块结构</h3>
        {block.type === 'heading' || block.type === 'paragraph' || block.type === 'quote' ? (
          <>
          <div data-testid="flow-block-type">
            <SelectField
              label="块类型"
              disabled={Boolean(context.structureDisabledReason)}
              value={block.type === 'heading' ? `${block.level}` : block.type === 'paragraph' ? 'paragraph' : 'quote'}
              options={[
                { value: 'paragraph', label: '段落' },
                { value: 'quote', label: '引用' },
                { value: '1', label: '一级标题' },
                { value: '2', label: '二级标题' },
                { value: '3', label: '三级标题' },
                { value: '4', label: '四级标题' },
                { value: '5', label: '五级标题' },
                { value: '6', label: '六级标题' },
              ]}
              onChange={(value) => {
                if (value === 'paragraph') {
                  commands.formatBlock({ kind: 'convert-paragraph' })
                } else if (value === 'quote') {
                  commands.formatBlock({ kind: 'convert-quote' })
                } else if (value === '1' || value === '2' || value === '3' || value === '4' || value === '5' || value === '6') {
                  commands.formatBlock({
                    kind: 'convert-heading',
                    level: Number(value) as 1 | 2 | 3 | 4 | 5 | 6,
                  })
                }
              }}
            />
          </div>
            <div data-testid="flow-block-align">
              <SelectField<'left' | 'center' | 'right'>
                label="对齐方式"
                value={('textAlign' in block && block.textAlign) ? block.textAlign : 'left'}
                options={[
                  { value: 'left', label: '左对齐' },
                  { value: 'center', label: '居中' },
                  { value: 'right', label: '右对齐' },
                ]}
                onChange={(textAlign) => patchBlockLayout({ textAlign })}
              />
            </div>
            <div data-testid="flow-block-line-spacing">
              <BufferedInput
                label="行距"
                type="number"
                min={0}
                max={200}
                value={('lineSpacing' in block && typeof block.lineSpacing === 'number') ? block.lineSpacing : ''}
                onCommit={(value) => {
                  const lineSpacing = value === '' ? undefined : Number(value)
                  return commitBlockProperties(commands, { lineSpacing })
                }}
              />
            </div>
          </>
        ) : null}
        {block.type === 'component' ? (
          <>
            <div className="property-button-row" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="secondary-button"
                data-testid="flow-block-move-up"
                disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
                onClick={() => commands.moveSelectedBlock('up')}
              >
                上移
              </button>
              <button
                type="button"
                className="secondary-button"
                data-testid="flow-block-move-down"
                disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
                onClick={() => commands.moveSelectedBlock('down')}
              >
                下移
              </button>
              <button
                type="button"
                className="secondary-button"
                data-testid="flow-block-to-overlay"
                disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined}
                onClick={() => commands.convertSelectedToOverlay()}
              >
                自由摆放
              </button>
            </div>
            <div data-testid="flow-component-wrap">
              <SelectField<'none' | 'left' | 'right' | 'both'>
                label="文字环绕"
                disabled={Boolean(context.structureDisabledReason)}
                value={block.wrap ?? 'none'}
                options={[
                  { value: 'none', label: '不环绕（独占一行）' },
                  { value: 'left', label: '居左环绕' },
                  { value: 'right', label: '居右环绕' }, { value: 'both', label: '中央双侧环绕' },
                ]}
                onChange={(wrap) => commands.patchSelectedBlock({ wrap })}
              />
            </div>
          </>
        ) : null}
        {block.type === 'course-component' ? (
          <div data-testid="flow-course-component-properties">
            <p className="property-hint">组件：components/{block.name}.html</p>
            <BufferedInput label="标题" value={block.title ?? ''} onCommit={(title) => commitBlockProperties(commands, { title })} />
            <BufferedInput label="高度" type="number" min={80} max={4000} value={block.height ?? FLOW_COMPONENT_BLOCK_HEIGHT}
              onCommit={(value) => { const height = Number(value); if (height >= 80 && height <= 4000) return commitBlockProperties(commands, { height }) }} />
            <SelectField<'none' | 'left' | 'right' | 'both'>
              label="文字环绕"
              disabled={Boolean(context.structureDisabledReason)}
              value={block.wrap ?? 'none'}
              options={[
                { value: 'none', label: '不环绕（独占一行）' },
                { value: 'left', label: '居左环绕' },
                { value: 'right', label: '居右环绕' }, { value: 'both', label: '中央双侧环绕' },
              ]}
              onChange={(wrap) => commands.patchSelectedBlock({ wrap })}
            />
            <div className="property-button-row" style={{ marginTop: 8 }}>
              <button type="button" className="secondary-button" onClick={() => commands.moveSelectedBlock('up')}>上移</button>
              <button type="button" className="secondary-button" onClick={() => commands.moveSelectedBlock('down')}>下移</button>
            </div>
          </div>
        ) : null}
        {block.type === 'list' ? (
          <ToggleRow
            label="有序列表"
            checked={block.ordered}
            onChange={(ordered) => commands.formatBlock({ kind: 'list-ordered', ordered })}
          />
        ) : null}
        {block.type === 'media' || block.type === 'formula' ? null : (
          <p className="property-hint">在正文中直接编辑文字、数学和段落。</p>
        )}
      </section>
      {block.type === 'media' ? (
        <FlowMediaBlockProperties context={context} block={block} />
      ) : null}
      {block.type === 'table' ? <FlowTableProperties context={context} table={block} /> : null}
      {block.type === 'chart' ? (
        <section className="property-section" data-testid="flow-chart-properties">
          <ChartProperties node={{ id: block.id, type: 'chart', ...block.chart }} bindingKey={context.draftBindingKey}
            commands={{ ...createChartPropertiesCommands(block.chart, async chart => (await commands.patchSelectedBlock({ chart })) ?? null, commands.reportError), connectCanvasText: commands.connectChartCanvasText }} />
          <BufferedInput label="图表高度" type="number" min={160} max={1600} value={block.height}
            onCommit={value => { const height = Number(value); if (height >= 160 && height <= 1600) return commitBlockProperties(commands, { height }) }} />
          <button type="button" onClick={() => commands.moveSelectedBlock('up')}>上移</button>
          <button type="button" onClick={() => commands.moveSelectedBlock('down')}>下移</button>
        </section>
      ) : null}
      {block.type === 'formula' ? (
        <FlowFormulaBlockProperties context={context} block={block} />
      ) : null}
      {selectionFormat.richText ? (
        <PropertyDraftFieldBoundary fieldKey={['flow-text-format', context.textFormatIdentity ?? 'block']}>
        <section
          className="property-section"
          data-testid="flow-selection-format-properties"
          data-flow-selection-preserving-target="true"
          data-flow-format-mode={selectionFormat.mode}
          data-format-state={selectionFormat.hasMixedValue ? 'mixed' : 'resolved'}
        >
          <h3 className="property-title" data-testid="flow-selection-format-title">
            <Type size={14} />{formatScopeTitle}
          </h3>
          <p className="property-hint" data-testid="flow-selection-format-hint">
            {formatScopeHint}
          </p>
          <fieldset
            disabled={formatDisabled}
            title={formatDisabled ? '选择文字后应用' : undefined}
            style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
          >
            <div
              data-testid="flow-font-family-state"
              data-format-state={fontFamilyField.state}
              aria-label={flowFormatFieldDescription('字体', fontFamilyField)}
            >
              <FontFamilyPicker
                key={`flow-font-family:${context.draftBindingKey}`}
                value={uniformFlowFormatValue(fontFamilyField) ?? ''}
                placeholder={fontFamilyField.state === 'mixed' ? '混合字体' : '默认字体'}
                onCommit={(fontFamily) => commands.formatTextStyle({ fontFamily })}
              />
            </div>
            <div
              data-testid="flow-font-size"
              data-format-state={fontSizeField.state}
              aria-label={flowFormatFieldDescription('字号', fontSizeField)}
            >
              <BufferedInput
                label="字号"
                type="number"
                min={8}
                max={400}
                value={uniformFlowFormatValue(fontSizeField) ?? ''}
                placeholder={fontSizeField.state === 'mixed' ? '混合' : '默认'}
                onCommit={(value) => {
                  const fontSize = value === '' ? undefined : Number(value)
                  return commands.formatTextStyle({ fontSize })
                }}
              />
            </div>
            <div className="property-button-row">
              <button
                type="button"
                className={`secondary-button${boldActive ? ' secondary-button--active' : ''}`}
                data-testid="flow-format-bold"
                data-format-state={boldField.state}
                aria-pressed={boldField.state === 'mixed' ? 'mixed' : boldActive}
                title={flowFormatFieldDescription('粗体', boldField)}
                onClick={() => commands.formatTextStyle({ bold: !boldActive })}
              >
                <Bold size={14} />粗体
              </button>
              <button
                type="button"
                className={`secondary-button${italicActive ? ' secondary-button--active' : ''}`}
                data-testid="flow-format-italic"
                data-format-state={italicField.state}
                aria-pressed={italicField.state === 'mixed' ? 'mixed' : italicActive}
                title={flowFormatFieldDescription('斜体', italicField)}
                onClick={() => commands.formatTextStyle({ italic: !italicActive })}
              >
                <Italic size={14} />斜体
              </button>
            </div>
            <div
              data-testid="flow-text-color-state"
              data-format-state={colorField.state}
              aria-label={flowFormatFieldDescription('文字颜色', colorField)}
            >
              <ColorInput
                id="flow-text-color"
                label="文字颜色"
                value={uniformFlowFormatValue(colorField) ?? FLOW_PAPER_TEXT_COLOR}
                onChange={(color) => commands.formatTextStyle({ color })}
                onPreviewChange={commands.previewTextColor}
              />
            </div>
          </fieldset>
        </section>
        </PropertyDraftFieldBoundary>
      ) : null}
    </div>
  )
}

type FlowDestinationChoice = {
  readonly key: string
  readonly label: string
  readonly destination: Pick<FlowBodyDestination, 'parentBlockId' | 'index'>
}

function flowDestinationChoices(view: FlowPropertiesView): FlowDestinationChoice[] {
  const parents = [
    { id: null as string | null, label: '正文' },
    ...view.blocks
      .filter((entry) => entry.block.type === 'section')
      .map((entry) => ({ id: entry.blockId, label: `分节「${entry.label}」` })),
  ]
  return parents.flatMap((parent) => {
    const children = view.blocks
      .filter((entry) => entry.parentId === parent.id)
      .sort((left, right) => left.index - right.index)
    return Array.from({ length: children.length + 1 }, (_, index) => {
      const position = index === 0
        ? '开头'
        : index === children.length
          ? '末尾'
          : `在「${children[index - 1]!.label}」之后`
      return {
        key: JSON.stringify([parent.id, index]),
        label: `${parent.label} · ${position}`,
        destination: { parentBlockId: parent.id, index },
      }
    })
  })
}

function FlowComponentConversionControls({ context }: { context: FlowPropertiesContext }) {
  const choices = useMemo(() => flowDestinationChoices(context.view), [context.view])
  const [choiceKey, setChoiceKey] = useState(() => choices.at(-1)?.key ?? '')
  const [wrap, setWrap] = useState<'none' | 'left' | 'right' | 'both'>('none')
  const [pending, setPending] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => () => controllerRef.current?.abort(), [])
  const selected = choices.find((choice) => choice.key === choiceKey) ?? choices.at(-1)

  const convert = async () => {
    if (!selected || pending || context.structureDisabledReason) return
    const controller = new AbortController()
    controllerRef.current = controller
    setPending(true)
    try {
      await context.commands.convertOverlayToDocument(
        { ...selected.destination, wrap },
        controller.signal,
      )
    } catch (error) {
      context.commands.reportError(error instanceof Error ? error.message : String(error))
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
      setPending(false)
    }
  }

  return (
    <section className="property-section" data-testid="flow-overlay-component-properties">
      <h3 className="property-title">浮层组件</h3>
      <SelectField<string>
        label="正文位置"
        value={selected?.key ?? ''}
        options={choices.map((choice) => ({ value: choice.key, label: choice.label }))}
        onChange={setChoiceKey}
      />
      <SelectField<'none' | 'left' | 'right' | 'both'>
        label="文字环绕"
        disabled={Boolean(context.structureDisabledReason)}
        value={wrap}
        options={[
          { value: 'none', label: '不环绕（独占一行）' },
          { value: 'left', label: '居左环绕' },
          { value: 'right', label: '居右环绕' }, { value: 'both', label: '中央双侧环绕' },
        ]}
        onChange={setWrap}
      />
      <button
        type="button"
        className="secondary-button"
        data-testid="flow-overlay-to-document"
        disabled={pending || !selected || Boolean(context.structureDisabledReason)}
        title={context.structureDisabledReason ?? undefined}
        onClick={() => void convert()}
      >
        {pending ? '正在转换…' : '转回指定正文位置'}
      </button>
      {pending ? (
        <button
          type="button"
          className="secondary-button"
          data-testid="flow-overlay-to-document-cancel"
          onClick={() => controllerRef.current?.abort()}
        >
          取消转换
        </button>
      ) : null}
    </section>
  )
}

export function FlowPropertiesPanel({ context }: { context: FlowPropertiesContext }) {
  const panel = context.kind === 'flow-component' && context.native
    ? <div className="properties-scroll" data-testid="properties-tab">
        <SlideNativePropertiesPanel context={context.native} afterCommon={<><section className="property-section" data-testid="flow-overlay-space-section">
          <h3 className="property-title">排版定位</h3>
          {context.flowPlacement && <SelectField<'viewport' | 'paper'> label="定位空间" value={context.flowPlacement.space} disabled={Boolean(context.structureDisabledReason)}
            options={[{ value: 'viewport', label: '钉在视口' }, { value: 'paper', label: '跟随稿纸滚动' }]}
            onChange={context.commands.patchOverlayPaperSpace} />}
          {!context.flowPlacement && <>
            <SelectField<'content-width' | 'wide' | 'full-width'> label="版式" value={context.flowLayout?.width ?? 'content-width'} disabled={Boolean(context.structureDisabledReason)}
              options={[{ value: 'content-width', label: '正文宽' }, { value: 'wide', label: '较宽' }, { value: 'full-width', label: '全宽' }]}
              onChange={layout => context.commands.patchSelectedBlock({ layout })} />
            <SelectField<'none' | 'left' | 'right' | 'both'> label="文字环绕" value={context.flowLayout?.wrap ?? 'none'} disabled={Boolean(context.structureDisabledReason)}
              options={[{ value: 'none', label: '不环绕（独占一行）' }, { value: 'left', label: '居左环绕' }, { value: 'right', label: '居右环绕' }, { value: 'both', label: '中央双侧环绕' }]}
              onChange={wrap => context.commands.patchSelectedBlock({ wrap })} />
            <BufferedInput label="正文占宽（%）" type="number" value={context.flowLayout?.widthPercent ?? (context.flowLayout?.wrap && context.flowLayout.wrap!=='none' ? 48 : 100)} min={1} max={100} step={1}
              onCommit={value=>commitBlockProperties(context.commands,{widthPercent:Number(value)})} />
            {context.block?.type === 'media' && <BufferedInput label="替代文本" value={context.block.altText ?? ''} onCommit={altText => commitBlockProperties(context.commands, { altText })} />}
            {(context.block?.type === 'media' || context.block?.type === 'table') && <>
              {!context.block.caption && <button type="button" onClick={() => context.commands.patchSelectedBlock({ caption: { inlines: [] } })}>{context.block.type === 'table' ? '添加表格标题说明' : '添加题注'}</button>}
              <p className="property-hint">在正文中直接编辑{context.block.type === 'table' ? '表头、单元格和表格标题说明' : '题注'}；选中文字可设置格式。</p>
            </>}
          </>}
          <div className="button-row">
            <button type="button" className="secondary-button" disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined} onClick={() => context.commands.moveSelectedBlock('up')}>上移</button>
            <button type="button" className="secondary-button" disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined} onClick={() => context.commands.moveSelectedBlock('down')}>下移</button>
            {!context.flowPlacement && <button type="button" className="secondary-button" disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined} onClick={context.commands.convertSelectedToOverlay}>自由摆放</button>}
            <button type="button" className="secondary-button secondary-button--danger" disabled={Boolean(context.structureDisabledReason)} title={context.structureDisabledReason ?? undefined} onClick={context.commands.deleteSelectedBlocks}>删除</button>
          </div>
          {context.flowPlacement && <FlowComponentConversionControls context={context} />}
        </section></>} />
      </div>
    : context.kind === 'flow-page'
      ? (
          <div className="properties-scroll" data-testid="properties-tab">
            <FlowPageProperties context={context} />
          </div>
        )
      : <FlowBlockProperties context={context} />
  return (
    <NativeColorPreviewContext.Provider value={context.commands.previewNative}>
    <PropertyDraftBoundary
      bindingKey={context.draftBindingKey}
      onStale={() => context.commands.reportError(
        '属性草稿对应的编辑目标已经改变，请按 Esc 放弃草稿后重试。',
      )}
    >
      {panel}
    </PropertyDraftBoundary>
    </NativeColorPreviewContext.Provider>
  )
}

