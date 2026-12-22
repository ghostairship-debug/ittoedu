// @vitest-environment node
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readViteBuild, runViteBuild, viteBuildCommand } from '../../src/main/workbench/htmlImport/localViteBuild'

let scratch: string, root: string, out: string, lifetime: AbortController
const manifest = (build?: string, dev = 'vite') => fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
  private: true, scripts: { dev, build, prebuild: 'unexpected-prebuild', postbuild: 'unexpected-postbuild' },
}))
const provideVite = () => fs.symlink(path.resolve('node_modules/vite'), path.join(root, 'node_modules/vite'), 'junction')
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'Vite 构建-'))
  root = path.join(scratch, '工程')
  out = path.join(scratch, '独立输出 & 预览')
  lifetime = new AbortController()
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  vi.stubEnv('npm_config_cache', path.join(scratch, 'npm-cache'))
  await Promise.all(['node_modules', 'dist'].map(dir => fs.mkdir(path.join(root, dir), { recursive: true })))
  await Promise.all([
    fs.writeFile(path.join(root, 'index.html'), '<h1>本次构建</h1><script type="module" src="./main.ts"></script>'),
    fs.writeFile(path.join(root, 'main.ts'), 'const place: string = "阅览室"; document.title = place'),
    fs.writeFile(path.join(root, 'dist/index.html'), '已有构建'),
  ])
})
afterEach(async () => {
  lifetime.abort()
  vi.unstubAllEnvs()
  await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 })
})

it('offers only recognized scripts and uses an installed Vite CLI for a missing build or emitting tsc', async () => {
  for (const script of ['vite build', 'vite build --mode=production -c config/main.ts', 'tsc --noEmit && vite build']) {
    await manifest(script)
    expect(await readViteBuild(root)).toEqual({ script, direct: false })
  }
  await manifest()
  expect(await readViteBuild(root)).toBeUndefined()
  await provideVite()
  expect(await readViteBuild(root)).toEqual({ script: '', direct: true })
  for (const script of ['custom && vite build', 'vite build --outDir dist', 'vite build --mode --config', 'vite build && deploy']) {
    await manifest(script)
    expect(await readViteBuild(root)).toBeUndefined()
  }
  await manifest(undefined, 'custom')
  expect(await readViteBuild(root)).toBeUndefined()
  await manifest('tsc -b && vite build')
  expect(await readViteBuild(root)).toEqual({ script: 'tsc -b && vite build', direct: true })
  expect(viteBuildCommand(out, true)).toBe('node ./node_modules/vite/bin/vite.js build --outDir "' + out + '" --base ./')
  await runViteBuild(root, out, lifetime.signal, true)
  expect(await fs.readFile(path.join(out, 'index.html'), 'utf8')).toContain('本次构建')
  expect(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8')).toBe('已有构建')
}, 20_000)

it('runs only the confirmed npm script with relative URLs, preserving dist on success and failure', async () => {
  await manifest('vite build --mode delivery')
  await fs.writeFile(path.join(root, 'vite.config.mjs'), `
    export default ({ mode }) => {
      if (process.env.npm_lifecycle_event !== 'build' || mode !== 'delivery') throw new Error('wrong command')
      return { base: '/lesson/', build: { outDir: 'dist' } }
    }
  `)
  expect(viteBuildCommand(out)).toBe('npm run build -- --outDir "' + out + '" --base ./')
  await runViteBuild(root, out, lifetime.signal)
  const html = await fs.readFile(path.join(out, 'index.html'), 'utf8')
  const js = /src="(\.\/assets\/[^"]+\.js)"/.exec(html)?.[1]
  expect(js).toBeTruthy()
  expect(await fs.readFile(path.join(out, js!), 'utf8')).toContain('阅览室')
  await fs.writeFile(path.join(root, 'vite.config.mjs'), 'throw new Error("项目配置无法读取")')
  await expect(runViteBuild(root, path.join(scratch, '另一次输出'), lifetime.signal)).rejects.toThrow('项目配置无法读取')
  expect(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8')).toBe('已有构建')
  expect(await fs.readdir(path.join(root, 'dist'))).toEqual(['index.html'])
}, 20_000)

function linuxProcessState(pid: number) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    return /^State:\s+(\S)/m.exec(status)?.[1]
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ESRCH') return 'gone'
    throw error
  }
}

it('stops the running Vite child before cancellation returns', async () => {
  await manifest('vite build')
  await fs.writeFile(path.join(root, 'vite.config.mjs'), `
    import { writeFileSync } from 'node:fs'
    writeFileSync('running.pid', String(process.pid))
    await new Promise(resolve => setTimeout(resolve, 30_000))
    export default {}
  `)
  const readPid = async () => Number(await fs.readFile(path.join(root, 'running.pid'), 'utf8'))
  const cancelled = expect(runViteBuild(root, out, lifetime.signal)).rejects.toThrow('停止构建')
  await expect.poll(() => readPid().catch(() => 0), { timeout: 10_000 }).toBeGreaterThan(0)
  const pid = await readPid()
  expect(process.kill(pid, 0)).toBe(true)
  if (process.platform === 'linux') expect(linuxProcessState(pid)).toMatch(/^[RSD]$/)
  lifetime.abort(new Error('停止构建'))
  await cancelled
  if (process.platform === 'linux') {
    // kill(pid, 0) also succeeds for a dead grandchild awaiting reaping. Check immediately, without a grace period.
    expect(['gone', 'Z', 'X']).toContain(linuxProcessState(pid))
  } else {
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
  }
  expect(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8')).toBe('已有构建')
}, 20_000)
