import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

// MoveFileEx can reject a target that is open even with FILE_SHARE_DELETE.
// ReplaceFile honors delete sharing and keeps the existing file's permissions.
// Send no file names to the command parser. Only release the operation after
// startup, when the caller can recheck the latest draft and the destination.
const replace = String.raw`
$ErrorActionPreference='Stop'
[Console]::WriteLine('ready')
if ([Console]::ReadLine() -ne 'replace') { exit 1 }
try {
  [IO.File]::Replace($env:GUOLING_CANDIDATE,$env:GUOLING_TARGET,[Management.Automation.Language.NullString]::Value)
} catch {
  if (($_.Exception.GetBaseException().HResult -band 65535) -in 5,32,33) { exit 2 }
  exit 3
}
`

export class SourceReplacementUnknown extends Error {}

/** Same-directory, existing regular files only. Never truncate or unlink a target. */
export async function replaceSourceFile(temporary: string, filename: string, check: () => Promise<void>) {
  try { await fs.rename(temporary, filename) }
  catch (error) {
    const failure = error as NodeJS.ErrnoException
    if (process.platform !== 'win32' || failure.code !== 'EPERM' || failure.syscall !== 'rename') throw error
    const denied = Object.assign(new Error(`未替换“${path.basename(filename)}”(EPERM)，文件可能正被占用或没有替换权限。请在占用解除后重试，或将修改另存到新文件。`),
      { code: 'EPERM', syscall: 'rename' })
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const file = await fs.lstat(temporary, { bigint: true })
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', replace], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000,
      env: { ...process.env, GUOLING_CANDIDATE: temporary, GUOLING_TARGET: filename },
    })
    let sent = false
    const done = new Promise<number | null>(resolve => {
      child.on('error', () => resolve(null))
      child.on('close', resolve)
    })
    child.stdin.on('error', () => { /* the exit status determines publication */ })
    const ready = await Promise.race([new Promise<boolean>(resolve => child.stdout.once('data', () => resolve(true))), done.then(() => false)])
    if (!ready) throw denied
    try {
      const current = await fs.lstat(temporary, { bigint: true })
      if (!current.isFile() || current.ino !== file.ino || current.ctimeNs !== file.ctimeNs) throw denied
      await check()
      if (child.exitCode !== null || child.killed) throw denied
      sent = true
    } finally { child.stdin.end(sent ? 'replace\n' : 'cancel\n') }
    const status = await done
    if (status === 2) throw denied
    if (status !== 0) throw new SourceReplacementUnknown('未确认文件是否已经替换，请检查磁盘版本后再继续。')
  }
}
