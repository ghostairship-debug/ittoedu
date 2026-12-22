import { execFile, spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

function projectEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec', 'USERPROFILE', 'HOME',
    'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'npm_config_cache']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  // Run just the confirmed npm script, without its pre/post hooks.
  return { ...env, npm_config_ignore_scripts: 'true', npm_config_offline: 'true',
    npm_config_update_notifier: 'false', BROWSER: 'none', NoDefaultCurrentDirectoryInExePath: '1' }
}

/** For an owned child spawned as a separate process group on POSIX. */
export async function terminateCommandTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return
  // A POSIX wrapper can exit while installers in its group still hold the pipes.
  // Never target an exited Windows PID or a group after the command has closed.
  if ((child.exitCode !== null || child.signalCode !== null) &&
      (process.platform === 'win32' || !child.stdout?.readable && !child.stderr?.readable)) return
  try {
    if (process.platform === 'win32') {
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
      await promisify(execFile)(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
    } else process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null && (error as NodeJS.ErrnoException).code !== 'ESRCH')
      throw new Error('未能停止本次项目进程')
  }
}

export function startProjectProcess(root: string, program: 'node' | 'npm', args: string[]) {
  const windows = process.platform === 'win32', shim = windows && program === 'npm'
  const env = projectEnvironment()
  if (shim) {
    // npm.cmd needs cmd.exe. Keep paths out of the command text and expand
    // them once as quoted arguments, including directories with spaces.
    const tokens = args.map((arg, index) => {
      if (/^[A-Za-z0-9_./-]+$/.test(arg)) return arg
      if (/["\r\n]/.test(arg)) throw new Error('项目命令参数包含无效字符。')
      const key = 'GUOLING_ARG_' + index
      env[key] = arg
      return '"%' + key + '%"'
    })
    args = ['/d', '/v:off', '/s', '/c', ['npm.cmd', ...tokens].join(' ')]
  }
  const child = spawn(shim ? process.env.ComSpec || 'cmd.exe' : program, args,
    { cwd: root, env, windowsHide: true, windowsVerbatimArguments: shim, detached: !windows, stdio: 'pipe' })
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  let stopping: Promise<void> | undefined
  const stop = () => stopping ??= terminateCommandTree(child).then(() => closed)
  return { child, closed, stop }
}
