import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, rename, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import type { KokoroInstallation, KokoroInstallationAction } from '../../../shared/workbench/speechSettings'
import { kokoroPackages, type KokoroPackage } from './KokoroManifest'
import { assembleKokoroRuntime } from './KokoroRuntime'
import { KokoroSpeechSynthesizer } from './KokoroSpeechSynthesizer'

type Options = {
  packages?: readonly KokoroPackage[]
  download?: (url: string, signal: AbortSignal) => Promise<Response>
  assemble?: typeof assembleKokoroRuntime
}

/** Settings and full-access jobs share the same atomic installation. */
export class KokoroInstaller {
  private readonly packages: readonly KokoroPackage[]
  private state: KokoroInstallation
  private active?: { controller: AbortController; done: Promise<void>; manual: boolean; waiters: number }

  constructor(private readonly directory: string, private readonly options: Options = {}) {
    this.packages = options.packages ?? kokoroPackages
    this.state = { status: 'available', totalBytes: this.packages.reduce((n, item) => n + item.bytes, 0), receivedBytes: 0 }
  }

  /** One stopped take must not cancel a manual install or another active take. */
  async prepare(signal: AbortSignal): Promise<KokoroInstallation> {
    signal.throwIfAborted()
    const status = await this.control('start', signal)
    const job = this.active
    if (!job) return status.status === 'downloading' || status.status === 'installing' ? { ...this.state } : status
    job.waiters++
    let stop!: () => void
    const interrupted = new Promise<void>(resolve => { stop = resolve })
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      await Promise.race([job.done, interrupted])
      signal.throwIfAborted()
      return { ...this.state }
    } finally {
      signal.removeEventListener('abort', stop)
      if (!--job.waiters && !job.manual && signal.aborted) job.controller.abort()
    }
  }

  async control(action: KokoroInstallationAction, signal?: AbortSignal): Promise<KokoroInstallation> {
    let emptyDestination = false
    if (!this.active) {
      if (await this.installed())
        return { status: 'ready', totalBytes: this.state.totalBytes, receivedBytes: this.state.totalBytes }
      try {
        if ((await readdir(this.directory)).length)
          return { status: 'failed', totalBytes: this.state.totalBytes, receivedBytes: 0, reason:
            `语音包目录「${this.directory}」已有文件，但缺少完整声库。原文件已保留。请先将该目录改名备份，再重试安装。` }
        emptyDestination = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          return { status: 'failed', totalBytes: this.state.totalBytes, receivedBytes: 0,
            reason: `无法读取语音包目录「${this.directory}」。请检查目录权限，或将同名文件改名备份后重试。` }
      }
    }
    signal?.throwIfAborted()
    if (this.active) {
      if (action === 'start' && !signal) this.active.manual = true
      if (action === 'cancel') {
        this.active.controller.abort()
        await this.active.done
      }
    } else if (action === 'start') {
      const controller = new AbortController()
      this.state = { status: 'downloading', receivedBytes: 0, totalBytes: this.state.totalBytes }
      const done = this.install(controller.signal, emptyDestination).then(() => {
        this.state.status = 'ready'
      }, error => {
        this.state.status = controller.signal.aborted ? 'cancelled' : 'failed'
        if (!controller.signal.aborted) this.state.reason = error instanceof Error ? error.message : '安装未完成，请重试。'
      }).finally(() => { this.active = undefined })
      this.active = { controller, done, manual: !signal, waiters: 0 }
    } else if (this.state.status === 'ready') {
      this.state = { status: 'available', receivedBytes: 0, totalBytes: this.state.totalBytes }
    }
    return { ...this.state }
  }

  private async installed() {
    return new KokoroSpeechSynthesizer(this.directory).voices().then(() => true, () => false)
  }

  private async install(signal: AbortSignal, emptyDestination: boolean) {
    const parent = path.dirname(this.directory)
    await mkdir(parent, { recursive: true })
    const staging = await mkdtemp(path.join(parent, '.kokoro-'))
    try {
      for (const item of this.packages) {
        signal.throwIfAborted()
        await this.download(item, path.join(staging, item.name), signal)
      }
      signal.throwIfAborted()
      this.state.status = 'installing'
      const pack = path.join(staging, 'pack')
      await mkdir(pack)
      await (this.options.assemble ?? assembleKokoroRuntime)(staging, pack, signal)
      await new KokoroSpeechSynthesizer(pack).voices()
      signal.throwIfAborted()
      // Windows cannot rename over even an empty directory. Remove only the
      // managed placeholder, and only if it stayed empty during the download.
      try {
        if (emptyDestination) await rmdir(this.directory).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
        await rename(pack, this.directory)
      }
      catch {
        if (!await this.installed()) throw new Error('无法保存语音包，请检查本机声库目录是否可写或已有其他文件。原目录已保留。')
      }
    } finally {
      await rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }

  private async download(item: KokoroPackage, target: string, signal: AbortSignal) {
    const download = this.options.download ?? ((url, signal) => fetch(url, { signal, credentials: 'omit' }))
    const failure = () => new Error(`未能从 ${new URL(item.url).hostname} 下载 ${item.name}，请检查网络后重试。`)
    const response = await download(item.url, signal).catch(() => { throw failure() })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw failure()
    }
    const reader = response.body.getReader()
    const abort = () => { void reader.cancel().catch(() => {}) }
    signal.addEventListener('abort', abort, { once: true })
    const hash = createHash('sha256')
    let bytes = 0
    try {
      const file = await open(target, 'wx')
      try {
        while (bytes <= item.bytes) {
          signal.throwIfAborted()
          const { done, value } = await reader.read().catch(() => { throw failure() })
          if (done) break
          bytes += value.length
          if (bytes > item.bytes) break
          hash.update(value)
          await file.writeFile(value, { signal })
          this.state.receivedBytes += value.length
        }
      } finally { await file.close() }
      signal.throwIfAborted()
      if (bytes !== item.bytes || hash.digest('hex') !== item.sha256)
        throw new Error(`${item.name} 下载不完整或校验失败，未安装，请重试。`)
    } finally {
      signal.removeEventListener('abort', abort)
      await reader.cancel().catch(() => {})
    }
  }
}
