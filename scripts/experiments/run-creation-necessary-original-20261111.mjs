import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createRequire } from 'node:module'

const expectedBuildId = process.argv[2]
assert(expectedBuildId, 'Pass the explicitly reviewed current buildId')
const load = createRequire(import.meta.url)
assert.equal(load(path.resolve('dist-electron/main/buildInfo.js')).BUILD_INFO.buildId, expectedBuildId)
const env = { ...process.env, GUOLING_CREATION_NECESSARY_ORIGINAL: '1', GUOLING_CREATION_NECESSARY_BUILD_ID: expectedBuildId,
  GUOLING_OFFICE_OFFLINE_ACCEPTANCE: '1' }
const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/creationNecessaryOriginal20261111.spec.ts',
  '--workers=1', '--reporter=list'], { cwd: process.cwd(), env, stdio: 'inherit', windowsHide: true })
child.on('error', error => { console.error(error); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
