import type { WorkflowJsonValue } from './workflow'

/** The model chooses useful work boundaries; the existing Job owner supplies actual capacity. */
export interface CreationWorkUnit {
  name: string
  paths: string[]
  task: string
  after?: string[]
  materials?: string[]
  review?: CreationReviewIntent
}
export type CreationCheckKind = 'content' | 'visual' | 'interaction'
export interface CreationReviewIntent {
  criteria: string
  checks?: CreationCheckKind[]
  /** A finite allowance for this declared check, not a total run duration/call quota. */
  maxRepairs?: number
}
/** Host-assembled production context is separate from the checks explicitly requested. */
export interface CreationReviewContext {
  task: string
  design: { mode: 'designed' | 'existing' | 'open'; summary: string; shared?: string }
}

/** Backwards compatible pages remain one possible grouping, never a worker-count policy. */
export interface CreationWorkflowIntent {
  project: string
  design: { mode: 'designed' | 'existing' | 'open'; summary: string; shared?: string }
  pages?: Array<{ name: string; path: string; task: string; materials?: string[]; review?: CreationReviewIntent }>
  units?: CreationWorkUnit[]
  depth?: 'draft' | 'final'
  destination?: string
}

/** Immutable source facts belong in the original Engine tool receipt, never graph checkpoint bodies. */
export interface CreationCandidateScope {
  path: string
  documentId: string
  epoch: string
  revision: number
  target: WorkflowJsonValue
  version: string
  files: string[]
  /** Optional for historical manifests which did not capture module interpretation. */
  moduleBindingsVersion?: 1
}
export interface CreationCandidateFile {
  name: string
  source: string
  digest: string
  byteLength: number
  /** Exact same-Job interpretation, covered by the original candidate manifest. */
  moduleBindings?: import('./taskSourceBindings').SealedTaskModuleBindings
  mimeType: string
  /** Captured host classification; only standard builtin implementation may be omitted from a checker. */
  modelRole?: 'standard-runtime' | 'author-content' | 'asset'
}
export interface CreationCandidateEvidence {
  kind: 'visual' | 'interaction'
  scope: string
  scopeVersion: string
  file: string
}
/** Host-only executable bytes from this scope's original capture. They are not
 * model evidence, and never authorize an edit to the live document. */
export interface CreationCandidateRuntime {
  scope: string
  scopeVersion: string
  file: string
  documentId: string
  epoch: string
  revision: number
  locationId: string
  stateId?: string
}
export interface CreationCandidate {
  schemaVersion: 1
  id: string
  producer: string
  project: string
  scopes: CreationCandidateScope[]
  files: CreationCandidateFile[]
  evidence: CreationCandidateEvidence[]
  /** Absent on historical candidates; recovery never fabricates a runtime. */
  runtimes?: CreationCandidateRuntime[]
  mechanical: { status: 'passed'; checks: string[] }
  reviewContext?: CreationReviewContext
}
export interface CreationReviewIssue {
  severity: 'blocking' | 'advisory'
  scope: string
  description: string
}
export interface CreationReviewVerdict {
  candidateId: string
  verdict: 'pass' | 'blocking' | 'unverified'
  checked: CreationCheckKind[]
  issues: CreationReviewIssue[]
  /** New checks report each required dimension; the host derives the aggregate verdict. */
  assessments?: CreationReviewAssessment[]
  uncovered?: CreationCheckKind[]
}
export interface CreationReviewAssessment {
  check: CreationCheckKind
  verdict: 'pass' | 'blocking' | 'unverified'
  issues: CreationReviewIssue[]
}
export interface CreationReviewGate extends CreationReviewVerdict {
  next: 'accept' | 'repair' | 'stop'
  reason?: string
  scopeVersions: Array<{ path: string; version: string }>
  repairTarget?: { project: string; path: string; paths: string[] }
  repair?: { candidateId: string; criteria: string; issues: CreationReviewIssue[] }
  /** Reference to a native checker consumed through its original host journal. */
  hostReview?: { jobId: string; childRunId: string; candidateId: string }
}
export interface CreationDeliveryUnit {
  name: string
  attempts: Array<{ candidate: string; check?: string }>
  /** Exact upstream candidates admitted as inputs, not merely ordering hints. */
  dependencies?: Array<{ unit: string; candidate: string }>
}
