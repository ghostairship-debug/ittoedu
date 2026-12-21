import { _electron as electron, expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { observationElectronBuild, prepareObservationElectron } from '../helpers/observationElectronBuild'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

test('Published native click waits for document transition hit readiness and still reports a stable cover', async () => {
  test.setTimeout(90_000)
  const root = path.resolve(__dirname, '../..')
  const output = path.join(process.env.AI_SCRATCH ?? path.join(root, 'output'), 'creation-transition-ready-20261118')
  await mkdir(output, { recursive: true })
  const directory = await mkdtemp(path.join(output, 'electron-'))
  await prepareObservationElectron(directory)
  await mkdir(path.join(directory, 'profile'))
  await symlink(process.env.VIEW_TRANSITION_RENDERER_DIR ?? path.join(root, 'dist-renderer'), path.join(directory, 'dist-renderer'), 'junction')
  const main = path.join(directory, 'main.cjs')
  await build({ entryPoints: [path.join(__dirname, 'helpers/publishedTransitionReadyMain20261118.ts')],
    outfile: main, ...observationElectronBuild })
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [main], env: { ...env, VIEW_ACTIONS_FIXTURE_DIR: directory } })
  try {
    const facts = await app.evaluate(() => Reflect.get(globalThis, 'checkPublishedNativeTransition')())
    await writeFile(path.join(directory, 'facts.json'), JSON.stringify(facts, null, 2))
    expect(facts.rapid).toMatchObject({ status: 'passed', durationMs: 900,
      fastPreflight: { applied: false, blockedBy: 'html', reason: 'covered-element' } })
    expect(facts.rapid.steps).toMatchObject([
      { expectation: { status: 'matched' }, identity: { locationId: 'opening', stateId: 'detail' }, receipt: { trustedInputDispatched: true } },
      { expectation: { status: 'matched' }, identity: { locationId: 'ending', stateId: null }, receipt: { trustedInputDispatched: true } },
    ])
    expect(facts.blocked.status).toBe('failed')
    expect(facts.blocked.steps[0]).toMatchObject({ expectation: { status: 'matched' }, receipt: { trustedInputDispatched: true } })
    expect(facts.blocked.steps[1].receipt).toMatchObject({ application: 'not_applied', reason: 'covered-element',
      blockedBy: expect.not.stringMatching(/^html$/), trustedInputDispatched: false, hitPoint: { x: expect.any(Number), y: expect.any(Number) } })
  } finally { await app.close() }
})
