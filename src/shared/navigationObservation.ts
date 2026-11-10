import type { TeacherControllerAction } from './contracts/component-platform/teacherController'

/** Read-only facts from the mounted navigation owner, scoped to the current
 * location and globals. Built-in controller components may also register here;
 * neither binding coverage nor host fallback proves an author's experience. */
export interface FormalNavigationObservation {
  source: 'live-formal-bindings'
  locationId: string | null
  formalBindings: readonly TeacherControllerAction[]
  hostFallback: { policy: 'auto' | 'intentionally-hidden'; supplements: Array<'previous' | 'next' | 'directory'> }
  journeyEvidence: 'unverified'
}
