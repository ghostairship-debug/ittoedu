import { componentRootInstance, componentSurface, type ComponentContainerReadModel } from '../contracts/component-platform/project'
import { z } from 'zod'
import type { DocumentModel, DocumentSnapshot } from './document'
import type { ObservationResult } from './toolPorts'

const identity = z.string().trim().min(1).max(200)
export const MAX_VIEW_CHECK_STEPS = 12
const MAX_VIEWPORT_AREA = 4_194_304
const viewportAreaLimit = `观察视口总面积不能超过 ${MAX_VIEWPORT_AREA} CSS 像素`
export const observationViewportSchema = z.object({ width: z.number().int().min(240).max(4096),
  height: z.number().int().min(200).max(4096) }).strict()
  .refine(value => value.width * value.height <= MAX_VIEWPORT_AREA, viewportAreaLimit)
  .describe(viewportAreaLimit)
export const htmlObservationOptions = {
  viewport: observationViewportSchema.optional(),
  query: z.string().optional(), offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(), cursor: z.string().min(1).optional(),
  purpose: z.enum(['required', 'diagnostic']).optional(),
}
const observeOptions = { ...htmlObservationOptions, detail: z.enum(['auto', 'low', 'high', 'state', 'errors']).optional(),
  clip: z.object({ x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().positive(), height: z.number().finite().positive() }).strict().optional(),
}
export const viewObserveInputSchema = z.union([
  z.object({ target: identity, ...observeOptions }).strict(),
  z.object({ project: z.string().min(1).max(1000).optional(), path: z.string().min(1).max(500), ...observeOptions }).strict(),
  z.object(observeOptions).strict(),
]).refine(value => !(value.cursor && value.viewport), '改变观察尺寸请省略 cursor 并重新观察')
  .refine(value => !(value.detail === 'state' && value.clip), 'clip 用于裁剪截图，只查状态请省略 clip')
  .refine(value => value.detail !== 'errors' || !(value.viewport || value.clip || value.cursor
    || value.query !== undefined || value.offset !== undefined || value.limit !== undefined),
    'errors 只读取当前 HTML 预览已捕获的错误，不接受截图或分页参数')
export type ViewObserveInput = z.infer<typeof viewObserveInputSchema>
export const isViewObservationTool = (name: string): boolean =>
  name === 'view.observe' || name === 'view.click' || name === 'view.input' || name === 'view.check'

export type ViewObservationIdentity = ObservationResult['identity']
export type ViewObservationSnapshot = DocumentSnapshot & { model: Extract<DocumentModel, { kind: 'course-v10' }> }

/** Undefined selects the author's playback start; null explicitly selects the base. */
export function observationEntryState(project: ComponentContainerReadModel, locationId: string, stateId?: string | null): string | null {
  return stateId === undefined ? componentSurface(project, locationId)?.presentation?.initialStateId ?? null : stateId
}

/** Host-only provenance for an isolated checker's immutable runtime. It is not a tool input or author grant. */
export const frozenCandidateObservationBindingSchema = z.object({
  candidateId: z.string().min(1), scope: z.string().min(1), scopeVersion: z.string().min(1),
}).strict()
export type FrozenCandidateObservationBinding = z.infer<typeof frozenCandidateObservationBindingSchema>

export function sameFrozenCandidateObservation(a?: FrozenCandidateObservationBinding, b?: FrozenCandidateObservationBinding): boolean {
  return a === undefined && b === undefined || !!a && !!b
    && a.candidateId === b.candidateId && a.scope === b.scope && a.scopeVersion === b.scopeVersion
}

export interface ViewObservationCapture {
  identity: ViewObservationIdentity
  png: Uint8Array
  width: number
  height: number
  structure: readonly string[]
  diagnostics: readonly string[]
  runtimeDiagnostics?: import('../componentRuntimeObservation').ComponentRuntimeObservation[]
  navigation?: import('../navigationObservation').FormalNavigationObservation
  renderedContent?: import('./renderedContent').RenderedContentObservation
}

export function sameObservationTarget(a: ViewObservationIdentity, b: ViewObservationIdentity): boolean {
  return a.documentId === b.documentId && a.epoch === b.epoch && a.revision === b.revision
    && a.locationId === b.locationId && (a.stateId ?? null) === (b.stateId ?? null)
}

export function sameObservationIdentity(a: ViewObservationIdentity, b: ViewObservationIdentity): boolean {
  return sameObservationTarget(a, b) && a.viewGeneration === b.viewGeneration
}

export function observationSnapshotMatches(snapshot: DocumentSnapshot, identity: ViewObservationIdentity,
  projectId: string): snapshot is ViewObservationSnapshot {
  if (snapshot.documentId !== identity.documentId || snapshot.epoch !== identity.epoch
    || snapshot.revision !== identity.revision || snapshot.model.kind !== 'course-v10'
    || snapshot.model.project.id !== projectId) return false
  const project = snapshot.model.project, surface = componentSurface(project, identity.locationId)
  if (surface) return !identity.stateId || Boolean(surface.presentation?.states.some(state => state.id === identity.stateId))
  // Programs occupy a formal root, but do not own container presentation states.
  return !identity.stateId && Boolean(componentRootInstance(project, identity.locationId))
}
