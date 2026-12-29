import { blockOnPage, entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { z } from 'zod'
import type { DocumentModel, DocumentSnapshot } from './document'
import type { ObservationResult } from './toolPorts'

const identity = z.string().trim().min(1).max(200)
export const MAX_VIEW_CHECK_STEPS = 12
const durationMs = z.number().int().min(1).max(10_000)
const point = z.strictObject({ x: z.number().nonnegative(), y: z.number().nonnegative() })
export const viewHandle = z.string().min(1).max(256)
export const viewInspectSchema = z.union([point, z.strictObject({ handle: viewHandle })])
const keyCode = z.string().regex(/^(Arrow(Left|Right|Up|Down)|Home|End|Space|Enter|Escape|Key[A-Z]|Digit[0-9])$/)
export const holdKeyAction = z.strictObject({ action: z.literal('holdKey'), durationMs, code: keyCode,
  withKey: keyCode.optional().describe('后半程加按的另一个键，一起松开') })
export const dragAction = z.strictObject({ action: z.literal('drag'), durationMs, pointer: z.enum(['mouse', 'touch']).optional(),
  withTouch: point.optional().describe('触摸拖动后半程加按的第二点，视口 CSS 像素，一起松开'),
  path: z.array(point).min(2).max(64).describe('预览视口 CSS 像素，首点须命中目标') })
export const viewGestureSchema = z.union([holdKeyAction, dragAction])
export type ViewGesture = z.infer<typeof viewGestureSchema>
export type ViewExpectation = { text: string } | { label: string; role?: string; value?: string } | { locationId: string; stateId?: string | null }
const MAX_VIEWPORT_AREA = 4_194_304
const viewportAreaLimit = `观察视口总面积不能超过 ${MAX_VIEWPORT_AREA} CSS 像素`
export const observationViewportSchema = z.object({ width: z.number().int().min(240).max(4096),
  height: z.number().int().min(200).max(4096) }).strict()
  .refine(value => value.width * value.height <= MAX_VIEWPORT_AREA, viewportAreaLimit)
  .describe(viewportAreaLimit)
export const htmlObservationOptions = {
  viewport: observationViewportSchema.optional(),
  inspect: viewInspectSchema.optional(),
  query: z.string().optional(), offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(), cursor: z.string().min(1).optional(),
  purpose: z.enum(['required', 'diagnostic']).optional(),
  clip: z.object({ x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().positive(), height: z.number().finite().positive() }).strict().optional(),
}
export const viewActionFramesSchema = z.strictObject({ durationMs, clip: htmlObservationOptions.clip })
export type ViewActionFrames = z.infer<typeof viewActionFramesSchema>
const observeOptions = { ...htmlObservationOptions, detail: z.enum(['auto', 'low', 'high', 'state', 'errors']).optional() }
export const viewObserveInputSchema = z.union([
  z.object({ target: identity, ...observeOptions }).strict(),
  z.object({ project: z.string().min(1).max(1000).optional(), path: z.string().min(1).max(500), ...observeOptions }).strict(),
  z.object(observeOptions).strict(),
]).refine(value => !(value.cursor && value.viewport), '改变观察尺寸请省略 cursor 并重新观察')
  .refine(value => !value.inspect || !(value.cursor || value.detail === 'errors'), 'inspect 需要新观察，请省略 cursor 和 detail=errors')
  .refine(value => !(value.detail === 'state' && value.clip), 'clip 用于裁剪截图，只查状态请省略 clip')
  .refine(value => value.detail !== 'errors' || !(value.clip || value.cursor
    || value.query !== undefined || value.offset !== undefined || value.limit !== undefined),
    'errors 只读取当前 HTML 预览已捕获的错误，不接受截图或分页参数')
export type ViewObserveInput = z.infer<typeof viewObserveInputSchema>
export const isViewObservationTool = (name: string): boolean =>
  name === 'view.observe' || name === 'view.click' || name === 'view.input' || name === 'view.check'

export type ViewObservationIdentity = ObservationResult['identity']
export type ViewObservationSnapshot = DocumentSnapshot & { model: Extract<DocumentModel, { kind: 'text' }> }

/** Only the relational view and isolated resource URLs travel to the preview window. */
export interface GlxObservationInput {
  manifest: ProjectData['manifest']
  deck: ProjectData['deck']
  canvas: ProjectData['canvas']
  frames: { pageId: string; blockId?: string; url: string }[]
  backgroundUrls?: Record<string, string>
  locationId: string
  stateId?: string | null
  viewport?: { width: number; height: number }
  responsive?: boolean
}

export function observationProjectId(snapshot: DocumentSnapshot): string | undefined {
  if (snapshot.model.kind !== 'text' || !snapshot.model.resources.glx) return
  try {
    const manifest = JSON.parse(snapshot.model.source)
    if (manifest?.schemaVersion === 2 && typeof manifest.projectId === 'string') return manifest.projectId
  } catch { /* An invalid manifest cannot identify a document. */ }
}

/** Resolve the current page or a unique page containing the requested original.
 * This is a light identity check. Never decode source files, media or Office bytes. */
export function glxObservationTarget(snapshot: DocumentSnapshot, options: {
  pageId?: string; path?: string; stateId?: string | null
} = {}) {
  const { documentId, epoch, revision, model } = snapshot
  const projectId = observationProjectId(snapshot)
  if (!projectId || model.kind !== 'text') return
  try {
    const decode = (key: string) => JSON.parse(new TextDecoder().decode(model.resources.assets['.guoling/' + key + '.json']))
    const deck: ProjectData['deck'] = decode('deck')
    const { pages } = deck
    const { states, blocks }: ProjectData['canvas'] = decode('canvas')
    const { path, pageId } = options
    let page = pages.find(item => item.id === pageId)
    if (path !== undefined) {
      const matches = pages.filter(item => item.path === path || blocks.some(b => b.path === path && blockOnPage(b, item.id)))
      page = matches.find(item => item.id === pageId) ?? (matches.length === 1 ? matches[0] : undefined)
    } else if (!pageId) {
      page = entryPage({ deck, manifest: JSON.parse(model.source) })
    }
    if (!page) return
    const locationId = page.id
    // undefined means use the initial state. An explicit null requests all blocks.
    const stateId = options.stateId === undefined
      ? states.find(s => s.pageId === locationId && s.initial)?.id ?? null : options.stateId
    if (stateId !== null && !states.some(s => s.pageId === locationId && s.id === stateId)) return
    return { documentId, epoch, revision, projectId, locationId, stateId }
  } catch { return }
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
  /** CSS pixel size. The PNG may be larger on displays with scaling. */
  viewport?: { width: number; height: number }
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
  projectId: string | undefined): snapshot is ViewObservationSnapshot {
  if (snapshot.documentId !== identity.documentId || snapshot.epoch !== identity.epoch
    || snapshot.revision !== identity.revision || !projectId || !identity.locationId) return false
  return glxObservationTarget(snapshot, { pageId: identity.locationId, stateId: identity.stateId })?.projectId === projectId
}
