/** Explicit HTML button actions, also serialized into the isolated Web runtime. */
export function isAuthorNavigationAction(value: unknown): value is 'step.next' | 'step.previous' | 'course.restart' {
  return value === 'step.next' || value === 'step.previous' || value === 'course.restart'
}
