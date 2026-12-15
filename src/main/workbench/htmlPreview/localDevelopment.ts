import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { HtmlDevelopmentStatus } from '../../../shared/workbench/htmlPreview'
import { isViteDevScript, prepareLocalDevCommand, startLocalDevProcess } from './localDevProcess'

export type ConfirmDevelopment = (details: { root: string; script: string; command: string }) => Promise<boolean>

export async function readViteDevScript(root: string): Promise<string | undefined> {
  try {
    const manifest = await fs.readFile(path.join(root, 'package.json'), 'utf8')
    const script = JSON.parse(manifest.replace(/^\uFEFF/, '')).scripts?.dev
    return isViteDevScript(script) ? script : undefined
  } catch { return undefined }
}

/** A tab can replace its preview frame without losing the process it started. */
export class LocalDevelopment {
  private pending?: Promise<HtmlDevelopmentStatus>
  private controller?: AbortController
  private process?: Awaited<ReturnType<typeof startLocalDevProcess>>
  private issue?: string

  constructor(readonly root: string, private readonly confirm: ConfirmDevelopment) {}

  get status(): HtmlDevelopmentStatus {
    return this.process ? { running: true, origin: this.process.origin }
      : { running: false, ...(this.issue ? { issue: this.issue } : {}) }
  }

  get signal() { return this.controller?.signal }
  get basePath() { return this.process?.basePath ?? '/' }

  /** If a reload races startup, the replacement lease needs the final state. */
  get starting() { return this.pending }

  start(current: () => Promise<boolean>): Promise<HtmlDevelopmentStatus> {
    if (this.process) return Promise.resolve(this.status)
    if (this.pending) return this.pending
    this.issue = undefined
    const controller = this.controller = new AbortController()
    this.pending = this.launch(controller.signal, current).catch(error => {
      if (!controller.signal.aborted) this.issue = error instanceof Error ? error.message : '项目启动失败，请检查本机环境。'
      return this.status
    }).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async launch(signal: AbortSignal, current: () => Promise<boolean>) {
    const script = await readViteDevScript(this.root)
    if (!script) throw new Error('项目没有可用的 Vite 开发脚本，请检查 package.json。')
    const { command, port } = await prepareLocalDevCommand()
    if (signal.aborted || !await current() || !await this.confirm({ root: this.root, script, command })) return this.status
    if (signal.aborted || !await current()) return this.status
    if (await readViteDevScript(this.root) !== script) throw new Error('确认期间项目脚本已改变，请重新确认后启动。')
    if (signal.aborted) return this.status
    const child = await startLocalDevProcess(this.root, signal, port)
    if (signal.aborted) { await child.stop(); return this.status }
    this.process = child
    void child.closed.then(() => {
      if (this.process !== child) return
      this.process = undefined
      this.issue = '开发服务已退出，请检查项目后重新启动。'
      this.controller?.abort()
    })
    return this.status
  }

  async stop(): Promise<HtmlDevelopmentStatus> {
    const child = this.process
    this.process = undefined
    this.issue = undefined
    this.controller?.abort()
    if (child) await child.stop()
    else await this.pending
    return this.status
  }
}
