import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { terminateCommandTree } from '../../localProjectProcess';
import { acpCommandInvocation, acpLaunchInvocation, findAcpCommand, type AcpAgentLaunch, type AcpComponent, type AcpDefinition } from './AcpAgentDiscovery';
import { AcpAgentSession, createStdioAcpTransport } from './AcpAgentSession';

export interface Installed { command: string; version: string; explicit?: boolean; staging?: string }
export interface InstallContext {
  root: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  progress(detail: string): void;
}

const checkInterval = 24 * 60 * 60 * 1000;

async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, timeout = 10_000) {
  signal?.throwIfAborted();
  const invocation = acpCommandInvocation(command, args);
  // npm may be a shell wrapper. execFile cannot give it its own POSIX group,
  // and killing just the wrapper leaves the installer running in staging.
  const child = spawn(invocation.command, invocation.args, { cwd, env, windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments, detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stopping: Promise<void> | undefined, failure: Error | undefined;
  const stop = () => {
    if (stopping) return;
    // Let close observe EOF from the installer before removing its staging directory.
    // Only abandon inherited readers if the Windows wrapper is already gone.
    if (process.platform === 'win32' && (child.exitCode !== null || child.signalCode !== null)) {
      child.stdout.destroy();
      child.stderr.destroy();
      return;
    }
    stopping = terminateCommandTree(child).catch(() => { child.kill('SIGKILL'); });
  };
  // Keep execFile's previous one MiB bound per stream, including npm --json failures.
  const collect = (stream: typeof child.stdout) => {
    const chunks: Buffer[] = [];
    let length = 0;
    stream.on('data', (chunk: Buffer) => {
      if (stopping) return;
      length += chunk.length;
      if (length <= 1024 * 1024) chunks.push(chunk);
      else { failure = Object.assign(new Error('Agent 安装命令输出过长'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }); stop(); }
    });
    return () => Buffer.concat(chunks).toString('utf8');
  };
  const stdout = collect(child.stdout), stderr = collect(child.stderr);
  signal?.addEventListener('abort', stop, { once: true });
  const timer = timeout ? setTimeout(() => {
    if (stopping) return;
    failure = Object.assign(new Error('Agent 命令执行超时'), { code: 'ETIMEDOUT' });
    stop();
  }, timeout) : undefined;
  try {
    const [code] = await once(child, 'close');
    if (stopping) await stopping;
    if (failure) throw failure;
    if (code !== 0) throw Object.assign(new Error('Agent 命令执行失败'), { code, stdout: stdout(), stderr: stderr() });
    return stdout().trim();
  }
  catch (cause) {
    const { code, stderr, stdout } = cause as { code?: number | string; stderr?: string; stdout?: string };
    const step = args[0] === 'install' ? '安装 ' + args.at(-1) : args[0] === 'view' ? '查询版本' : '验证 ' + path.basename(command);
    let npm: { code?: string; summary?: string } | undefined;
    if (args.includes('--json') && stdout) {
      try { npm = JSON.parse(stdout)?.error; } catch { /* Older npm versions may only report stderr. */ }
    }
    const detail = (failure?.message || typeof npm?.summary === 'string' && npm.summary || stderr || '').trim().slice(0, 240);
    const status = typeof npm?.code === 'string' ? npm.code : code;
    const message = `未能${step}${status == null ? '' : '（' + status + '）'}${detail ? '，' + detail : ''}`;
    throw Object.assign(new Error(message, { cause }), { code: status });
  }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); signal?.throwIfAborted(); }
}

function versionNumber(text: string) { return text.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0]; }
const compare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

// 0.114 switched MCP and settings to stdin. An older external CLI needs the 0.113 argv delivery.
const legacyClaude = (native: Installed) => compare(versionNumber(native.version)!, '2.1.327') < 0;
export function compatible(definition: AcpDefinition, native: Installed, adapter: Installed) {
  return definition.id !== 'claude' || !legacyClaude(native) || compare(versionNumber(adapter.version)!, '0.114.0') < 0;
}

