import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { HtmlDevelopmentStatus } from '../../../shared/workbench/htmlPreview'
import { isViteDevScript, prepareLocalDevCommand, startLocalDevProcess } from './localDevProcess'
import { viteProjectCopy, type ProjectSource } from '../viteProjectCopy'

export type ConfirmDevelopment = (details: { root: string; script: string; command: string; drafts?: string[] }) => Promise<boolean>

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
  private launching?: AbortController
  private process?: Awaited<ReturnType<typeof startLocalDevProcess>> & {
    controller: AbortController; copy?: Awaited<ReturnType<typeof viteProjectCopy>>; draftEntry?: string
  }
  private issue?: string

  constructor(readonly root: string, private readonly confirm: ConfirmDevelopment) {}

  get status(): HtmlDevelopmentStatus {
    return { running: !!this.process, ...(this.process && { origin: this.process.origin }),
      ...(this.process?.copy && { currentDraft: true }), ...(this.issue && { issue: this.issue }) }
  }

  get signal() { return this.process?.controller.signal }
  get previewRoot() { return this.process?.copy?.directory ?? this.root }
  get draftEntry() { return this.process?.draftEntry }
  get basePath() { return this.process?.basePath ?? '/' }

  /** If a reload races startup, the replacement lease needs the final state. */
  get starting() { return this.pending }

  start(current: () => Promise<boolean>, sources?: ProjectSource[]): Promise<HtmlDevelopmentStatus> {
    if (this.process && !sources) return Promise.resolve(this.status)
    if (this.pending) return this.pending
    this.issue = undefined
    const controller = this.launching = new AbortController()
    this.pending = this.launch(controller, current, sources).catch(error => {
      if (!controller.signal.aborted) this.issue = (error instanceof Error ? error.message : '项目启动失败，请检查本机环境。')
        + (this.process ? ' 仍显示上次运行的版本。' : '')
      return this.status
    }).finally(() => { this.pending = undefined; this.launching = undefined })
    return this.pending
  }

  private async launch(controller: AbortController, current: () => Promise<boolean>, sources?: ProjectSource[]) {
    const { signal } = controller
    const script = await readViteDevScript(this.root)
    if (!script) throw new Error('项目没有可用的 Vite 开发脚本，请检查 package.json。')
    const { command, port } = await prepareLocalDevCommand()
    const drafts = sources?.filter(s => s.dirty).map(s => s.name)
    if (signal.aborted || !await current() || !await this.confirm({ root: this.root, script, command, drafts })) return this.status
    if (signal.aborted || !await current()) return this.status
    if (await readViteDevScript(this.root) !== script) throw new Error('确认期间项目脚本已改变，请重新确认后启动。')
    if (signal.aborted) return this.status
    const copy = sources && await viteProjectCopy(this.root, sources, signal)
    try {
      if (copy && await readViteDevScript(copy.directory) !== script)
        throw new Error('当前稿开发命令与已确认的命令不同，请检查 package.json。')
      const draftEntry = copy && await fs.readFile(path.join(copy.directory, 'index.html'), 'utf8')
      const child = await startLocalDevProcess(copy?.directory ?? this.root, signal, port)
      if (signal.aborted) { await child.stop(); await copy?.dispose(); return this.status }
      const previous = this.process
      const now = this.process = { ...child, controller, copy, draftEntry }
      void child.closed.then(async () => {
        if (this.process !== now) return
        this.process = undefined
        this.issue = '开发服务已退出，请检查项目后重新启动。'
        controller.abort()
        await copy?.dispose()
      })
      if (previous) await this.retire(previous)
    } catch (error) {
      if (this.process?.copy !== copy) await copy?.dispose()
      throw error
    }
    return this.status
  }

  private async retire(child: NonNullable<LocalDevelopment['process']>) {
    child.controller.abort()
    await child.stop()
    await child.copy?.dispose()
  }

  async stop(): Promise<HtmlDevelopmentStatus> {
    const child = this.process
    this.process = undefined
    this.issue = undefined
    this.launching?.abort()
    if (child) await this.retire(child)
    await this.pending
    return this.status
  }
}
