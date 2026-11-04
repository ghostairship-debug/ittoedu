/** Transient facts about real execution. These never enter author data or History. */
export interface ComponentRuntimeIssue {
  phase: 'prepare' | 'update' | 'dispose' | 'event'
  impact: 'instance' | 'local'
  message: string
  /** Captured before the failing operation; omitted when an event's input is unknown. */
  inputId?: number
  generation?: number
}
export interface ComponentRuntimeObservation {
  runScopeId: string
  instanceId: string
  inputId: number
  appliedInputId?: number
  generation?: number
  status: 'pending' | 'applied' | 'failed' | 'partial'
  issues: ComponentRuntimeIssue[]
}
