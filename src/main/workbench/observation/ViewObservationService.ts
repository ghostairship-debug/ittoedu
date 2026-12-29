import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ObservationClip, ObservationResult, ObservationServicePort, ObservationViewport, PageObservationResult } from '../../../shared/workbench/toolPorts'
import { getImageDecoder } from '../imageDecoder'
import { frozenCandidateObservationBindingSchema, glxObservationTarget, observationSnapshotMatches, sameFrozenCandidateObservation,
  sameObservationIdentity, sameObservationTarget, type FrozenCandidateObservationBinding,
  type ViewObservationCapture, type ViewObservationIdentity, type ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { ObservationImageStore } from './ObservationImageStore'
import { observationDocumentIdentityMatches, type ViewObservationDocumentIdentity } from './observationSourceIdentity'
import { previewQuickFacts } from './previewQuickFacts'

export interface ViewObservationServiceOptions {
  snapshot(documentId: string): Promise<DocumentSnapshot>
  /** The first snapshot proves project and location; later checks only need the canonical head. */
  currentIdentity?(documentId: string): Promise<ViewObservationDocumentIdentity>
  /** Return null unless the mounted host has the exact requested identity. */
  captureLive?(input: { identity: ViewObservationIdentity; signal?: AbortSignal }): Promise<ViewObservationCapture | null>
  captureIsolated(input: { identity: ViewObservationIdentity; snapshot: ViewObservationSnapshot;
    viewport?: ObservationViewport; signal?: AbortSignal }): Promise<ViewObservationCapture>
  images: ObservationImageStore
  /** One isolated GLX preview owns both the pixels and action handles. */
  observeInteractive?(input: { runId: string; identity: ViewObservationIdentity; snapshot: ViewObservationSnapshot;
    projectId: string; frozenCandidate?: FrozenCandidateObservationBinding;
    viewport?: ObservationViewport; detail?: 'state'; signal?: AbortSignal }): Promise<PageObservationResult>
}

type ViewObservationInput = Parameters<ObservationServicePort['observe']>[0]
export interface FrozenViewObservationInput {
  runId: string
  requestId: string
  /** The same host-captured source bytes that produced this candidate's scope version. */
  snapshot: ViewObservationSnapshot
  /** Explicit host binding opts into the existing persistent action runtime. */
  frozenCandidate?: FrozenCandidateObservationBinding
  locationId: string
  stateId?: string | null
  detail?: 'state'
  viewport?: ObservationViewport
  clip?: ObservationClip
  signal?: AbortSignal
}

function assertFresh(snapshot: DocumentSnapshot, identity: ViewObservationIdentity, projectId: string): asserts snapshot is ViewObservationSnapshot {
  if (!observationSnapshotMatches(snapshot, identity, projectId)) throw new Error('观察目标已改变，请重新读取页面目标')
}

/** Validates both sides of capture, so a late frame cannot be assigned to a new revision. */
export class ViewObservationService implements ObservationServicePort {
  private readonly stopped = new Set<string>()
  private readonly frozenCaptures = new Map<string, Set<{ controller: AbortController; settled: Promise<void> }>>()
  constructor(private readonly options: ViewObservationServiceOptions) {}
  async stopRun(runId: string): Promise<void> {
    this.stopped.add(runId)
    const captures = [...this.frozenCaptures.get(runId) ?? []]
    for (const capture of captures) capture.controller.abort('run-stopped')
    await Promise.allSettled(captures.map(capture => capture.settled))
    await this.options.images.clearRun(runId)
  }

  /** Ordinary frozen pixels use a one-use preview. Only a host-bound interactive
   * checker selects its own persistent runtime; neither reads the live document. */
  observeFrozen(input: FrozenViewObservationInput & { detail?: never }): Promise<ObservationResult>
  observeFrozen(input: FrozenViewObservationInput): Promise<PageObservationResult>
  async observeFrozen(input: FrozenViewObservationInput): Promise<PageObservationResult> {
    if (!input.runId || !input.requestId || input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
    const snapshot = structuredClone(input.snapshot)
    const frozenCandidate = input.frozenCandidate === undefined ? undefined : frozenCandidateObservationBindingSchema.parse(input.frozenCandidate)
    const target = glxObservationTarget(snapshot, { pageId: input.locationId, stateId: input.stateId })
    if (!target || target.locationId !== input.locationId) throw new Error('冻结观察的来源、页面或展示状态身份无效')
    const stateId = frozenCandidate ? input.stateId : target.stateId
    const identity: ViewObservationIdentity = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      locationId: input.locationId, ...(stateId === undefined ? {} : { stateId }) }
    const controller = new AbortController(), cancel = () => controller.abort(input.signal?.reason)
    input.signal?.addEventListener('abort', cancel, { once: true })
    if (input.signal?.aborted) cancel()
    let settled!: () => void
    const entry = { controller, settled: new Promise<void>(resolve => { settled = resolve }) }
    let captures = this.frozenCaptures.get(input.runId)
    if (!captures) { captures = new Set(); this.frozenCaptures.set(input.runId, captures) }
    captures.add(entry)
    let image: ObservationResult['image'] | undefined, delivered = false
    const active = () => {
      if (controller.signal.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
    }
    try {
      active()
      if (frozenCandidate) {
        if (!this.options.observeInteractive) throw new Error('当前宿主没有冻结候选的可操作观察载体')
        const observation = await this.options.observeInteractive({ runId: input.runId, identity, snapshot,
          projectId: target.projectId, frozenCandidate, viewport: input.viewport, detail: input.detail, signal: controller.signal })
        image = observation.image
        active()
        if (observation.source !== 'isolated-published'
          || !sameFrozenCandidateObservation(observation.frozenCandidate, frozenCandidate)
          || !observationSnapshotMatches(snapshot, observation.identity, target.projectId)
          || observation.identity.locationId !== identity.locationId
          || input.stateId !== undefined && (observation.identity.stateId ?? null) !== input.stateId)
          throw new Error('冻结操作会话的画面与原候选或范围身份不符')
        const result = await this.crop(input.runId, observation, input.clip, controller.signal)
        image = result.image
        active()
        delivered = true
        return result
      }
      const capture = await this.options.captureIsolated({ identity, snapshot, viewport: input.viewport, signal: controller.signal })
      active()
      if (!sameObservationIdentity(capture.identity, identity)) throw new Error('冻结捕获画面的身份与候选不一致')
      image = await this.options.images.put(input.runId, capture.png, capture.width, capture.height)
      active()
      const result: ObservationResult = { source: 'isolated-published', identity,
        coverage: { width: capture.width, height: capture.height,
          ...(capture.viewport || input.viewport ? { viewport: capture.viewport ?? input.viewport } : {}) },
        quickFacts: previewQuickFacts(capture),
        structure: capture.structure, diagnostics: capture.diagnostics,
        ...(capture.runtimeDiagnostics ? { runtimeDiagnostics: capture.runtimeDiagnostics } : {}),
        ...(capture.navigation ? { navigation: capture.navigation } : {}),
        ...(capture.renderedContent ? { renderedContent: capture.renderedContent } : {}), image }
      const cropped = await this.crop(input.runId, result, input.clip, controller.signal, capture.png)
      image = cropped.image
      active()
      delivered = true
      return cropped
    } finally {
      input.signal?.removeEventListener('abort', cancel)
      try { if (image && !delivered) await this.options.images.discard(input.runId, image.resourceId) }
      finally {
        captures.delete(entry)
        if (!captures.size && this.frozenCaptures.get(input.runId) === captures) this.frozenCaptures.delete(input.runId)
        settled()
      }
    }
  }

  private async assertCurrent(identity: ViewObservationIdentity, projectId: string): Promise<void> {
    if (this.options.currentIdentity) {
      if (!observationDocumentIdentityMatches(await this.options.currentIdentity(identity.documentId), identity))
        throw new Error('观察目标已改变，请重新读取页面目标')
    } else assertFresh(await this.options.snapshot(identity.documentId), identity, projectId)
  }

  observe(input: ViewObservationInput & { detail?: never }): Promise<ObservationResult>
  observe(input: ViewObservationInput): Promise<PageObservationResult>
  async observe(input: ViewObservationInput): Promise<PageObservationResult> {
    const identity: ViewObservationIdentity = { documentId: input.documentId, epoch: input.epoch,
      revision: input.revision, locationId: input.locationId,
      ...(input.stateId === undefined ? {} : { stateId: input.stateId }),
      ...(input.viewGeneration === undefined ? {} : { viewGeneration: input.viewGeneration }) }
    if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
    const snapshot = await this.options.snapshot(input.documentId)
    assertFresh(snapshot, identity, input.projectId)
    if (identity.stateId === undefined) identity.stateId = glxObservationTarget(snapshot, { pageId: identity.locationId })!.stateId
    if (this.options.observeInteractive) {
      const observation = await this.options.observeInteractive({ runId: input.runId, identity, snapshot: structuredClone(snapshot),
        projectId: input.projectId, viewport: input.viewport, detail: input.detail, signal: input.signal })
      if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
      // Interactive playback has its own host generation, distinct from an editor view token.
      if (!sameObservationTarget(observation.identity, identity))
        throw new Error('操作会话的画面与请求目标不符')
      await this.assertCurrent(identity, input.projectId)
      const result = await this.crop(input.runId, observation, input.clip, input.signal)
      if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
      await this.assertCurrent(identity, input.projectId)
      return result
    }
    let capture: ViewObservationCapture | null = null
    let source: ObservationResult['source'] = 'isolated-published'
    // A missing generation cannot prove the mounted host belongs to this view.
    if (!input.viewport && identity.viewGeneration && this.options.captureLive) {
      const candidate = await this.options.captureLive({ identity, signal: input.signal })
      if (candidate && sameObservationIdentity(candidate.identity, identity)) { capture = candidate; source = 'live' }
    }
    if (!capture) capture = await this.options.captureIsolated({ identity, snapshot: structuredClone(snapshot), viewport: input.viewport, signal: input.signal })
    if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
    if (!sameObservationIdentity(capture.identity, identity)) throw new Error('捕获画面的宿主身份与请求目标不符')
    await this.assertCurrent(identity, input.projectId)
    if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
    const image = await this.options.images.put(input.runId, capture.png, capture.width, capture.height)
    let croppedImageId: string | undefined
    let delivered = false
    try {
      if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
      await this.assertCurrent(identity, input.projectId)
      const result = await this.crop(input.runId, { source, identity, coverage: { width: capture.width, height: capture.height,
        ...(capture.viewport || input.viewport ? { viewport: capture.viewport ?? input.viewport } : {}) },
        quickFacts: previewQuickFacts(capture),
        structure: capture.structure, diagnostics: capture.diagnostics, ...(capture.runtimeDiagnostics ? { runtimeDiagnostics: capture.runtimeDiagnostics } : {}),
        ...(capture.navigation ? { navigation: capture.navigation } : {}),
        ...(capture.renderedContent ? { renderedContent: capture.renderedContent } : {}), image }, input.clip, input.signal, capture.png)
      if (result.image && result.image.resourceId !== image.resourceId) croppedImageId = result.image.resourceId
      if (input.signal?.aborted || this.stopped.has(input.runId)) throw new Error('观察已取消')
      await this.assertCurrent(identity, input.projectId)
      delivered = true
      return result
    } finally {
      if (!delivered) {
        await this.options.images.discard(input.runId, image.resourceId)
        if (croppedImageId) await this.options.images.discard(input.runId, croppedImageId)
      }
    }
  }

  private async crop(runId: string, observation: PageObservationResult, requested?: ObservationClip, signal?: AbortSignal,
    capturedBytes?: Uint8Array): Promise<PageObservationResult> {
    if (!requested) return observation
    if (!observation.image) throw new Error('局部截图需要原画面，请省略 detail=state')
    const viewport = observation.coverage.viewport ?? { width: observation.coverage.width, height: observation.coverage.height }
    if (![requested.x, requested.y, requested.width, requested.height].every(Number.isFinite)
      || requested.width <= 0 || requested.height <= 0 || requested.x >= viewport.width || requested.y >= viewport.height
      || requested.x + requested.width <= 0 || requested.y + requested.height <= 0)
      throw new Error(`局部观察clip不在当前viewport内；请按原CSS像素坐标读取范围0,0,${viewport.width},${viewport.height}`)
    const leftEdge = Math.max(0, requested.x), topEdge = Math.max(0, requested.y)
    const clip = { x: leftEdge, y: topEdge, width: Math.min(requested.x + requested.width, viewport.width) - leftEdge,
      height: Math.min(requested.y + requested.height, viewport.height) - topEdge }
    const originalImage = observation.image
    const originalBytes = capturedBytes ?? (await this.options.images.read(runId, originalImage.resourceId)).bytes
    const scale = { x: originalImage.width / viewport.width, y: originalImage.height / viewport.height }
    const left = Math.floor(clip.x * scale.x), top = Math.floor(clip.y * scale.y)
    const width = Math.min(originalImage.width, Math.ceil((clip.x + clip.width) * scale.x)) - left
    const height = Math.min(originalImage.height, Math.ceil((clip.y + clip.height) * scale.y)) - top
    const capturedClip = { x: left / scale.x, y: top / scale.y, width: width / scale.x, height: height / scale.y }
    const bytes = await getImageDecoder()(originalBytes).extract({ left, top, width, height }).png().toBuffer()
    if (signal?.aborted || this.stopped.has(runId)) throw new Error('观察已取消')
    const image = await this.options.images.put(runId, bytes, width, height)
    // Handles continue to address the original page. Cropping never remaps or
    // synthesizes an action point; only controls intersecting the clip are shown.
    const elements = observation.elements?.filter(({ rect }) => rect.x < capturedClip.x + capturedClip.width && rect.y < capturedClip.y + capturedClip.height
      && rect.x + rect.width > capturedClip.x && rect.y + rect.height > capturedClip.y)
    // Raw tool records retain this complete capture. The model projection omits
    // it and links context.read to the original tool record instead.
    const result = { ...observation,
      fullObservation: { ...observation, imageDataUrl: `data:image/png;base64,${Buffer.from(originalBytes).toString('base64')}` },
      image, originalImage, ...(elements ? { elements } : {}),
      coverage: { width, height, viewport, clip: capturedClip, scale, coordinateSpace: 'preview-viewport-css-pixels' as const } }
    return result
  }

  async readResource(input: Parameters<ObservationServicePort['readResource']>[0]): ReturnType<ObservationServicePort['readResource']> {
    return this.options.images.read(input.runId, input.resourceId)
  }
}
