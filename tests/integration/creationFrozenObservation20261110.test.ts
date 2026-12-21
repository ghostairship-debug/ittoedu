// @vitest-environment node
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { observationElectronBuild, prepareObservationElectron } from '../helpers/observationElectronBuild'
import { build as buildRenderer } from 'vite'
import { expect, it } from 'vitest'

it('captures two actual frozen Chromium pages concurrently while retaining the active preview and original image versions', async () => {
  const base = process.env.AI_SCRATCH ?? path.join(process.cwd(), 'output')
  await fs.mkdir(base, { recursive: true })
  const directory = await fs.mkdtemp(path.join(base, 'creation-frozen-observation-'))
  await prepareObservationElectron(directory)
  const renderer = path.join(directory, 'dist-renderer')
  if (process.env.VIEW_TRANSITION_RENDERER_DIR) await fs.symlink(process.env.VIEW_TRANSITION_RENDERER_DIR, renderer, 'junction')
  else await buildRenderer({ configFile: false, logLevel: 'error', base: './', publicDir: false, cacheDir: path.join(directory, 'vite-cache'),
    build: { outDir: renderer, rollupOptions: { input: path.resolve('observation.html') } } })
  const entry = path.join(directory, 'main.cjs')
  await build({ entryPoints: ['tests/fixtures/creationFrozenObservation20261110.ts'], outfile: entry,
    ...observationElectronBuild })
  const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(path.join(process.cwd(), 'node_modules/electron/dist/electron.exe'), [entry, directory,
      `--user-data-dir=${path.join(directory, 'profile')}`], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', value => { output += value }); child.stderr.on('data', value => { output += value })
    child.once('error', reject); child.once('close', code => resolve({ code, output }))
  })
  await fs.writeFile(path.join(directory, 'process.log'), result.output)
  expect(result.code, result.output).toBe(0)
  const evidence = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'))
  expect(evidence).toMatchObject({ status: 'FROZEN_OBSERVATION_OK', frozenRevision: 3, currentRevision: 9,
    forbiddenReads: 0, activePreviewUnchanged: true, requests: 0 })
  expect(evidence.windowsAfter).toBe(evidence.windowsBefore)
}, 90000)
