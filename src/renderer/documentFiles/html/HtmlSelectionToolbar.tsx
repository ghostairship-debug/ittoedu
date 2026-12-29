import { useImperativeHandle, useState, type Ref } from 'react'
import type { TextFormatShortcut } from '../../../shared/editorShortcuts'
import { authorInlineGraphic, authorSpotIsSvgText } from '../../../shared/html/inlineGraphic'
import { isTextRunStyle } from '../../../shared/html/htmlTextRunStyle'
import { CodeXml, MoreHorizontal, PanelsTopLeft, Pencil, Check, Frame, X } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewEditOutcome, HtmlPreviewLease, HtmlTextStyleRange } from '../../../shared/workbench/htmlPreview'
import { SelectionQuickBar, QuickBarButton, QuickBarLabel, QuickBarPopoverButton, QuickBarSeparator } from '../../editing/quickbar/SelectionQuickBar'
import type { QuickBarRect, QuickBarBounds } from '../../editing/quickbar/placeQuickBar'
import { TextFormatActions, textFormatTogglePatch } from '../../editing/quickbar/TextFormatActions'
import { TextBoxLayoutPanel } from '../../editing/quickbar/TextBoxLayoutPanel'
import { domTextFormatView, domTextStylePatch } from '../../editing/quickbar/domTextFormatting'
import { HtmlTargetAiButton } from './HtmlTargetAiButton'
import { HtmlJsxTextEditor } from './HtmlJsxTextEditor'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import type { ProgramTextChoice } from '../../../shared/html/programTextBindings'

export interface HtmlSelectionToolbarHandle { toggleFormat(format: TextFormatShortcut): void }

export function canFormatHtmlText(target: HtmlSelectedTarget | null) {
  return target?.report.kind === 'text' && target.resolved.status === 'editable'
    && Boolean(target.report.paragraph || target.report.geometry || target.resolved.locator.valueSpan ||
      target.report.scriptCreated && target.report.live?.isolated && target.resolved.locator.authoring)
}

