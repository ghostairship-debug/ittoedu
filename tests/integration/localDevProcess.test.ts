// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { isViteDevScript, prepareLocalDevCommand, startLocalDevProcess } from '../../src/main/workbench/htmlPreview/localDevProcess'

it('recognizes a single Vite dev invocation without another command or a competing bind address', () => {
  for (const script of ['vite', 'vite dev', 'vite serve --config vite.config.ts', 'vite --mode=development'])
    expect(isViteDevScript(script)).toBe(true)
  for (const script of [undefined, 'vite preview', 'vite build', 'vite --host', 'vite --mode --host', 'vite --port 1234', 'vite && npm run other', 'vite\nother'])
    expect(isViteDevScript(script)).toBe(false)
})

it('starts real npm on its confirmed loopback port, refuses reuse, and stops Vite during and after startup', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite 本机预览-'))
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  vi.stubEnv('npm_config_cache', path.join(root, '.npm-cache'))
  const manifest = (dev: string) => fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    private: true, scripts: { dev, predev: 'unexpected-predev', postdev: 'unexpected-postdev' },
  }))
  const readPid = async (mode: string) => Number(await fs.readFile(path.join(root, mode + '.pid'), 'utf8'))
  const exited = (pid: number) => {
    try { process.kill(pid, 0); return false }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
  }
  const lifetime = new AbortController()
  try {
    await Promise.all([
      manifest('vite'),
      fs.writeFile(path.join(root, 'index.html'), '<p>本机预览</p>'),
      fs.writeFile(path.join(root, 'vite.config.mjs'), `
        import { writeFileSync } from 'node:fs'
        export default { plugins: [{ name: 'observe-dev-process', configureServer(server) {
          if (process.env.npm_lifecycle_event !== 'dev') throw new Error('Expected npm run dev')
          const mode = server.config.mode
          writeFileSync(mode + '.pid', String(process.pid))
          if (mode === 'waiting') return new Promise(resolve => setTimeout(resolve, 30000))
        } }] }
      `),
    ])
    const { command, port } = await prepareLocalDevCommand()
    expect(command).toBe(`npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`)
    const dev = await startLocalDevProcess(root, lifetime.signal, port)
    const pid = await readPid('development')
    try {
      expect(dev.origin).toBe(`http://127.0.0.1:${port}`)
      await expect(startLocalDevProcess(root, lifetime.signal, port)).rejects.toThrow('占用')
      expect(await (await fetch(dev.origin)).text()).toContain('本机预览')
    } finally { await dev.stop() }
    await dev.closed
    await expect.poll(() => exited(pid)).toBe(true)

    await manifest('vite --mode waiting')
    const startup = startLocalDevProcess(root, lifetime.signal, (await prepareLocalDevCommand()).port)
    const cancelled = expect(startup).rejects.toThrow('取消启动')
    await expect.poll(() => readPid('waiting').catch(() => 0), { timeout: 10_000 }).toBeGreaterThan(0)
    lifetime.abort(new Error('取消启动'))
    await cancelled
    const waiting = await readPid('waiting')
    await expect.poll(() => exited(waiting)).toBe(true)
  } finally {
    lifetime.abort()
    vi.unstubAllEnvs()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30_000)
