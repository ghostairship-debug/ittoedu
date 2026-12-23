import type { DocumentOperation, DocumentOperationResult, DocumentResources, DocumentSnapshot } from '../../../shared/workbench/document'
import { scanHtmlSource, indexHtmlElements } from '../../../shared/html/htmlSourceScanner'
import type { HtmlPreviewEditOutcome, HtmlPreviewRequest, HtmlPreviewResolvedTarget } from '../../../shared/workbench/htmlPreview'
import { htmlPreviewBindingVersion, htmlPreviewTargetReportSchema } from '../../../shared/workbench/htmlPreview'
import type { z } from 'zod'

type HtmlPreviewTargetReport = z.infer<typeof htmlPreviewTargetReportSchema>
import type { HtmlPreviewEditContext, HtmlPreviewEditPort } from './HtmlPreviewService'
import { escapeHtmlAttribute, escapeHtmlText, createHtmlSourceLocator, locateHtmlSourceTarget } from './htmlSourceLocator'
import { prepareHtmlImage } from './htmlImagePreparation'
import { replaceSrcsetUrls } from '../../../shared/html/responsiveImage'
import type { HtmlSourceEditOutcome } from '../../../shared/html/sourceEditCommands'
import { applyHtmlSourceEdit, exitGeometryStyleProperty, prepareHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import { analyzeHtmlAuthoringRecords, atTextRevision, patchHtmlAuthoringRecords, patchHtmlChildSource, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../../shared/html/htmlAuthoringRecords'
import { neededHtmlFrameSources } from '../../../shared/html/htmlFrameAuthoring'
import { prepareHtmlFramePassiveResources } from './htmlFramePassiveResources'
import { sourceDocumentFormat } from '../documentSourceResources'
import { locateJsxText } from './viteJsxText'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { locateScheduleRecord, planTableFields, scheduleValue, type HtmlTablePlan } from '../../../core/v2/tableDrivenUpdate'
import type { HtmlTableRequest } from '../../../shared/workbench/htmlPreview'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'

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
type EditRecord = { revision: number; report: HtmlPreviewTargetReport; resolved: HtmlPreviewResolvedTarget }
type Splice = { from: number; to: number; text: string }

export interface HtmlSourceEditDependencies {
  readDocument(documentId: string): Promise<DocumentSnapshot>
  execute(operation: DocumentOperation): Promise<DocumentOperationResult>
  withFileAccess<T>(work: () => Promise<T>): Promise<T>
}

// A child loaded from this untitled document has a source in its own resource
// map. Replace it in the same history entry, without editing a sibling file.
function draftFrameSource(resources: DocumentResources, base: string, observed: string) {
  const packages = Object.entries(resources.components).filter(([dir, files]) =>
    base.startsWith(dir + '/') && Object.hasOwn(files, base.slice(dir.length + 1)))
  const asset = Object.hasOwn(resources.assets, base)
  if (packages.length + Number(asset) !== 1) return
  const [dir, files] = packages[0] ?? ['', resources.assets]
  const path = dir ? base.slice(dir.length + 1) : base
  const bytes = files[path]!
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  if (original.slice(bom.length) !== observed) return
  return (source: string) => {
    const edited = { ...files, [path]: new TextEncoder().encode(bom + source) }
    return dir ? { ...resources, components: { ...resources.components, [dir]: edited } } : { ...resources, assets: edited }
  }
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

function attributeRemoval(source: string, tokenStart: number, tokenEnd: number, nameStart: number, valueEnd: number): Splice | null {
  let from = nameStart
  while (from > tokenStart && /\s/.test(source[from - 1]!)) from -= 1
  let to = valueEnd
  if (source[to] === '"' || source[to] === "'") to += 1
  if (from === nameStart || to > tokenEnd) return null
  return { from, to, text: '' }
}

function imageResponsiveEdits(source: string, elementStart: number, url: string, mimeType: string): Splice[] | null {
  const scan = scanHtmlSource(source)
  const index = indexHtmlElements(source, scan.tokens)
  const elementAt = index.elements.findIndex(element => element.startTag.start === elementStart)
  if (elementAt < 0) return null
  const element = index.elements[elementAt]!
  const parent = element.parent === null ? null : index.elements[element.parent]!
  const relevant = [element, ...(parent?.name === 'picture'
    ? index.elements.filter(candidate => candidate.parent === element.parent && candidate.name === 'source') : [])]
  const edits: Splice[] = []
  for (const node of relevant) {
    const token = scan.tokens.find(candidate => candidate.kind === 'start-tag' && candidate.span.start === node.startTag.start)
    if (!token) return null
    for (const attribute of token.attributes ?? []) {
      if (node.name === 'source' && attribute.name === 'type' && attribute.decodedValue?.toLowerCase() !== mimeType.toLowerCase()) {
        const removal = attributeRemoval(source, token.span.start, token.span.end, attribute.span.start, attribute.valueSpan?.end ?? attribute.span.end)
        if (removal) edits.push(removal)
        continue
      }
      if (attribute.name !== 'srcset') continue
      if (!attribute.valueSpan) return null
      edits.push({ from: attribute.valueSpan.start, to: attribute.valueSpan.end,
        text: escapeHtmlAttribute(replaceSrcsetUrls(attribute.decodedValue ?? '', url), attribute.quote) })
    }
  }
  return edits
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
  private readonly sources = new Map<string, { source: string; revision: number; locator: ReturnType<typeof createHtmlSourceLocator> }>()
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
      const edit = prepareHtmlSourceEdit(source, request.command)
      if (!edit.ok) return { status: 'rejected', reason: edit.reason, message: edit.message }
      if (!edit.changed) return { status: 'unchanged', revision: snapshot.revision }
      const updated = edit.source
      const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
        operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
        textChanges: { source: edit.changes, flow: [] },
        mutation: { type: 'command', command: { type: 'markdown.replace', source: updated } } })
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
    const targets = request.targets.map(report => {
      let resolved = source.locateTarget(report, identity)
      if (resolved.status !== 'editable' && report.authoring?.record.kind === report.kind
        && report.bindingStatus !== 'unresolved' && report.bindingStatus !== 'source-required') {
        resolved = { handle: report.handle, status: 'editable', locator: { ...identity, targetKind: report.kind,
          elementSpan: { start: 0, end: 0 }, valueSpan: null, attributeName: report.attributeName,
          expectedRaw: report.rawText, authoring: report.authoring } }
      }
      this.records.set(recordKey(request.leaseId, request.loadId, report.handle), { revision: request.revision, report, resolved })
      return resolved
    })
    return { revision: context.snapshot.revision, targets }
  }

  async edit(request: EditRequest, context: HtmlPreviewEditContext): Promise<HtmlPreviewEditOutcome> {
    const record = this.records.get(recordKey(request.leaseId, request.loadId, request.target))
    if (!record || record.revision !== request.baseRevision || record.resolved.status !== 'editable'
      || ((request.change.kind === 'text' || request.change.kind === 'image') && record.report.kind !== request.change.kind)) return { status: 'rejected', reason: 'not-editable' }
    if (request.change.kind === 'image' && record.report.attributeName !== 'src') return { status: 'rejected', reason: 'not-editable' }
    if (request.change.kind === 'inline-image' && (record.report.kind !== 'text' || record.report.bindingStatus !== 'bound'
      || record.report.authoring?.record.kind !== 'text')) return { status: 'rejected', reason: 'not-editable' }
    const resolvedRecord = record.resolved
    return this.withEditAccess<HtmlPreviewEditOutcome>(context, async () => {
      const snapshot = await this.dependencies.readDocument(request.documentId)
      if (!matchingSnapshot(snapshot, request, context)) return { status: 'rejected', reason: 'stale-revision' }
      if (snapshot.model.kind !== 'text') return { status: 'rejected', reason: 'not-editable' }
      const source = snapshot.model.source
      let imageUrl: string | undefined
      if (request.change.kind === 'image') {
        try {
          imageUrl = await prepareHtmlImage({ file: snapshot.binding.kind === 'file' ? context : undefined,
            operationId: request.operationId, ...request.change })
        } catch { return { status: 'rejected', reason: 'not-editable' } }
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
      if (authoring) {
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
        let patchValue = record.report.rawText
        if (request.change.kind === 'text') { overrides.text = request.change.value; patchValue = request.change.value }
        else if (request.change.kind === 'inline-image') {
          const { src, alt, side, width, free } = request.change
          overrides.inlineImage = { src, alt, side, width, ...(free && { free }) }
        } else if (request.change.kind === 'image') {
          overrides.src = patchValue = imageUrl!
        } else if (request.change.kind === 'geometry') {
          // The gesture expresses percentages in its measured parent or
          // flex gap. CSS translate percentages would use the child's box.
          const geometry = { ...overrides.geometry, ...request.change.geometry }
          const basis = geometry.control ? record.report.geometry?.control : record.report.geometry?.textBlock
          if (geometry.fractionX !== undefined) {
            if (!basis?.width) return { status: 'rejected', reason: 'not-editable' }
            geometry.translateX = (geometry.translateX ?? 0) + geometry.fractionX * basis.width
            delete geometry.fractionX
          }
          if (geometry.fractionY !== undefined) {
            if (!basis?.height) return { status: 'rejected', reason: 'not-editable' }
            geometry.translateY = (geometry.translateY ?? 0) + geometry.fractionY * basis.height
            delete geometry.fractionY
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
          if ((chain && chain !== '[]' || framePath?.includes('@')) && snapshot.binding.kind === 'untitled') {
            const available = neededHtmlFrameSources(current.scope, context.frameSources ?? {})
            let reference: string | undefined
            try {
              const refs = JSON.parse(chain ?? '[]')
              if (Array.isArray(refs) && typeof refs.at(-1) === 'string') reference = refs.at(-1)
              else if (framePath) reference = Object.keys(available).find(key => framePath.endsWith('@' + key))
            } catch { return { status: 'rejected', reason: 'not-editable' } }
            const frame = reference && available[reference]
            if (!frame || previous) return { status: 'rejected', reason: 'not-editable' }
            const replace = draftFrameSource(snapshot.model.resources, frame.base, frame.html)
            if (!replace) return { status: 'rejected', reason: 'source-changed' }
            const child = patchHtmlChildSource(frame, authoring.authorKey, { ...current, overrides })
            if (child !== frame.html) resources = replace(child)
          } else {
            records[authoring.authorKey] = { ...current, overrides }
            updated = patchHtmlAuthoringRecords(authorSource, records, {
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
          mutation: { type: 'command', command: { type: 'markdown.replace', source: updated, ...(resources && { resources }) } } })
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
        const edit = prepareHtmlSourceEdit(source, { type: 'style', target: { kind: 'element', from: locator.elementSpan.start, to: locator.elementSpan.end }, patch: request.change.patch })
        if (!edit.ok) return { status: 'rejected', reason: edit.reason }
        const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
          textChanges: { source: edit.changes, flow: [] },
          mutation: { type: 'command', command: { type: 'markdown.replace', source: edit.source } } })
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
      let replacement: string
      let edits: Splice[] = []
      if (request.change.kind === 'text') {
        patchValue = request.change.value
        replacement = escapeHtmlText(patchValue)
        const previousRaw = locator.valueSpan ? source.slice(locator.valueSpan.start, locator.valueSpan.end) : ''
        if (previousRaw.includes('\r\n') || (source.includes('\r\n') && !/(^|[^\r])\n/.test(source))) {
          replacement = replacement.replace(/\r?\n/g, '\r\n')
        }
      } else {
        patchValue = imageUrl!
        const scan = scanHtmlSource(source)
        const tag = scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === locator.elementSpan.start)
        const attribute = tag?.attributes?.find(value => value.name === 'src')
        if (!tag || (locator.valueSpan && !attribute?.valueSpan) || (!locator.valueSpan && attribute)) {
          return { status: 'rejected', reason: 'source-changed' }
        }
        replacement = escapeHtmlAttribute(patchValue, attribute?.quote ?? '"')
        const responsive = imageResponsiveEdits(source, locator.elementSpan.start, patchValue, request.change.mimeType)
        if (!responsive) return { status: 'rejected', reason: 'not-editable' }
        edits = responsive
      }
      if (locator.valueSpan) edits.push({ from: locator.valueSpan.start, to: locator.valueSpan.end, text: replacement })
      else if (request.change.kind === 'image') {
        const scan = scanHtmlSource(source)
        const tag = scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === locator.elementSpan.start)
        if (!tag) return { status: 'rejected', reason: 'source-changed' }
        const insertion = source[tag.span.end - 2] === '/' ? tag.span.end - 2 : tag.span.end - 1
        edits.push({ from: insertion, to: insertion, text: ` src="${replacement}"` })
      }
      const changes: Array<{ from: number; to: number; inserted: number }> = []
      let updated = applySplices(source, edits, changes)
      if (updated === null) return { status: 'rejected', reason: 'not-editable' }
      // An exact source edit retains this object's unrelated geometry/style owner.
      if (described && existing) {
        sourceRecords[described.authorKey] = { ...existing, binding: { ...existing.binding, baseline: patchValue } }
        updated = patchHtmlAuthoringRecords(updated, sourceRecords, {}, changes)
      }
      if (updated === source) return { status: 'unchanged', revision: snapshot.revision }
      const result = await this.dependencies.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
        operationId: request.operationId, baseRevision: snapshot.revision, actor: 'human',
        textChanges: { source: changes, flow: [] },
        mutation: { type: 'command', command: { type: 'markdown.replace', source: updated } } })
      if (result.status !== 'applied') {
        return result.status === 'unchanged' ? { status: 'unchanged', revision: result.revision }
          : { status: 'rejected', reason: 'conflict' }
      }
      return { status: 'applied', revision: result.revision, savedRevision: null,
        dirty: true, patch: { handle: request.target, kind: request.change.kind, value: patchValue,
          ...(described && existing ? { authoringRecords: sourceRecords } : {}),
          ...(request.change.kind === 'image' && edits.length > 1 ? { rewroteResponsive: true } : {}) } }
    })
  }
}
