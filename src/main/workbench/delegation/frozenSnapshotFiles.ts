import { promises as fs } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { SnapshotCaptureMetrics } from './snapshotCaptureMetrics'

const linkUnavailable = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'])

/** An optional physical optimization. Exclusive writes and all logical paths remain unchanged. */
export async function linkFrozenFile(source: string, destination: string): Promise<boolean> {
  try { await fs.link(source, destination); return true }
  catch (error) { if (!linkUnavailable.has((error as NodeJS.ErrnoException).code ?? '')) throw error; return false }
}

/** One immutable snapshot only. No shared index, live source link, or cross-Job access. */
export class FrozenSnapshotFiles {
  private readonly contents = new Map<string, { filename: string; bytes: Uint8Array }>()
  private readonly reads = new Map<string, { version: string; bytes: Uint8Array }>()
  constructor(private readonly metrics: SnapshotCaptureMetrics) {}
  /** Reuse bytes only for the same unchanged physical file in this snapshot.
   * Callers still resolve each logical path and enforce their original boundary. */
  async read(filename: string, signal?: AbortSignal): Promise<Uint8Array> {
    signal?.throwIfAborted()
    const before = await fs.stat(filename, { bigint: true })
    if (!before.isFile()) throw Object.assign(new Error('冻结来源不是普通文件'), { code: 'artifact-invalid' })
    const identity = (stat: typeof before) => `${stat.dev}:${stat.ino || filename}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
    const key = `${before.dev}:${before.ino || filename}`, version = identity(before), retained = this.reads.get(key)
    signal?.throwIfAborted()
    if (retained?.version === version) return retained.bytes
    const started = performance.now(), bytes = await fs.readFile(filename, { signal })
    this.metrics.read(bytes, performance.now() - started)
    const after = await fs.stat(filename, { bigint: true })
    signal?.throwIfAborted()
    if (bytes.byteLength !== Number(before.size) || identity(after) !== version)
      throw Object.assign(new Error('冻结来源读取期间发生变化'), { code: 'artifact-changed' })
    this.reads.set(key, { version, bytes })
    return bytes
  }
  async write(source: PreparedTaskSource, destination: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const extension = path.posix.extname(source.name).toLowerCase()
    // The Coordinator derives standard-runtime from its actual builtinSource,
    // never a model filename. Its aliases retain distinct source/relative paths.
    // A hard link shares bytes only: it does not canonicalize a module's URL or bindings.
    const runtime = source.modelRole === 'standard-runtime' && ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'].includes(extension)
    const interpretation = Object.entries(source.moduleBindings ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    const hash = this.metrics.hash(source.bytes)
    const key = source.version ? JSON.stringify([runtime ? 'host-builtin-runtime' : source.source,
      source.version, source.mimeType, extension, interpretation, hash]) : undefined
    const prior = key ? this.contents.get(key) : undefined
    if (prior && Buffer.from(prior.bytes.buffer, prior.bytes.byteOffset, prior.bytes.byteLength).equals(
      Buffer.from(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength))
      && await linkFrozenFile(prior.filename, destination)) {
      this.metrics.value.io.linkedCopies++
    } else {
      await fs.writeFile(destination, source.bytes, { flag: 'wx', mode: 0o600, signal })
      // Snapshot copies are never executor working copies. Protect every shared
      // physical entity before publishing another path to those frozen bytes.
      await fs.chmod(destination, 0o400)
      this.metrics.value.io.copiedFiles++; this.metrics.value.io.copiedBytes += source.bytes.byteLength
      if (key && !prior) this.contents.set(key, { filename: destination, bytes: source.bytes })
    }
    signal.throwIfAborted()
  }
}