export function HtmlSelectionToolbar({ target, committed, lease, anchor, bounds, editing, composing, partialSource, displayOnly, programField, programChoices, onChooseField, style, range, draft, onEdit, onStyle, onOpenDocument, onInspect, selectDrawing, prepareTarget, commands }: {
  target: HtmlSelectedTarget
  committed: DocumentSnapshot
  lease: HtmlPreviewLease
  anchor: QuickBarRect
  bounds: QuickBarBounds
  editing: boolean
  composing: boolean
  partialSource?: boolean
  displayOnly: boolean
  programField?: string
  programChoices?: ProgramTextChoice[]
  onChooseField?(field: ProgramTextChoice): void
  style: Record<string, string | undefined>
  range?: HtmlTextStyleRange
  draft?: string
  onEdit(): void
  onInspect?(): void
  selectDrawing?(path: HtmlSelectedTarget['report']['domPath']): void
  onOpenDocument?(path: string, appliedText?: string): Promise<void>
  onStyle(patch: Record<string, string | null>, range?: HtmlTextStyleRange): Promise<HtmlPreviewEditOutcome>
  prepareTarget(): Promise<HtmlSelectedTarget>
  commands?: Ref<HtmlSelectionToolbarHandle>
}) {
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState<string | null>(null)
  const [lineHeight, setLineHeight] = useState(''), [width, setWidth] = useState('')
  const authoring = target.report.authoring ?? (target.resolved.status === 'editable' ? target.resolved.locator.authoring : undefined)
  const svg = authorSpotIsSvgText({ binding: authoring?.record.binding })
  const drawing = target.report.artwork ?? authorInlineGraphic(authoring?.record)
  const outer = drawing === 'SVG' && !authoring?.record.scope?.['html:frame']
    ? target.report.domPath.findIndex(step => step.name === 'svg') : -1
  const liveText = target.resolved.status === 'editable' && target.resolved.locator.liveText
  const liveLabel = liveText === 'display' ? '仅此处' : liveText === 'source' ? '源文字' : liveText === 'none' ? '动态文字' : null
  const view = domTextFormatView(target.report.rawText, style, svg)
  const call = target.report.jsxCall, tag = target.report.domPath.at(-1)?.name
  const box = target.report.live?.textBox
  const apply = async (patch: Record<string, string | null>, wholeBox = false) => {
    if (busy || !Object.keys(patch).length) return
    setBusy(true); setIssue(null)
    try {
      const selected = !wholeBox && range && isTextRunStyle(patch)
      if (selected && !target.report.paragraph && target.resolved.status === 'editable' && !target.resolved.locator.valueSpan && !target.resolved.locator.liveRange) {
        setIssue('此处格式作用于整项。请全选文字或收起选区。')
        return
      }
      const result = await (selected ? onStyle(patch, range) : onStyle(patch))
      if (result.status === 'rejected') setIssue('属性未应用，源码已变化，请重新选择；输入已保留。')
      else return true
    }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  useImperativeHandle(commands, () => ({ toggleFormat(format) {
    if (!canFormatHtmlText(target) || composing) return
    void apply(domTextStylePatch(style, svg, view, textFormatTogglePatch(view, format)))
  } }))
  return <SelectionQuickBar anchor={anchor} bounds={bounds} label="HTML 对象快捷工具条"
    selectionKey={`${committed.documentId}:${committed.epoch}:${target.report.handle}`}>
    <QuickBarLabel>{programField ? '程序数据 · ' + programField : programChoices?.length && liveText !== 'display' ? '多个来源' : liveLabel ? liveLabel : editing && displayOnly
      ? <span style={{ display: 'inline-block', verticalAlign: 'middle', lineHeight: '15px' }}>
        需定位源码。未能确认位置时，<br />输入会保留为草稿。
      </span>
      : editing ? '内容编辑' : drawing ?? (target.report.kind === 'text' ? '文字对象' : '图片对象')}</QuickBarLabel>
    <fieldset disabled={busy || composing} style={{ display: 'contents' }}>
      {!!programChoices?.length && onChooseField && <QuickBarPopoverButton label="选择程序数据" text={programField ? '更换来源' : '选择程序数据'} icon={<CodeXml size={14} />}>
        {close => <div className="selection-quick-bar__menu" style={{ maxWidth: 360, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {programChoices.map((choice, index) => <button type="button" key={index} onMouseDown={event => event.preventDefault()}
            onClick={() => { onChooseField(choice); close() }}>{choice.label}</button>)}
        </div>}
      </QuickBarPopoverButton>}
      {(target.report.kind === 'image' || liveText !== 'none' && target.resolved.status === 'editable') && <QuickBarButton
        label={editing ? '完成编辑' : target.report.kind === 'text' ? '编辑文字' : target.report.video ? '编辑视频' : '编辑图片'}
        text={editing ? '完成' : '编辑'} icon={editing ? <Check size={14} /> : <Pencil size={14} />} onClick={onEdit} />}
      {selectDrawing && outer >= 0 && outer < target.report.domPath.length - 1 && <QuickBarButton label="选回整图" text="选回整图"
        icon={<Frame size={14} />} onClick={() => selectDrawing(target.report.domPath.slice(0, outer + 1))} />}
      {!editing && onInspect && <QuickBarButton label="查看元素来源" text="来源" icon={<CodeXml size={14} />} onClick={onInspect} />}
      {!editing && tag && call && onOpenDocument && lease.development?.running && target.report.kind === 'text' &&
        <QuickBarPopoverButton label="改源文字" text="改源文字" icon={<CodeXml size={14} />}>
          {() => <HtmlJsxTextEditor key={JSON.stringify([lease.loadId, call, tag, target.report.rawText])}
            lease={lease} call={call} tag={tag} original={target.report.rawText} openDocument={onOpenDocument}
            localEditable={target.resolved.status === 'editable'} entry={committed.model.kind === 'text' ? committed.model.source : ''} />}
        </QuickBarPopoverButton>}
      {target.report.kind === 'text' && target.resolved.status === 'editable' && <>
        {canFormatHtmlText(target) ? <TextFormatActions view={view} scope={range ? '选中文字' : target.report.groupRect && !target.report.paragraph ? '当前片段' : '全文'} commitSizeOnBlur
          patch={patch => { void apply(domTextStylePatch(style, svg, view, patch)) }}
          alignment={/^(?:p|div|h[1-6]|li|td|th|section|article|blockquote|pre|header|footer|main|aside)$/.test(authoring?.record.binding.path.at(-1)?.tag ?? tag ?? '')}
          highlight={!svg} /> : <QuickBarLabel>纯文本</QuickBarLabel>}
        {!svg && box && canFormatHtmlText(target) &&
          <QuickBarPopoverButton label="文字框排版" icon={<PanelsTopLeft size={14} />}>
            {close => <div className="text-box-layout"><fieldset disabled={busy || composing}>
              <TextBoxLayoutPanel single writingMode={style['writing-mode'] ?? box.writingMode}
                sample={{ box, text: draft ?? target.report.rawText }}
                onApply={patch => { void apply(patch, true).then(done => { if (done) close() }) }} />
            </fieldset></div>}
          </QuickBarPopoverButton>}
        <QuickBarPopoverButton label="更多文字属性" icon={<MoreHorizontal size={14} />} popoverLabel="文字与尺寸属性">
          {() => <div className="html-preview-extra-style">
            <label>行距<input aria-label="HTML 行距" placeholder={style['line-height'] ?? '1.5 / 24px'} value={lineHeight} onChange={event => setLineHeight(event.target.value)} /></label>
            <label>内容盒宽度<input aria-label="HTML 内容盒宽度" placeholder={style.width ?? '240px'} value={width} onChange={event => setWidth(event.target.value)} /></label>
            <button type="button" disabled={!lineHeight.trim() && !width.trim()} onClick={() => { void apply({
              ...(lineHeight.trim() ? { 'line-height': lineHeight.trim() } : {}), ...(width.trim() ? { width: width.trim() } : {}) }) }}>应用属性</button>
          </div>}
        </QuickBarPopoverButton>
      </>}
      <QuickBarSeparator />
      <HtmlTargetAiButton target={target} committed={committed} lease={lease} prepareTarget={prepareTarget}
        partialSource={partialSource} candidates={programField ? [programField] : programChoices?.map(choice => choice.label)} />
    </fieldset>
    {issue && <>
      <span role="alert" className="selection-quick-bar__notice" title={issue}>{issue}</span>
      <QuickBarButton label="关闭提示" icon={<X size={14} />} onClick={() => setIssue(null)} />
    </>}
  </SelectionQuickBar>
}
