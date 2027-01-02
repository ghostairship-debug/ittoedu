/** Only the host binds an adopted source to a frozen input. Never a tool argument. */
export interface ComputeProgramMember { projectId: string; instanceId: string; name: string }

/** Frozen bytes are supplied by the authorized file/document owner before start. */
export interface ComputeJobInput {
  runId: string
  jobId: string
  language: 'python' | 'javascript'
  timeoutMs?: number
  code?: string
  /** Chosen by the host from the frozen workspace or task, never supplied by the model. */
  scope?: string
  dependencies?: string[]
  program?: string
  argv?: readonly string[]
  /** Pass the frozen input paths to an ordinary command-line script. */
  inputArgs?: boolean
  /** resourceOf is the frozen source's file name. Its relative dependencies are files, not additional CLI arguments. */
  inputs?: readonly { name: string; bytes: Uint8Array; resourceOf?: string }[]
  outputNames?: readonly string[]
}
export interface ComputeArtifact {
  name: string
  digest: string
  byteLength: number
  mimeType: string
  width?: number
  height?: number
  durationSeconds?: number
}
export interface ComputeJobSnapshot {
  jobId: string
  runId: string
  requestDigest: string
  status: 'preparing' | 'running' | 'ready' | 'failed' | 'cancelled' | 'unknown' | 'unapplied'
  createdAt: string
  updatedAt: string
  stopped: boolean
  outputNames: readonly string[]
  artifacts: readonly ComputeArtifact[]
  outputDiagnostics?: readonly { name: string; code: string; message: string }[]
  locations?: { input: string; work: string; output: string }
  inputs?: readonly { name: string; version: string; byteLength: number }[]
  /** Cursor immediately before program output, if a successful run logged setup. */
  programOutputAfter?: number
  exitCode?: number | null
  reason?: string
}
export interface ComputeJobLogs {
  entries: readonly { cursor: number; time: number; stream: 'stdout' | 'stderr' | 'system'; message: string }[]
  nextCursor: number
}
