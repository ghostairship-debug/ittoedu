export interface WorkspaceCourseChange {
  object: string
  change: string
  before: string
  after: string
}

/** Counts refer to changes, not to the number of separate objects. */
export interface WorkspaceCourseDiff {
  changes: WorkspaceCourseChange[]
  total: number
}
