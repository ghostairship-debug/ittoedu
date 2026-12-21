/** An observed link is distinct from an executed action. The destination is
 * the current deck page, even when its position changes after reordering. */
export type NavigationBinding =
  | { type: 'scene.previous' | 'scene.next' | 'step.previous' | 'step.next'; targetPageId?: string }
  | { type: 'scene.go'; sceneId: string }
  | { type: 'scene.open-picker'; pageIds?: string[] }

/** Facts about the current page's own controls. The action receipt separately
 * records the outcome of trying a control. */
export interface FormalNavigationObservation {
  source: 'live-formal-bindings'
  locationId: string | null
  formalBindings: readonly NavigationBinding[]
  hostFallback: { policy: 'auto' | 'intentionally-hidden'; supplements: Array<'previous' | 'next' | 'directory'> }
  journeyEvidence: 'unverified'
}
