// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverNativeCodexExecutable } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import { LocalToolRunner } from '../../src/main/workbench/delegation/LocalToolRunner'
import { WindowsCodexSandboxBoundary } from '../../src/main/workbench/delegation/WindowsCodexSandboxBoundary'

it('probes both Windows profiles, runs only the approved local command and rejects an unsafe CLI launch', async () => {
  if (process.platform !== 'win32') return
  const executable = await discoverNativeCodexExecutable()
  expect(executable).toBeTruthy()
  const base = await fs.mkdtemp(join(tmpdir(), 'codex-boundary-'))
  const root = join(base, 'copy'), temp = join(base, 'temp')
  const boundary = new WindowsCodexSandboxBoundary({ nodeExecutable: process.execPath })
  try {
    await Promise.all([fs.mkdir(root), fs.mkdir(temp)])
    // Workspace mode may write to its own TEMP. Keep both probe locations
    // outside that separate grant even in an isolated test worker.
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, temp)
    const local = new LocalToolRunner({ boundary, sandboxExecutable: executable! })
    const command = { cwd: root, sandboxExecutable: executable!, executable: process.execPath, timeoutMs: 10_000,
      args: ['-e', 'require("node:fs").writeFileSync("result.txt", "approved", { flag: "wx" })'] }
    const outcome = await local.run('local-probe', command)
    expect(outcome, outcome.reason).toMatchObject({ status: 'verified', exitCode: 0 })
    expect(await fs.readFile(join(root, 'result.txt'), 'utf8')).toBe('approved')
    expect(() => boundary.launchToolRestricted({ ...command, copyRoot: root, options: { cwd: root, windowsHide: true, shell: false } }))
      .toThrow('当次探针')
    expect(await boundary.assertReady(root, 'read-only', executable!)).toBe(true)
    expect(() => boundary.launchRestricted({ copyRoot: root, permission: 'read-only', executable: executable!,
      args: ['exec', '--dangerously-bypass-approvals-and-sandbox'],
      options: { cwd: root, windowsHide: true, shell: false } }))
      .toThrow('委派命令未固定 Luna Fast、权限与工作副本')
  } finally {
    vi.unstubAllEnvs()
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5 })
  }
}, 45_000)
