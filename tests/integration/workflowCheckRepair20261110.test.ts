// @vitest-environment node
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'

it('repairs a real native workflow check through Chromium tools.call and retains stop, version, permissions and original side effects', async () => {
  const directory = await fs.mkdtemp(path.join(process.cwd(), 'output', 'workflow-check-repair-carrier-'))
  try {
    const entry = path.join(directory, 'main.cjs'), preload = path.join(directory, 'programmatic.cjs'), marker = path.join(directory, 'result.json')
    await build({ entryPoints: ['tests/fixtures/workflowCheckRepairCarrier20261110.ts'], outfile: entry,
      bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'silent',
      banner: { js: "process.on('uncaughtException',error=>{console.error(error);process.exit(1)});process.on('unhandledRejection',error=>{console.error(error);process.exit(1)});" } })
    await build({ entryPoints: ['src/preload/programmatic.ts'], outfile: preload,
      bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' })
    const executable = path.join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe')
    const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
      const child = spawn(executable, [entry, preload, marker, `--user-data-dir=${path.join(directory, 'profile')}`],
        { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', value => { output += value }); child.stderr.on('data', value => { output += value })
      child.once('error', reject); child.once('close', code => resolve({ code, output }))
    })
    expect(result.code, result.output).toBe(0)
    const evidence = JSON.parse(await fs.readFile(marker, 'utf8'))
    expect(evidence.status).toBe('WORKFLOW_CHECK_REPAIR_OK')
    expect(evidence.results.map((row: { mode: string }) => row.mode)).toEqual(['safe', 'write', 'unknown', 'stale', 'stop', 'permission'])
  } finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) }
}, 90_000)

async function cold(mode: string, directory: string) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'tests/fixtures/workflowCheckRepairCold20261110.ts', mode, directory],
      { cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LANGCHAIN_TRACING_V2: 'false', LANGSMITH_TRACING: 'false' } })
    let output = ''
    child.stdout.on('data', value => { output += value }); child.stderr.on('data', value => { output += value })
    child.once('error', reject); child.once('close', code => resolve({ code, output }))
  })
}

it.each([['crash-accepted', 73], ['crash-receipt', 71], ['crash-unknown', 74]] as const)(
  'cold recovery after %s retains the same relation and never replays acknowledged or unknown calls', async (mode, code) => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-check-repair-cold-'))
    try {
      const crashed = await cold(mode, directory)
      expect(crashed, crashed.output).toEqual({ code, output: '' })
      for (let attempt = 0; attempt < 2; attempt++) {
        const resumed = await cold('recover', directory)
        expect(resumed, resumed.output).toEqual({ code: 0, output: '' })
        const result = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'))
        expect(result.workflow.revision).toBe(2)
        expect(result.workflow.nodes.failed).toMatchObject({ status: 'failed', callId: 'failed-original' })
        expect(Object.keys(result.workflow.replacements)).toEqual(['failed'])
        expect(result.result.status).toBe(mode === 'crash-unknown' ? 'paused' : 'completed')
        const repair = result.workflow.replacements.failed
        expect(result.reads.filter((callId: string) => callId === `stable:${repair}:0`)).toHaveLength(1)
        expect(result.reads).toHaveLength(mode === 'crash-unknown' ? 1 : 2)
      }
    } finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) }
  }, 30_000)
