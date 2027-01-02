import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ComputeBackend, ComputeBackendRequest, ComputeProcess, ComputeProcessResult } from './ComputeBackend'
import { NativePythonRuntime, type NativePythonRuntimeOptions } from './NativePythonRuntime'
import { pythonEnvironment, runPythonProcess } from './nativePythonProcess'

/** Native execution has current-user OS access; this is not the former browser sandbox. */
export class NativePythonComputeBackend implements ComputeBackend {
  readonly kind = 'native-python' as const
  private readonly runtime: NativePythonRuntime
  private readonly active = new Map<string, ComputeProcess>()
  private disposed = false
  constructor(private readonly options: NativePythonRuntimeOptions & { fontFile?: string; timeoutMs?: number }) { this.runtime = new NativePythonRuntime(options) }
  locations(directory: string) { return { input: path.join(directory, 'input'), work: path.join(directory, 'output'), output: path.join(directory, 'output') } }
  async availability() { return this.disposed ? { available: false, reason: 'Python 计算服务已关闭' } : { available: true } }
  async start(request: ComputeBackendRequest): Promise<ComputeProcess> {
    if (this.disposed) throw new Error('Python 计算服务已关闭')
    if (request.code === undefined || !['python', 'python3'].includes(request.program)) throw new Error('计算入口需要 Python 源码')
    if (this.active.has(request.executionId)) throw new Error('计算作业已在运行')
    const controller = new AbortController(), preparation: string[] = []
    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs ?? 120_000
    let timedOut = false
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) { timedOut = true; controller.abort() }
    }, timeoutMs)
    let stopConfirmed = true
    const onStop = (confirmed: boolean) => { stopConfirmed &&= confirmed }
    const done = (async (): Promise<ComputeProcessResult> => {
      try {
        const executable = await this.runtime.ensure(controller.signal, line => request.onLog ? request.onLog(line) : preparation.push(line),
          request.dependencies ? { scope: request.scope || request.executionId, dependencies: request.dependencies } : undefined, onStop)
        controller.signal.throwIfAborted()
        const input = path.join(request.directory, 'input'), output = path.join(request.directory, 'output')
        const script = path.join(input, '__main__.py')
        const driver = path.join(request.directory, 'native-runner.py')
        // The compute owner uses portable paths for the job identity. Resolve
        // them against this job's frozen copy, never the original workspace.
        const args = request.argv.slice(1).map(arg => arg.startsWith('/job/input/') ? path.join(input, arg.slice('/job/input/'.length)) : arg)
        const setup = `import os,sys,asyncio,ast\nsys.argv=${JSON.stringify([script, ...args])}\nsys.path.insert(0,${JSON.stringify(input)})\n`
        const font = this.options.fontFile && await fs.stat(this.options.fontFile).then(s => s.isFile(), () => false)
          ? `from matplotlib import font_manager\nfont_manager.fontManager.addfont(${JSON.stringify(this.options.fontFile)})\nmatplotlib.rcParams['font.family']=['Noto Sans SC']\n` : ''
        const usesChart = !request.dependencies || request.dependencies.some(name => /^matplotlib\b/i.test(name))
        const chart = usesChart ? `import matplotlib\nmatplotlib.use('Agg')\nfrom matplotlib import font_manager\navailable={f.name for f in font_manager.fontManager.ttflist}\nchinese=[n for n in ['Microsoft YaHei','SimHei','Noto Sans CJK SC','Noto Sans SC','PingFang SC'] if n in available]\nif chinese:\n    matplotlib.rcParams['font.family']=chinese+['DejaVu Sans']\n${font}matplotlib.rcParams['axes.unicode_minus']=False\n` : ''
        await fs.writeFile(driver, `${setup}${chart}with open(${JSON.stringify(script)},encoding='utf-8') as f:\n    source=f.read()\ncode=compile(source,${JSON.stringify(script)},'exec',flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)\nresult=eval(code,{'__name__':'__main__','__file__':${JSON.stringify(script)}})\nif asyncio.iscoroutine(result):\n    asyncio.run(result)\n`)
        const env = pythonEnvironment({ GUOLING_INPUT_DIR: input, GUOLING_OUTPUT_DIR: output,
          MPLBACKEND: 'Agg', MPLCONFIGDIR: path.join(request.directory, 'matplotlib') })
        if (request.dependencies?.length) {
          // Resolve console scripts and subprocesses against this job's venv.
          const bin = path.dirname(executable)
          env.VIRTUAL_ENV = path.dirname(bin)
          env.PATH = [bin, env.PATH ?? env.Path].filter(Boolean).join(path.delimiter)
          if (process.platform === 'win32') delete env.Path
        }
        controller.signal.throwIfAborted()
        const result = await runPythonProcess(executable, ['-E', '-X', 'utf8', '-u', driver], {
          cwd: output, signal: controller.signal, env, onStop,
        })
        return { exitCode: result.code, stdout: result.stdout, stderr: [...preparation, result.stderr].filter(Boolean).join('\n'),
          truncated: !!result.truncated, cancelled: false }
      } catch (error) {
        if (timedOut) return { exitCode: stopConfirmed ? 124 : null, stdout: '', timedOut, cancelled: false,
          truncated: false, stderr: 'Python 执行超时（' + timeoutMs + 'ms）' + (stopConfirmed ? '' : '，终止进程未获确认') }
        return { exitCode: controller.signal.aborted ? null : 1, stdout: '',
          stderr: [...preparation, error instanceof Error ? error.message : String(error)].join('\n'), truncated: false, cancelled: controller.signal.aborted && stopConfirmed }
      } finally { clearTimeout(timer); this.active.delete(request.executionId) }
    })()
    const job: ComputeProcess = { done, cancel: async () => { controller.abort(); await done; return stopConfirmed } }
    this.active.set(request.executionId, job)
    return job
  }
  async inspectExecution(id: string): Promise<'running' | 'unknown'> { return this.active.has(id) ? 'running' : 'unknown' }
  async stopExecution(id: string): Promise<boolean> { return await this.active.get(id)?.cancel() ?? false }
  dispose(): void { this.disposed = true; for (const process of this.active.values()) void process.cancel() }
}
