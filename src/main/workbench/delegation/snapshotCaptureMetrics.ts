import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'

/** Measurements belong to the existing snapshot Job receipt; they grant no access. */
export interface SnapshotCapturePerformance {
  version: 1
  startedAt: number
  finishedAt?: number
  elapsedMs?: number
  phases: Array<{ name: string; startedAt: number; finishedAt: number; milliseconds: number; complete: boolean }>
  io: { sourceFiles: number; sourceBytes: number; copiedFiles: number; copiedBytes: number; linkedCopies: number;
    sealedFiles: number; sealedBytes: number; linkedArtifacts: number; readFiles: number; readBytes: number; readMs: number;
    hashCalls: number; hashBytes: number; hashMs: number; parseCalls: number; parseCacheHits: number;
    mediaParseCalls: number; mediaParseCacheHits: number }
}

export class SnapshotCaptureMetrics {
  readonly value: SnapshotCapturePerformance = { version: 1, startedAt: Date.now(), phases: [], io: {
    sourceFiles: 0, sourceBytes: 0, copiedFiles: 0, copiedBytes: 0, linkedCopies: 0,
    sealedFiles: 0, sealedBytes: 0, linkedArtifacts: 0, readFiles: 0, readBytes: 0, readMs: 0,
    hashCalls: 0, hashBytes: 0, hashMs: 0, parseCalls: 0, parseCacheHits: 0, mediaParseCalls: 0, mediaParseCacheHits: 0 } }
  private readonly start = performance.now()
  async measure<T>(name: string, action: () => Promise<T>): Promise<T> {
    const startedAt = Date.now(), start = performance.now()
    let complete = false
    try { const result = await action(); complete = true; return result }
    finally { this.value.phases.push({ name, startedAt, finishedAt: Date.now(), milliseconds: performance.now() - start, complete }) }
  }
  hash = (bytes: Uint8Array): string => {
    const start = performance.now(), result = createHash('sha256').update(bytes).digest('hex')
    this.value.io.hashCalls++; this.value.io.hashBytes += bytes.byteLength; this.value.io.hashMs += performance.now() - start
    return result
  }
  read(bytes: Uint8Array, milliseconds = 0): void {
    this.value.io.readFiles++; this.value.io.readBytes += bytes.byteLength; this.value.io.readMs += milliseconds
  }
  analysis = (hit: boolean): void => { if (hit) this.value.io.parseCacheHits++; else this.value.io.parseCalls++ }
  mediaAnalysis = (hit: boolean): void => { if (hit) this.value.io.mediaParseCacheHits++; else this.value.io.mediaParseCalls++ }
  finish(): void { this.value.finishedAt = Date.now(); this.value.elapsedMs = performance.now() - this.start }
}
