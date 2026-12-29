import { useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlElementProbe, HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import type { ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { readEditableTargetContent, prepareExecutionContentOutput } from '../../../core/tools/ToolTargets'
import { equalComponentValue } from '../../../shared/componentValue'
import { readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { authorInlineGraphic } from '../../../shared/html/inlineGraphic'
import { QuickBarButton } from '../../editing/quickbar/SelectionQuickBar'
import { DismissibleError } from '../../ui/DismissibleError'
import { captureSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import { TextAiButton, textCardLabel } from '../../workbench/elementCards/ElementTextCards'
import { elementCards } from '../../workbench/elementCards/elementCardController'
import { htmlElementLabel } from './htmlReferenceFocus'
import type { HtmlSelectedTarget } from './htmlPreviewController'

export function canAddressHtmlField({ report, resolved }: HtmlSelectedTarget) {
  if (report.groupRect || resolved.status !== 'editable' || resolved.locator.liveText || resolved.locator.liveImage !== undefined) return false
  const author = report.authoring ?? resolved.locator.authoring
  return author?.record.kind === report.kind && !authorInlineGraphic(author.record)
    && (!!resolved.locator.valueSpan || report.bindingStatus === 'bound')
}

type HtmlLocation = ({ target: HtmlSelectedTarget; probe?: never } | { probe: HtmlElementProbe; target?: never }) & {
  candidates?: readonly string[]
}

/** Preview data is only a quote. Do not copy image bytes, page code, form
 * values or component records into the draft. */
export function htmlLocationQuote({ target, probe, candidates }: HtmlLocation) {
  const report = target?.report ?? probe?.textTarget
  const locator = target?.resolved.status === 'editable' ? target.resolved.locator : undefined
  const record = (report?.authoring ?? locator?.authoring)?.record
  const { x, y, width, height } = probe ? probe.rect : target.report.groupRect ?? target.report.rect
  const route = probe?.path ?? report?.domPath ?? []
  const path = route.slice(-12).map(step => step.name.slice(0, 40) + '[' + step.index + ']').join(' > ')
  const last = probe?.path.at(-1)
  const call = report?.groupRect ? undefined : report?.jsxCall
  const observed = report?.groupRect ? undefined : report?.observedText
  const live = report?.groupRect ? report.liveBox : report?.live
  const span = report?.groupRect ? undefined : locator?.elementSpan
  const text = probe?.directText || report?.displayText || (report?.kind === 'text' ? report.rawText : undefined)
  const location = {
    path, selector: live?.selector.slice(0, 240), index: report?.groupRect ? undefined : live?.index,
    id: last?.id || record?.binding.path.at(-1)?.attributes?.id?.slice(0, 100),
    class: (last?.classes || report?.domPath.at(-1)?.originalClass)?.slice(0, 100),
    section: report?.sectionOrder == null ? undefined : report.sectionOrder + 1,
    rect: [x, y, width, height].map(Math.round), text: text?.slice(0, 300),
    scope: record?.scope && Object.entries(record.scope).filter(([key]) => key !== 'html:sources')
      .slice(0, 5).map(([k, v]) => [k.slice(0, 60), v.slice(0, 96)]),
    source: span && span.end > span.start ? [span.start, span.end] : undefined,
    script: probe?.markup?.script, call: call && [call.line, call.column],
    writer: observed && [observed.writer, observed.record, observed.field],
    candidates: candidates?.slice(0, 4).map(label => label.slice(0, 120)),
  }
  return '所选网页对象（仅作定位，路径从 0 计，矩形为左、上、宽、高）\n' + JSON.stringify(location)
}

export function HtmlLocationAiButton({ committed, disabled, ...location }: HtmlLocation & {
  committed: DocumentSnapshot; disabled?: boolean
}) {
  return <HtmlLocationCardButton committed={committed} disabled={disabled}
    element={{ label: htmlElementLabel(location), location: htmlLocationQuote(location) }} />
}

export function HtmlLocationCardButton({ committed, disabled, element }: {
  committed: DocumentSnapshot; disabled?: boolean; element: { label: string; location: string }
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function open() {
    setBusy(true); setError('')
    try {
      const { documentId, epoch, revision } = committed
      const rect = anchor.current?.getBoundingClientRect()
      const focus = workbenchSelection.getHtmlFocus(documentId)
      const page = focus?.epoch === epoch && focus.revision === revision ? focus.page : undefined
      const snapshot = await workbenchSelection.prepare(documentId)
      if (snapshot.documentId !== documentId || snapshot.epoch !== epoch || snapshot.revision !== revision
        || snapshot.model.kind !== 'text' || snapshot.model.resources.glx)
        throw new Error('网页已变化，请重新选择对象。')
      const label = page ? `第 ${page.index + 1} 页 · ${element.label}` : element.label
      elementCards.openHtmlLocation(label, { documentId, epoch, revision, htmlFocus: { page, element } },
        { left: rect?.left ?? 24, top: (rect?.bottom ?? 16) + 8 })
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  return <div ref={anchor} className="selection-quick-bar__anchor">
    <QuickBarButton label="AI 修改" text="AI 修改" icon={<Sparkles size={14} />} disabled={busy || disabled} onClick={() => void open()} />
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </div>
}

/** The toolbar and ordinary composer must identify the same field, including
 * the exact text node when a paragraph also contains an inline image. */
export function htmlFieldAddress(snapshot: DocumentSnapshot, selected: HtmlSelectedTarget,
  located = selected.resolved.status === 'editable' ? selected.resolved.locator : null,
  current = snapshot.model.kind === 'text'
    ? readHtmlAuthoringRecords(snapshot.model.source)[(selected.report.authoring ?? located?.authoring)?.authorKey ?? ''] : undefined) {
  const fieldAuthor = selected.report.authoring ?? located?.authoring
  if (snapshot.model.kind !== 'text' || !current && located?.revision !== snapshot.revision) throw new Error('源码已变化，请重新选择。')
  const sourceSpan = !current ? located?.valueSpan : null
  if (!fieldAuthor || !sourceSpan && selected.report.bindingStatus !== 'bound') throw new Error('这个对象的运行位置尚未绑定，请重新选择。')
  const original = fieldAuthor.record
  if (current && (current.kind !== original.kind || !equalComponentValue(current.scope ?? {}, original.scope ?? {})
    || !equalComponentValue(current.binding, original.binding))) throw new Error('对象已变化，请重新选择；输入已保留。')
  const record = current ?? original, field = selected.report.kind === 'text' ? 'text' as const : 'src' as const
  const value = record.overrides[field], quote = sourceSpan ? snapshot.model.source[sourceSpan.start - 1] : ''
  const address: Extract<ExecutionSelectionTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: fieldAuthor.authorKey, field,
    record: { ...record, overrides: value === undefined ? {} : { [field]: value } },
    ...(sourceSpan ? { source: { from: sourceSpan.start, to: sourceSpan.end,
      ...(field === 'src' ? { quote: quote === '"' || quote === "'" ? quote : '' as const } : {}) } } : {}) }
  return address
}

export function htmlFieldCard(snapshot: DocumentSnapshot, address: ReturnType<typeof htmlFieldAddress>) {
  const content = readEditableTargetContent(snapshot.model, address).text
  const label = address.field === 'text' ? textCardLabel(content) : '所选图片地址'
  return { target: address, capture: captureSelection(snapshot, [address], label), contentOutput: prepareExecutionContentOutput(snapshot, address), label, content }
}

/** The same current-field AI action serves the HTML quick bar and the image panel. */
export function HtmlTargetAiButton({ target, committed, prepareTarget, lease, partialSource, candidates }: {
  target: HtmlSelectedTarget
  committed: DocumentSnapshot
  prepareTarget?(): Promise<HtmlSelectedTarget>
  lease?: Pick<HtmlPreviewLease, 'leaseId' | 'loadId'>
  partialSource?: boolean
  candidates?: string[]
}) {
  const locator = target.resolved.status === 'editable' ? target.resolved.locator : null
  const authoring = target.report.authoring ?? locator?.authoring
  if (committed.model.kind !== 'text') return null
  if (partialSource || !canAddressHtmlField(target)) return <HtmlLocationAiButton
    target={target} committed={committed} candidates={candidates} />
  return <TextAiButton documentId={committed.documentId}
    selectionIdentity={authoring ? `${committed.documentId}:${committed.epoch}:${authoring.authorKey}:${JSON.stringify({
      kind: authoring.record.kind, scope: authoring.record.scope, binding: { ...authoring.record.binding, baseline: undefined } })}`
      : `${target.report.kind}:${target.report.handle}:${committed.revision}`} start={async () => {
      const selected = await prepareTarget?.() ?? target
      const snapshot = await workbenchSelection.prepare(committed.documentId)
      if (snapshot.epoch !== committed.epoch || snapshot.model.kind !== 'text') throw new Error('文档已变化，请重新选择。')
      let located = selected.resolved.status === 'editable' ? selected.resolved.locator : null
      const fieldAuthor = selected.report.authoring ?? located?.authoring
      const current = fieldAuthor ? readHtmlAuthoringRecords(snapshot.model.source)[fieldAuthor.authorKey] : undefined
      if (!current && located && snapshot.revision !== located.revision) {
        if (!lease) throw new Error('源码已变化，请重新选择；输入已保留。')
        const response = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
          ...lease, revision: snapshot.revision, targets: [selected.report] })
        if (response.revision !== snapshot.revision || response.targets[0]?.status !== 'editable') throw new Error('源码已变化，请重新选择；输入已保留。')
        located = response.targets[0].locator
      }
      return htmlFieldCard(snapshot, htmlFieldAddress(snapshot, selected, located, current))
    }} />
}
