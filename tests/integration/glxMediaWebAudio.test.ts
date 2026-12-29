// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { electronExecutable } from '../helpers/observationElectronBuild'

it('授权 GLX 视频在编辑器和沙箱预览中可以处理原声，外部页面和已撤销地址不可读取', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'glx-web-audio-'))
  try {
    const entry = join(dir, 'main.cjs')
    await build({ entryPoints: ['tests/helpers/glxMediaWebAudioElectron.ts'], outfile: entry,
      bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
    await mkdir(join(dir, 'dist-renderer'))
    await writeFile(join(dir, 'dist-renderer', 'index.html'), '<html></html>')
    execFileSync(ffmpeg!, ['-loglevel', 'error', '-i', 'tests/fixtures/r18CommonTasks/materials/motion.webm',
      '-f', 'lavfi', '-i', 'sine=frequency=350:duration=1', '-c:v', 'copy', '-c:a', 'libopus', join(dir, 'test.webm')], { windowsHide: true })
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(electronExecutable(), [entry, '--user-data-dir=' + join(dir, 'profile')], { env, windowsHide: true, timeout: 22000 })
    expect(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))).toEqual({
      editor: 'audible', sandbox: 'audible', preview: 'audible', dev: 'audible', file: 'audible',
      external: 'denied', revoked: 'denied', fetch: false,
    })
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
}, 30000)
