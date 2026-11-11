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
  /** Original root goal, supplied by the host rather than a producer's capability declaration. */
  request?: string
  design: { mode: 'designed' | 'existing' | 'open'; summary: string; shared?: string }
}

export type CreationNecessaryCondition = {
  id: string
  description: string
  /** Omission applies to every work scope; explicit paths are checked by the original intent compiler. */
  paths?: string[]
} & (
  | { kind: 'native-text'; text: string }
  | { kind: 'visible-text'; text: string }
  | { kind: 'author-navigation'; actions: Array<'previous' | 'next' | 'directory'> }
)
export interface CreationRequirements {
  criteria: string
  conditions?: CreationNecessaryCondition[]
  /** Explicit independent judgment only. Omission/[] keeps the goal and mechanical conditions without adding model review. */
  checks?: CreationCheckKind[]
  maxRepairs?: number
}
export interface CreationNecessaryEvidence {
  requirements: CreationRequirements
  assessments: Array<{ conditionId: string; scope: string; scopeVersion: string;
    verdict: 'pass' | 'blocking' | 'unverified'; evidence: string }>
  verdict: 'pass' | 'blocking' | 'unverified'
  issues: CreationReviewIssue[]
}

/** Backwards compatible pages remain one possible grouping, never a worker-count policy. */
export interface CreationWorkflowIntent {
  project: string
  requirements?: CreationRequirements
  design: { mode: 'designed' | 'existing' | 'open'; summary: string; shared?: string }
  pages?: Array<{ name: string; path: string; task: string; materials?: string[]; review?: CreationReviewIntent }>
  units?: CreationWorkUnit[]
  depth?: 'draft' | 'final'
  destination?: string
}

/** Immutable source facts belong in the original Engine tool receipt, never graph checkpoint bodies. */
export interface CreationCandidateScope {
  /** Formal Session content; absent on historical sealed file candidates. */
  storage?: 'document'
  path: string
  documentId: string
  epoch: string
  revision: number
  target: WorkflowJsonValue
  editingContext?: { surfaceId: string; stateId: string | null }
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
  storage?: 'document'
  /** Original producer Job; normal checks do not create a snapshot Job. */
  sourceJob?: string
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
  /** Additive, immutable host checks; older candidates remain readable and are never retroactively qualified. */
  necessary?: CreationNecessaryEvidence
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
/** A host gate may resolve an originally unknown navigation condition using
 * its original frozen checker's observations. The candidate remains immutable. */
export interface CreationNecessaryReviewResolution {
  assessments: CreationNecessaryEvidence['assessments']
  observations: Array<{ conditionId: string; scope: string; scopeVersion: string; callId: string }>
}
export interface CreationReviewGate extends CreationReviewVerdict {
  next: 'accept' | 'repair' | 'stop'
  reason?: string
  scopeVersions: Array<{ path: string; version: string }>
  repairTarget?: { project: string; path: string; paths: string[] }
  repair?: { candidateId: string; criteria: string; issues: CreationReviewIssue[] }
  /** Reference to a native checker consumed through its original host journal. */
  hostReview?: { jobId: string; childRunId: string; candidateId: string }
  necessary?: CreationNecessaryReviewResolution
}
export interface CreationDeliveryUnit {
  name: string
  attempts: Array<{ candidate: string; check?: string }>
  /** Exact upstream candidates admitted as inputs, not merely ordering hints. */
  dependencies?: Array<{ unit: string; candidate: string }>
}