export async function checkCommand(command: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Installed> {
  const version = await run(command, ['--version'], path.dirname(command), env, signal);
  if (!versionNumber(version)) throw new Error('无法读取 ' + command + ' 的版本');
  return { command, version };
}

/** A usable component is refreshed only in the background. Missing and incompatible ones bypass the daily check. */
export async function stageComponent(definition: AcpDefinition, role: AcpComponent, current: Installed | undefined,
  native: Installed | undefined, context: InstallContext): Promise<Installed> {
  if (!definition.nativePackage) throw new Error(definition.installHint);
  const { root, signal, env, progress } = context;
  const marker = path.join(root, role + '.checked');
  if (current) {
    const last = await stat(marker).catch(() => undefined);
    if (last && Date.now() - last.mtimeMs < checkInterval) return current;
  }
  const legacy = definition.id === 'claude' && native && legacyClaude(native);
  const pkg = role === 'native' ? definition.nativePackage : definition.package + (legacy ? '@0.113' : '');
  const npm = await findAcpCommand('npm', { cwd: root, env });
  if (!npm) throw new Error('安装 Agent 需要本机 Node.js 22 或更新版本及 npm，请安装后重试');
  const config = { ...env, npm_config_update_notifier: 'false', npm_config_fetch_retries: '0' };
  if (current) {
    await writeFile(marker, '');
    const versions = JSON.parse(await run(npm, ['view', pkg, 'version', '--json', '--tag=latest',
      '--fetch-timeout=3500'], root, config, signal, 6_000));
    const latest = Array.isArray(versions) ? versions.sort(compare).at(-1) : versions;
    if (typeof latest !== 'string' || !/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('未找到稳定版本');
    if (compare(latest, versionNumber(current.version)!) <= 0) return current;
  }
  signal.throwIfAborted();
  const staging = await mkdtemp(path.join(root, role + '-'));
  try {
    progress('正在下载并安装 ' + pkg);
    await run(npm, ['install', '--prefix', staging, '--global=false', '--save-exact', '--omit=dev', '--json',
      '--engine-strict', '--tag=latest', '--no-audit', '--no-fund', role === 'adapter' ? '--omit=optional' : '--include=optional', pkg],
    staging, config, signal, 0);
    const command = await findAcpCommand(definition[role], { cwd: staging, env, directories: [path.join(staging, 'node_modules', '.bin')] });
    if (!command) throw new Error('安装结束但未找到 ' + definition[role] + ' 入口');
    progress('正在验证 ' + definition[role] + ' 版本');
    const next = await checkCommand(command, env, signal);
    const version = versionNumber(next.version)!;
    if (version.includes('-')) throw new Error('安装结果不是稳定版');
    if (current && compare(version, versionNumber(current.version)!) <= 0) {
      await rm(staging, { recursive: true, force: true });
      return current;
    }
    await writeFile(marker, '');
    return { ...next, staging };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** Test only the actual candidate launch and protocol. No login, session, MCP, prompt or project access. */
export async function verifyPair(launch: AcpAgentLaunch, context: InstallContext) {
  const { root, signal, progress } = context;
  signal.throwIfAborted();
  progress('正在验证 CLI 与适配器的 ACP 连接');
  const cwd = await mkdtemp(path.join(root, 'verify-'));
  try {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(context.env)) {
      if (/^(path|pathext|comspec|windir|systemroot|systemdrive|lang|lc_all|processor_architecture)$/i.test(key)) env[key] = value;
    }
    Object.assign(env, { HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
      XDG_CONFIG_HOME: cwd, XDG_CACHE_HOME: cwd, XDG_DATA_HOME: cwd, XDG_STATE_HOME: cwd, CODEX_HOME: cwd, CLAUDE_CONFIG_DIR: cwd,
      OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
    signal.throwIfAborted();
    const transport = createStdioAcpTransport({ ...acpLaunchInvocation(launch, process.platform, env), cwd });
    const session = new AcpAgentSession({ transport, agentId: launch.id, requestTimeoutMs: 15_000 });
    const stop = () => { void session.close().catch(() => undefined); };
    signal.addEventListener('abort', stop, { once: true });
    try { await session.initialize(); }
    finally { signal.removeEventListener('abort', stop); await session.close(); }
  } finally { await rm(cwd, { recursive: true, force: true }).catch(() => undefined); }
}
