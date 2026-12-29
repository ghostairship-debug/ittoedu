import type { DocumentCommand, DocumentOperation, DocumentOperationResult, DocumentResources, DocumentSnapshot } from '../../../shared/workbench/document'
import { documentSourceReplacement } from '../../../shared/document/sourceMerge'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { HtmlPreviewEditOutcome, HtmlPreviewRequest, HtmlPreviewResolvedTarget } from '../../../shared/workbench/htmlPreview'
import { htmlPreviewBindingVersion, htmlPreviewTargetReportSchema } from '../../../shared/workbench/htmlPreview'
import type { z } from 'zod'

type HtmlPreviewTargetReport = z.infer<typeof htmlPreviewTargetReportSchema>
import type { HtmlPreviewEditContext, HtmlPreviewEditPort } from './HtmlPreviewService'
import { escapeHtmlText, createHtmlSourceLocator, locateHtmlSourceTarget } from './htmlSourceLocator'
import { prepareHtmlImage } from './htmlImagePreparation'
import { editParagraphSource, paragraphChanges } from '../../../shared/html/paragraphEdit'
import { speechSourcePatches } from '../../../shared/html/speechSource'
import { pictureSource, pictureTagEdits, preservedPictureFrame, writeLivePicture, writePictureLayers } from './htmlPictureSource'
import { updateVideoReader, videoSource, videoTagEdits } from './htmlVideoSource'
import type { HtmlSourceEditOutcome } from '../../../shared/html/sourceEditCommands'
import type { DragBasis } from '../../../shared/html/preview/contracts'
import { applyHtmlSourceEdit, exitGeometryStyleProperty, prepareHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import { isTextRunStyle, prepareHtmlRunStyle } from '../../../shared/html/htmlTextRunStyle'
import { authorSpotIsSvgText } from '../../../shared/html/inlineGraphic'
import { analyzeHtmlAuthoringRecords, atTextRevision, cssGestureTranslation, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../../shared/html/htmlAuthoringRecords'
import { applyVisualStyleEdits, getLiveCss, inlineTextBreakStyle, liveField, preserveTextBreaks, readHtmlTextOverrides, readLiveStyle, writeLiveStyle } from '../../../shared/html/liveEdit'
import { readerWorkbookField } from '../../../shared/html/readerWorkbook'
import { generatedFormatField, type GeneratedFormat } from '../../../shared/html/generatedTextFormat'
import { localTranslationCss } from '../../../shared/html/v2/dragHitSync'
import { editHtmlFrameSource } from './htmlFrameSourceEdit'
import { neededHtmlFrameSources } from '../../../shared/html/htmlFrameAuthoring'
import { prepareHtmlFramePassiveResources } from './htmlFramePassiveResources'
import { sourceDocumentFormat } from '../documentSourceResources'
import { locateJsxText } from './viteJsxText'
import { embeddedHtmlEdit } from '../../../shared/html/embeddedHtmlEdit'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { locateScheduleRecord, planTableFields, scheduleValue, type HtmlTablePlan } from '../../../core/v2/tableDrivenUpdate'
import type { HtmlTableRequest } from '../../../shared/workbench/htmlPreview'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
export { nativeFrameSource } from '../../../shared/html/nativeFrameSource'

/** One authorized input and one observed draft. Neither the workbook nor its mapping is saved on the page. */
export async function prepareHtmlTableUpdate(snapshot: DocumentSnapshot, request: HtmlTableRequest): Promise<HtmlTablePlan> {
  if (!isHtmlDocument(snapshot) || snapshot.model.resources.glx) throw new Error('请选择独立网页。')
  const { documentId, epoch, revision, model: { source: original } } = snapshot
  const bindingVersion = htmlPreviewBindingVersion(snapshot.binding)
  if (documentId !== request.documentId || epoch !== request.epoch || revision !== request.baseRevision ||
      request.bindingVersion !== undefined && request.bindingVersion !== bindingVersion)
    throw new Error('网页已经变化，请重新核对换表依据。')
  const path = 'page.html'
  const book = await projectEmbeddedWorkbookOffThread({ id: documentId, bytes: request.workbook })
  const record = request.source && locateScheduleRecord(book, request.source)
  const targets = request.targets.map(({ field, valueColumn, baseline, freeform }) => ({
    path, field: field.replace(/^#/, ''), baseline, freeform,
    expected: record && scheduleValue(record, valueColumn)?.value,
  }))
  const fields = new Set(targets.map(item => item.field))
  const candidate = !record || request.original !== original || !targets.length || fields.size !== targets.length ||
    targets.some(item => !item.field.trim() || item.baseline === undefined && !item.freeform)
  const { changes, conflicts, safeUpdates, reviews } = planTableFields({ [path]: original }, targets)
  const status = candidate ? 'candidate' : conflicts.length ? 'conflict' : changes[path] === undefined ? 'noop' : 'update'
  return { documentId, epoch, revision, bindingVersion, original, status, sourceVersion: book.snapshot.binding.fileVersion,
    candidates: [...safeUpdates, ...conflicts], conflicts, reviews,
    issues: [...record?.issues ?? [], ...conflicts.flatMap(item => item.issues ?? [])],
    ...(status === 'update' && { source: changes[path] }) }
}

type ResolveRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.resolve-target' }>
type EditRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }>
type SourceEditRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.edit-source' }>
type EditRecord = { revision: number; report: HtmlPreviewTargetReport; resolved: HtmlPreviewResolvedTarget
  picture?: ReturnType<typeof pictureSource>; videoStart?: number }
type Splice = { from: number; to: number; text: string }

// The command is bound to a checked revision. Send the actual replacement
// once, leaving the editor's precise textChanges intact for range mapping.
function sourceCommand(source: string, updated: string, resources?: DocumentResources): DocumentCommand {
  const edit = documentSourceReplacement(source, updated)
  return edit ? { type: 'markdown.splice', ...edit, ...(resources && { resources }) }
    : { type: 'markdown.replace', source: updated, ...(resources && { resources }) }
}

/** Use the measured parent matrix even for a generated object. Only its
 * address differs from a static element. Repeated gestures compose with a
 * previously saved declaration even if the next measurement is still pending. */
function moveLiveBox(source: string, report: HtmlPreviewTargetReport, change: Extract<EditRequest['change'], { kind: 'geometry' }>) {
  const box = report.liveBox, observed = report.geometry
  if (!box?.movable || !observed) return
  const { width, height, rotation, scaleX, scaleY } = change.geometry
  if (rotation !== undefined && !box.rotatable) return
  const { linear } = observed
  const { dx, dy } = cssGestureTranslation(change.geometry, { ...observed.basis, linear })
  const current = readLiveStyle(source, box)
  const patch: Record<string, string> = {}
  const px = (v: number) => +v.toFixed(4)
  if (box.display === 'inline' && box.tag !== 'img') patch.display = 'inline-block'
  if (dx || dy) patch.translate = localTranslationCss(current.translate ?? observed.computedTranslate ?? box.translate, px(dx), px(dy))
  if (width !== undefined) patch.width = px(width) + 'px'
  if (height !== undefined) patch.height = px(height) + 'px'
  if (rotation !== undefined) patch.rotate = px((current.rotate ? parseFloat(current.rotate) : linear?.rotation ?? 0) + rotation) + 'deg'
  if (scaleX !== undefined || scaleY !== undefined) {
    const x = (linear?.scaleX ?? 1) * (scaleX ?? 1), y = (linear?.scaleY ?? 1) * (scaleY ?? scaleX ?? 1)
    patch.scale = px(x) + ' ' + px(y)
  }
  return writeLiveStyle(source, box, patch)
}

export interface HtmlSourceEditDependencies {
  readDocument(documentId: string): Promise<DocumentSnapshot>
  execute(operation: DocumentOperation): Promise<DocumentOperationResult>
  withFileAccess<T>(work: () => Promise<T>): Promise<T>
}

function recordKey(leaseId: string, loadId: string, handle: string): string { return `${leaseId}\0${loadId}\0${handle}` }

function matchingSnapshot(snapshot: DocumentSnapshot,
  request: Pick<EditRequest, 'documentId' | 'epoch' | 'baseRevision' | 'bindingVersion'>,
  context: HtmlPreviewEditContext): boolean {
  return snapshot.documentId === request.documentId && snapshot.epoch === request.epoch
    && snapshot.revision === request.baseRevision && snapshot.model.kind === 'text'
    && htmlPreviewBindingVersion(snapshot.binding) === request.bindingVersion
    && (snapshot.binding.kind === 'file'
      ? snapshot.binding.path === context.bindingPath
      : !context.bindingPath && sourceDocumentFormat(snapshot.model, snapshot.binding) === 'html')
}

function applySplices(source: string, edits: Splice[], changes?: Array<{ from: number; to: number; inserted: number }>): string | null {
  const sorted = [...edits].sort((a, b) => b.from - a.from)
  for (let index = 0; index < sorted.length; index += 1) {
    const edit = sorted[index]!
    if (edit.from < 0 || edit.to > source.length || edit.from > edit.to
      || (index > 0 && edit.to > sorted[index - 1]!.from)) return null
    source = source.slice(0, edit.from) + edit.text + source.slice(edit.to)
    changes?.push({ from: edit.from, to: edit.to, inserted: edit.text.length })
  }
  return source
}

export class HtmlSourceEditService implements HtmlPreviewEditPort {
  private readonly records = new Map<string, EditRecord>()
  private readonly sources = new Map<string, { source: string; revision: number; locator: ReturnType<typeof createHtmlSourceLocator>
    frames?: Map<string, ReturnType<typeof embeddedHtmlEdit>> }>()
  constructor(private readonly dependencies: HtmlSourceEditDependencies) {}

  private withEditAccess<T>(context: HtmlPreviewEditContext, work: () => Promise<T>): Promise<T> {
    return context.snapshot.binding.kind === 'file' ? this.dependencies.withFileAccess(work) : work()
  }

  /** These are observations of a loaded realm, not durable author identities. */
  releaseLease(leaseId: string, loadId: string): void {
    const prefix = `${leaseId}\0${loadId}\0`
    for (const key of this.records.keys()) if (key.startsWith(prefix)) this.records.delete(key)
    this.sources.delete(`${leaseId}\0${loadId}`)
  }

  /** Source remains the only formal HTML state; visual controls produce an ordinary canonical text transaction. */
  async editSource(request: SourceEditRequest, context: HtmlPreviewEditContext): Promise<HtmlSourceEditOutcome> {
    return this.withEditAccess<HtmlSourceEditOutcome>(context, async () => {
      const snapshot = await this.dependencies.readDocument(request.documentId)
      if (!matchingSnapshot(snapshot, request, context)) return { status: 'rejected', reason: 'stale-revision' }
      if (snapshot.model.kind !== 'text') return { status: 'rejected', reason: 'not-editable' }
      const source = snapshot.model.source
      const edit = request.command.type === 'visual' ? applyVisualStyleEdits(source, request.command.edits)
        : prepareHtmlSourceEdit(source, request.command)
      if (!edit.ok) return { status: 'rejected', reason: edit.reason, message: edit.message }
      if (!edit.changed) return { status: 'unchanged', revision: snapshot.revision }
      const updated = edit.source
      const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
        operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
        textChanges: { source: edit.changes, flow: [] },
        mutation: { type: 'command', command: sourceCommand(source, updated) } })
      if (result.status === 'unchanged') return { status: 'unchanged', revision: result.revision }
      if (result.status !== 'applied') return { status: 'rejected', reason: 'conflict' }
      return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true, reload: true }
    })
  }

  async resolveTarget(request: ResolveRequest, context: HtmlPreviewEditContext): Promise<{ revision: number; targets: HtmlPreviewResolvedTarget[] }> {
    const model = context.snapshot.model
    if (model.kind !== 'text') throw new Error('HTML 文档已变化')
    const identity = { documentId: context.snapshot.documentId, epoch: context.snapshot.epoch,
      revision: context.snapshot.revision, bindingVersion: context.lease.bindingVersion }
    const leaseKey = `${request.leaseId}\0${request.loadId}`
    let retained = this.sources.get(leaseKey)
    if (!retained || retained.source !== model.source || retained.revision !== context.snapshot.revision) {
      this.releaseLease(request.leaseId, request.loadId)
      retained = { source: model.source, revision: context.snapshot.revision, locator: createHtmlSourceLocator(model.source) }
      this.sources.set(leaseKey, retained)
    }
    const source = retained.locator
    const targets: HtmlPreviewResolvedTarget[] = []
    for (const report of request.targets) {
      // A child-local path can be identical to a parent's path, even for
      // older reports that supply the source chain without a frame route.
      const chain = report.authoring?.record.scope?.['html:sources']
      let resolved: HtmlPreviewResolvedTarget = chain && chain !== '[]'
        ? { handle: report.handle, status: 'not-editable', reason: 'not-unique' } : source.locateTarget(report, identity)
      // Equal sibling labels can be ambiguous in the DOM while originating
      // in distinct JSX invocations. Only the mapped call can disambiguate.
      const ambiguous = report.bindingStatus === 'unresolved' || report.bindingStatus === 'source-required'
      const invocation = resolved.status !== 'editable' && ambiguous && report.kind === 'text' && report.jsxCall && context.jsxMaps
        ? await locateJsxText(context.rootRealPath, context.jsxMaps, { call: report.jsxCall,
          value: report.rawText, tag: report.domPath.at(-1)?.name ?? '' }) : undefined
      const framePath = report.authoring?.record.scope?.['html:frame']
      if (framePath && report.live && (!chain || chain === '[]') && !framePath.includes('@')) {
        const frames = retained.frames ??= new Map()
        if (!frames.has(framePath)) frames.set(framePath, embeddedHtmlEdit(model.source, framePath))
      }
      const child = framePath && (!chain || chain === '[]') ? retained.frames?.get(framePath) : undefined
      const html = child?.html ?? model.source
      // An output.value assignment can replace the text in a static element
      // without marking it as script-created. Require a native writer before
      // preferring that assignment to the placeholder.
      const output = report.live?.tag === 'output' && !report.scriptCreated && !framePath && report.kind === 'text'
        ? liveField(html, report.live, { nativeOnly: true }) : undefined
      if (report.kind === 'text' && report.authoring?.record.kind === 'text' && (!chain || chain === '[]') &&
          report.live && report.live.text === report.rawText && !report.observedText && !framePath &&
          !context.lease.development?.running && (report.live.workbookCell && readerWorkbookField(html, report.live) ||
            output && !output.override && 'linkedNumber' in output && output.linkedNumber)) {
        resolved = { handle: report.handle, status: 'editable', locator: { ...identity, targetKind: 'text',
          elementSpan: { start: 0, end: 0 }, valueSpan: null, expectedRaw: report.rawText, attributeName: null,
          authoring: report.authoring, liveText: 'source' } }
      }
      const local = resolved.status !== 'editable' && report.scriptCreated && report.live
        && !(chain && chain !== '[]') && (!framePath || child) && !context.lease.development?.running
      const live = local && report.kind === 'text' && !report.observedText && report.live?.text === report.rawText
        ? child && report.authoring ? child.text(report.live, report.authoring) : liveField(html, report.live) : undefined
      if (resolved.status !== 'editable' && report.authoring?.record.kind === report.kind
        && (!ambiguous || invocation?.directCall || invocation?.callEdit || local)) {
        resolved = { handle: report.handle, status: 'editable', locator: { ...identity, targetKind: report.kind,
          elementSpan: { start: 0, end: 0 }, valueSpan: null, attributeName: report.attributeName,
          ...(local && report.kind === 'text' && !report.observedText && { liveText: live ? live.override ? 'display' : 'source' : 'none' }),
          ...(live && !live.override && generatedFormatField(html, report.live) && { liveRange: true }),
          expectedRaw: report.rawText, authoring: report.authoring } }
      }
      let picture: ReturnType<typeof pictureSource>
      let videoStart: number | undefined
      if (report.kind === 'image' && report.live && resolved.status === 'editable' && (!chain || chain === '[]')
        && (!framePath || child) && !context.lease.development?.running) {
        if (report.video) {
          videoStart = videoSource(html, report, resolved.locator, !!child)
          resolved.locator.videoEditable = videoStart !== undefined
          resolved.locator.authoring = report.authoring
        } else picture = pictureSource(html, report, resolved.locator, request.media)
        resolved.locator.liveImage = !!picture
        if (!child && picture && picture.kind !== 'tag' && picture.kind !== 'field') resolved.locator.styleImage = true
      }
      if (request.media && report.kind === 'image' && resolved.status === 'editable') {
        const read = (url?: string, kind: 'image' | 'video' = 'image') =>
          !url ? undefined : url.startsWith('data:' + kind + '/') ? url : context.readMedia?.(url, kind)
        const address = resolved.locator
        if (report.video) {
          address.videoSource = await read(report.video.currentSrc || report.rawText, 'video')
          address.videoPoster = await read(report.video.posterSrc)
        } else {
          address.pictureSource = await read(address.pictureSource || report.pictureSource || report.rawText)
          address.originalPictureSource = await read(report.originalPictureSource || address.originalPictureSource)
        }
      }
      const key = recordKey(request.leaseId, request.loadId, report.handle)
      // A background scan lacks the selected text's source addresses.
      if (report.live || !this.records.get(key)?.report.paragraph)
        this.records.set(key, { revision: request.revision, report, resolved, picture, videoStart })
      targets.push(resolved)
    }
    return { revision: context.snapshot.revision, targets }
  }

  async edit(request: EditRequest, context: HtmlPreviewEditContext): Promise<HtmlPreviewEditOutcome> {
    const record = this.records.get(recordKey(request.leaseId, request.loadId, request.target))
    if (!record || record.revision !== request.baseRevision || record.resolved.status !== 'editable'
      || ((request.change.kind === 'text' || request.change.kind === 'image') && record.report.kind !== request.change.kind)) return { status: 'rejected', reason: 'not-editable' }
    if (request.change.kind === 'image' && (record.report.video || record.report.attributeName !== 'src' && !record.picture))
      return { status: 'rejected', reason: 'not-editable' }
    if (request.change.kind === 'inline-image' && (record.report.kind !== 'text' || record.report.bindingStatus !== 'bound'
      || record.report.authoring?.record.kind !== 'text')) return { status: 'rejected', reason: 'not-editable' }
    const resolvedRecord = record.resolved
    const range = request.change.kind === 'style' ? request.change.range : undefined
    if (range && (record.report.kind !== 'text' || !resolvedRecord.locator.valueSpan && !resolvedRecord.locator.liveRange))
      return { status: 'rejected', reason: 'not-editable' }
    return this.withEditAccess<HtmlPreviewEditOutcome>(context, async () => {
      const snapshot = await this.dependencies.readDocument(request.documentId)
      if (!matchingSnapshot(snapshot, request, context)) return { status: 'rejected', reason: 'stale-revision' }
      if (snapshot.model.kind !== 'text') return { status: 'rejected', reason: 'not-editable' }
      const source = snapshot.model.source
      const { report } = record
      const { locator: address } = resolvedRecord
      if (request.change.kind === 'text' && request.change.paragraph) {
        const paragraph = report.paragraph
        if (!paragraph?.runs.some(run => run.handle === report.handle && run.rawText === report.rawText)
          || context.lease.development?.running) return { status: 'rejected', reason: 'not-editable' }
        const changes = paragraphChanges(paragraph, request.change.value)
        let updated: string
        try { updated = editParagraphSource(source, changes) }
        catch (error) { return { status: 'rejected', reason: 'not-editable',
          detail: error instanceof Error ? error.message : '无法确认整段文字的位置，输入已保留。' } }
        if (updated === source) return { status: 'unchanged', revision: snapshot.revision }
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          mutation: { type: 'command', command: sourceCommand(source, updated) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
        const runs = changes.map(({ run, value }) => ({ handle: run.handle, expected: run.rawText, value,
          ...(run.scriptCreated && run.live && { live: run.live }) }))
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
          patch: { handle: request.target, kind: 'text', value: runs.find(run => run.handle === request.target)?.value ?? report.rawText, runs } }
      }
      let lineBreaks: Extract<HtmlPreviewEditOutcome, { status: 'applied' }>['patch']['lineBreaks']
      const nested = address.authoring?.record.scope?.['html:frame']
      const child = nested && (address.liveText || address.liveImage !== undefined)
        ? this.sources.get(request.leaseId + '\0' + request.loadId)?.frames?.get(nested) : undefined
      if (request.change.kind === 'picture-layers') {
        if (!report.live || !record.picture || nested && !child) return { status: 'rejected', reason: 'not-editable' }
        const html = child?.html ?? source
        const next = writePictureLayers(html, report, request.change.layers)
        if (next === html) return { status: 'unchanged', revision: snapshot.revision }
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          mutation: { type: 'command', command: sourceCommand(source, child ? child.replace(next) : next) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
          patch: { handle: request.target, kind: 'image', value: report.rawText,
            ...(nested && { liveStyle: { frame:nested, expected:getLiveCss(html), css:getLiveCss(next) } }) } }
      }
      if (request.change.kind === 'video') {
        const { change } = request
        if (record.videoStart === undefined || !report.live || nested && !child || change.restore && !address.originalVideo)
          return { status: 'rejected', reason: 'not-editable' }
        const html = child?.html ?? source
        let edit
        try {
          edit = await videoTagEdits(html, record.videoStart, change, request.operationId,
            snapshot.binding.kind === 'file' ? context : undefined)
        } catch (error) {
          return { status: 'rejected', reason: 'not-editable', detail: error instanceof Error ? error.message : '无法修改视频' }
        }
        let next = applySplices(html, edit.edits)
        if (!next) return { status: 'rejected', reason: 'source-changed' }
        if (next === html) return { status: 'unchanged', revision: snapshot.revision }
        if ('data-gl-video-timeline' in edit.video) next = updateVideoReader(next)
        const frame = edit.video.src && !change.restore && preservedPictureFrame(report)
        if (frame) {
          next = writeLiveStyle(next, report.live, frame)
          const before = getLiveCss(html), after = getLiveCss(next)
          if (after !== before) lineBreaks = { forward: { live: true, expected: before, css: after },
            reverse: { live: true, expected: after, css: before } }
        }
        const updated = child ? child.replace(next) : next
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          mutation: { type: 'command', command: sourceCommand(source, updated) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
          patch: { handle: request.target, kind: 'image', value: 'src' in edit.video ? edit.video.src ?? '' : report.rawText,
            video: edit.video, videoBefore: edit.videoBefore,
            ...(child && lineBreaks ? { recompute: true } : lineBreaks && { lineBreaks }) } }
      }
      const { change } = request
      const wrap = change.kind === 'text' && !address.hasTextSiblings && preserveTextBreaks(report.live, report.rawText, change.value)
      let imageUrl: string | undefined
      if (change.kind === 'image') {
        if (address.liveImage === false) return { status: 'rejected', reason: 'not-editable' }
        if (change.restore && !address.originalImage || change.all && !address.imageCopies) return { status: 'rejected', reason: 'not-editable' }
        if (!change.restore) {
          try {
            imageUrl = await prepareHtmlImage({ file: snapshot.binding.kind === 'file' ? context : undefined,
              operationId: request.operationId, ...change })
          } catch { return { status: 'rejected', reason: 'not-editable' } }
        }
        const picture = record.picture
        const frame = !change.restore && preservedPictureFrame(report)
        if (picture && (picture.kind !== 'tag' || report.scriptCreated || change.all || change.restore || frame || change.layers)) {
          const html = child?.html ?? source
          let next: string | null | undefined
          if (picture.kind === 'tag') {
            const edits = pictureTagEdits(html, change.all ? picture.starts : picture.starts.slice(0, 1), imageUrl, change.mimeType, true)
            next = edits && applySplices(html, edits)
          } else next = writeLivePicture(html, picture, report, imageUrl)
          if (!next) return { status: 'rejected', reason: 'not-editable' }
          if (change.layers) next = writePictureLayers(next, report, change.layers)
          if (next === html) return { status: 'unchanged', revision: snapshot.revision }
          const live = report.live!
          if (frame) next = writeLiveStyle(next, live, frame)
          if ((frame || change.layers) && !child) {
            const before = getLiveCss(html), after = getLiveCss(next)
            if (after !== before) lineBreaks = { forward: { live: true, expected: before, css: after },
              reverse: { live: true, expected: after, css: before } }
          }
          const updated = child ? child.replace(next) : next
          const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
            operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
            mutation: { type: 'command', command: sourceCommand(source, updated) } })
          if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
            : { status: 'rejected', reason: 'conflict' }
          return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
            patch: { handle: request.target, kind: 'image', value: address.styleImage ? report.rawText : imageUrl ?? '',
              ...(lineBreaks && { lineBreaks }),
              ...(address.styleImage ? {} : change.all || change.restore || child && frame || picture.kind !== 'tag' && picture.kind !== 'field' ? { recompute: true }
                : { live: { selector: live.selector, index: live.index, guard: live.guard, ...(child && { frame: nested }) } }) } }
        }
      }
      if ((!range || address.liveRange) && address.authoring && report.live &&
        (report.scriptCreated || report.video || change.kind === 'geometry' && report.interactionFrame || change.kind === 'text' && address.liveText === 'source')
        && (!nested || child) && !context.lease.development?.running
        && (change.kind === 'geometry' || change.kind === 'style' || change.kind === 'text' && address.liveText)) {
        let updated: string | undefined
        let recompute = false
        let format: GeneratedFormat | undefined
        const html = child?.html ?? source
        // Older files may still have a reader without a per-record handoff.
        const restore = change.kind === 'text' && address.liveText === 'display' &&
          readHtmlTextOverrides(html).some(row => row.selector === report.live?.selector &&
            row.index === report.live?.index && row.before === change.value &&
            JSON.stringify(row.guard) === JSON.stringify(report.live?.guard))
        if (change.kind === 'text') {
          if (address.liveText === 'none' || report.live.text !== report.rawText) return { status: 'rejected', reason: 'not-editable' }
          const field = child ? child.text(report.live, address.authoring) : liveField(html, report.live)
          recompute = !!field && 'linkedNumber' in field && field.linkedNumber === true
          try { updated = field?.replace(change.value) }
          catch (error) {
            if (recompute && error instanceof Error)
              return { status: 'rejected', reason: 'not-editable', detail: error.message }
            throw error
          }
        } else if (change.kind === 'geometry') updated = moveLiveBox(html, report, change)
        else if (range) {
          const split = generatedFormatField(html, report.live)?.range(range.from, range.to, change.patch)
          updated = split?.source
          if (split) format = { ...split.format, ...(child && { frame: nested }) }
        } else updated = writeLiveStyle(html, report.live, change.patch)
        if (updated === undefined) return { status: 'rejected', reason: 'not-editable' }
        if (updated === html) return { status: 'unchanged', revision: snapshot.revision }
        let liveStyle
        if (wrap) updated = writeLiveStyle(updated, report.live, {}, wrap)
        if (wrap || child && (change.kind === 'geometry' || change.kind === 'style' && !range)) {
          const before = getLiveCss(html), after = getLiveCss(updated)
          if (child && nested && before !== after) liveStyle = { frame: nested, expected: before, css: after }
          else if (before !== after) lineBreaks = { forward: { live: true, expected: before, css: after },
            reverse: { live: true, expected: after, css: before } }
        }
        if (child) updated = child.replace(updated)
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          mutation: { type: 'command', command: sourceCommand(source, updated) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
          patch: { handle: request.target, kind: report.kind, value: change.kind === 'text' ? change.value : imageUrl ?? report.rawText,
            ...(format && { format }),
            ...(recompute && { recompute }),
            ...(liveStyle && { liveStyle }),
            ...(lineBreaks && { lineBreaks }),
            ...(change.kind === 'text' && { live: { selector: report.live.selector,
              index: report.live.index, guard: report.live.guard, ...(child && { frame: nested }), ...(restore && { restore }) } }) } }
      }
      let sourceScan: ReturnType<typeof scanHtmlSource> | undefined
      const sourceTokens = () => (sourceScan ??= scanHtmlSource(source)).tokens
      const sourceAnalysis = analyzeHtmlAuthoringRecords(source, sourceTokens)
      const sourceRecords = sourceAnalysis.authoringRecords
      const described = record.report.authoring
      const existing = described && sourceRecords[described.authorKey]
      const ownsValue = existing && (request.change.kind === 'text' ? existing.overrides.text !== undefined
        : request.change.kind === 'image' ? existing.overrides.src !== undefined
          : request.change.kind === 'style' ? Boolean(existing.overrides.style) : true)
      // The DOM geometry owner only exposes an independently styled text box.
      // Keep its style in the same author record so formatting does not reload
      // the page or turn a shared-parent text run into a whole-parent edit.
      const independentTextStyle = request.change.kind === 'style' && record.report.kind === 'text'
        && Boolean(record.report.geometry) && record.report.bindingStatus === 'bound'
      const useRecord = request.change.kind === 'geometry' || request.change.kind === 'inline-image' || ownsValue || independentTextStyle
      let authoring = resolvedRecord.locator.authoring ?? (useRecord ? described : undefined)
      if (authoring && !range) {
        // One bound run owns a block's transform and wrapping image, even
        // when a sibling run was hit. Keep the actual hit for text and the ACK.
        const block = request.change.kind === 'inline-image' || (request.change.kind === 'geometry' && request.change.geometry.textBlock)
          ? record.report.geometry?.textBlock : undefined
        const otherRun = block && block.authorKey !== authoring.authorKey
        if (otherRun) {
          authoring = { authorKey: block.authorKey, record: sourceRecords[block.authorKey]
            ?? { kind: 'text', binding: block.binding, scope: block.scope, overrides: {} } }
        }
        let authorSource = source
        let anchoredBinding = false
        const changes: Array<{ from: number; to: number; inserted: number }> = []
        // A different run may live in a sibling inline element. Its source
        // locator cannot be used to stamp the block owner's DOM anchor.
        if (!otherRun && request.change.kind === 'geometry' && !resolvedRecord.locator.authoring) {
          const steps = authoring.record.binding.path
          if (!steps.length) return { status: 'rejected', reason: 'not-editable' }
          const locator = resolvedRecord.locator
          const element = sourceTokens().find(token => token.kind === 'start-tag' && token.span.start === locator.elementSpan.start)
          // Several text leaves can share one source element. Its existing
          // software anchor belongs to that element, not the last edited leaf.
          const anchor = element?.attributes?.find(attribute => attribute.name === 'data-cw-author-key')?.decodedValue || authoring.authorKey
          // The live binding and the persisted draft must describe the same
          // address. Only the anchored leaf has attributes.
          const path = steps.map(({ tag, index }, i) => i === steps.length - 1
            ? { tag, index, attributes: { 'data-cw-author-key': anchor } } : { tag, index })
          if (anchor === authoring.authorKey && !element?.attributes?.some(attribute => attribute.name === 'data-cw-author-key' && attribute.decodedValue === anchor)) {
            const patch = applyHtmlSourceEdit(source, { type: 'attributes', target: { kind: 'element', from: locator.elementSpan.start,
              to: locator.elementSpan.end }, patch: { 'data-cw-author-key': anchor } })
            if (!patch.ok) return { status: 'rejected', reason: patch.reason }
            authorSource = patch.source
            changes.push(...patch.changes)
          }
          anchoredBinding = true
          authoring = { ...authoring, record: { ...authoring.record, binding: { ...authoring.record.binding, path } } }
        }
        const records = readHtmlAuthoringRecords(source)
        const previous = records[authoring.authorKey]
        let current = previous ? { ...previous, ...(anchoredBinding ? { binding: authoring.record.binding } : {}) } : authoring.record
        if (request.change.kind === 'text') {
          current = atTextRevision(current, authoring.record.binding.baseline)
          const { textOrigin } = authoring.record.binding
          if (textOrigin && !current.binding.textOrigin) current = { ...current, binding: { ...current.binding, textOrigin } }
        }
        const call = record.report.jsxCall
        if (!otherRun && !current.binding.jsxLiteral && call?.reactKey && call.count === 1 && context.jsxMaps && current.kind === 'text') {
          const literal = await locateJsxText(context.rootRealPath, context.jsxMaps, { call,
            value: record.report.rawText, tag: record.report.domPath.at(-1)?.name ?? '' })
          if (literal && !literal.declaration)
            current = { ...current, binding: { ...current.binding, jsxLiteral: true } }
        }
        const overrides = { ...current.overrides }
        let dragBasis: DragBasis | undefined
        let patchValue = record.report.rawText
        if (request.change.kind === 'text') { overrides.text = request.change.value; patchValue = request.change.value }
        else if (request.change.kind === 'inline-image') {
          const { src, alt, side, width, free } = request.change
          overrides.inlineImage = { src, alt, side, width, ...(free && { free }) }
        } else if (request.change.kind === 'image') {
          overrides.src = patchValue = imageUrl!
        } else if (request.change.kind === 'geometry') {
          // Only the source writer can distinguish a positioned inset from
          // a flex gap. Keep the frozen gesture basis until it sees the box.
          const geometry = { ...overrides.geometry, ...request.change.geometry }
          const observed = record.report.geometry
          if (observed) dragBasis = {
            ...(geometry.control ? observed.control : geometry.textBlock ? observed.textBlock : observed.basis),
            computedTranslate: observed.computedTranslate, linear: observed.linear,
          }
          overrides.geometry = geometry
        }
        else {
          const style = { ...overrides.style }
          if (overrides.geometry) overrides.geometry = { ...overrides.geometry }
          for (const [key, value] of Object.entries(request.change.patch)) {
            if (value === null) delete style[key]; else style[key] = value
            exitGeometryStyleProperty(overrides.geometry, key)
          }
          overrides.style = style
        }
        let updated = source, resources: DocumentResources | undefined
        try {
          const chain = current.scope?.['html:sources']
          const framePath = current.scope?.['html:frame']
          if (chain && chain !== '[]' || framePath?.includes('@')) {
            if (previous) return { status: 'rejected', reason: 'not-editable' }
            const edited = await editHtmlFrameSource(authorSource, authoring.authorKey, { ...current, overrides },
              context, snapshot.binding.kind === 'untitled' ? snapshot.model.resources : undefined, dragBasis)
            if (!edited) return { status: 'rejected', reason: 'source-changed' }
            updated = edited.source
            resources = edited.resources
            if (edited.change) changes.push(edited.change)
          } else {
            records[authoring.authorKey] = { ...current, overrides }
            updated = patchHtmlAuthoringRecords(authorSource, records, {
              drag: dragBasis && { key: authoring.authorKey, basis: dragBasis },
              ...(authorSource === source ? { tokens: sourceTokens } : {}),
              sources: await prepareHtmlFramePassiveResources(
                neededHtmlFrameSources(authoring.record.scope, { ...sourceAnalysis.frameSources, ...context.frameSources }),
                snapshot.binding.kind === 'file' ? context.rootRealPath : snapshot.model.resources),
            }, changes)
          }
        } catch (error) {
          if (error instanceof UnresolvedHtmlAuthoringEdit) return { status: 'rejected', reason: 'not-editable' }
          throw error
        }
        if (updated === source && !resources) return { status: 'unchanged', revision: snapshot.revision }
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          textChanges: { source: changes, flow: [] },
          mutation: { type: 'command', command: sourceCommand(source, updated, resources) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true,
          patch: { handle: request.target, kind: record.report.kind, value: patchValue } }
      }
      const located = locateHtmlSourceTarget(source, record.report, {
        documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
        bindingVersion: request.bindingVersion,
      })
      if (located.status !== 'editable') return { status: 'rejected', reason: 'source-changed' }
      const locator = located.locator
      if (request.change.kind === 'style') {
        const { patch } = request.change
        const run = range || (locator.hasTextSiblings && isTextRunStyle(patch))
        const edit = run ? prepareHtmlRunStyle(source, locator.valueSpan, patch, authorSpotIsSvgText({ binding: described?.record.binding }), range)
          : prepareHtmlSourceEdit(source, { type: 'style', target: { kind: 'element', from: locator.elementSpan.start, to: locator.elementSpan.end }, patch })
        if (!edit.ok) return { status: 'rejected', reason: edit.reason }
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          textChanges: { source: edit.changes, flow: [] },
          mutation: { type: 'command', command: sourceCommand(source, edit.source) } })
        if (result.status !== 'applied') return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision } : { status: 'rejected', reason: 'conflict' }
        return { status: 'applied', revision: result.revision, savedRevision: null, dirty: true, patch: { handle: request.target, kind: record.report.kind, value: record.report.rawText } }
      }
      if (request.change.kind === 'geometry' || request.change.kind === 'inline-image') return { status: 'rejected', reason: 'not-editable' }
      const original = record.resolved
      if (original.status !== 'editable' || (request.change.kind === 'text' && !locator.valueSpan)
        || Boolean(locator.valueSpan) !== Boolean(original.locator.valueSpan)
        || (locator.valueSpan && source.slice(locator.valueSpan.start, locator.valueSpan.end) !== original.locator.expectedRaw)
        || locator.elementSpan.start !== original.locator.elementSpan.start) return { status: 'rejected', reason: 'source-changed' }
      let patchValue: string
      let edits: Splice[] = []
      if (request.change.kind === 'text') {
        patchValue = request.change.value
        let replacement = escapeHtmlText(patchValue)
        const previousRaw = locator.valueSpan ? source.slice(locator.valueSpan.start, locator.valueSpan.end) : ''
        if (previousRaw.includes('\r\n') || (source.includes('\r\n') && !/(^|[^\r])\n/.test(source))) {
          replacement = replacement.replace(/\r?\n/g, '\r\n')
        }
        if (locator.valueSpan) {
          edits.push({ from: locator.valueSpan.start, to: locator.valueSpan.end, text: replacement })
          for (const patch of speechSourcePatches(source, [{ ...locator.valueSpan, text: replacement }]))
            edits.push({ from: patch.start, to: patch.end, text: patch.text })
        }
      } else {
        patchValue = imageUrl!
        const scan = scanHtmlSource(source)
        const tag = scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === locator.elementSpan.start)
        const attribute = tag?.attributes?.find(value => value.name === 'src')
        if (!tag || (locator.valueSpan && !attribute?.valueSpan) || (!locator.valueSpan && attribute)) {
          return { status: 'rejected', reason: 'source-changed' }
        }
        const responsive = pictureTagEdits(source, [locator.elementSpan.start], patchValue, request.change.mimeType, !!record.picture)
        if (!responsive) return { status: 'rejected', reason: 'not-editable' }
        edits = responsive
      }
      const changes: Array<{ from: number; to: number; inserted: number }> = []
      let updated = applySplices(source, edits, changes)
      if (updated === null) return { status: 'rejected', reason: 'not-editable' }
      if (wrap && !locator.hasTextSiblings) {
        const { start, end } = locator.elementSpan
        const tag = sourceTokens().find(t => t.kind === 'start-tag' && t.span.start === start)
        const before = tag?.attributes?.find(a => a.name === 'style')?.decodedValue
        const after = inlineTextBreakStyle(before, wrap)
        // A speaker can precede the field, follow it, or be on it. Only
        // earlier splices shift the respective element boundary.
        const mapped = (offset: number) => edits.reduce((next, e) =>
          e.to <= offset ? next + e.text.length - (e.to - e.from) : next, offset)
        const edit = after !== undefined && after !== before && applyHtmlSourceEdit(updated, { type: 'attributes',
          target: { kind: 'element', from: mapped(start), to: mapped(end) }, patch: { style: after } })
        if (edit && edit.ok && edit.changed) {
          const domPath = report.domPath
          lineBreaks = { forward: { domPath, attributes: before === undefined ? {} : { style: before }, style: after ?? null },
            reverse: { domPath, attributes: after == null ? {} : { style: after }, style: before ?? null } }
          updated = edit.source
          changes.push(...edit.changes)
        }
      }
      // An exact source edit retains this object's unrelated geometry/style owner.
      if (described && existing) {
        sourceRecords[described.authorKey] = { ...existing, binding: { ...existing.binding, baseline: patchValue } }
        updated = patchHtmlAuthoringRecords(updated, sourceRecords, {}, changes)
      }
      if (updated === source) return { status: 'unchanged', revision: snapshot.revision }
      const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
        operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
        textChanges: { source: changes, flow: [] },
        mutation: { type: 'command', command: sourceCommand(source, updated) } })
      if (result.status !== 'applied') {
        return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
      }
      return { status: 'applied', revision: result.revision, savedRevision: null,
        dirty: true, patch: { handle: request.target, kind: request.change.kind, value: patchValue,
          ...(lineBreaks && { lineBreaks }),
          ...(described && existing ? { authoringRecords: sourceRecords } : {}),
          ...(request.change.kind === 'image' && edits.filter(edit => edit.to > edit.from).length > 1 ? { rewroteResponsive: true } : {}) } }
    })
  }
}
