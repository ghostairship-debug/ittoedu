import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AcpAgentChoice } from '../../../../shared/workbench/acp';
import { acpAgentDefinitions, acpCommandInvocation, discoverAcpAgents, findAcpCommand,
  findAgentComponent, selectedCli, type AcpAgentLaunch, type AcpComponent, type AcpDefinition } from './AcpAgentDiscovery';

type ExternalAgentId = AcpAgentLaunch['id'];
interface RuntimeOptions { cwd: string; runtimeDirectory?: string; env?: NodeJS.ProcessEnv }
interface Installed { command: string; version: string; warning?: string }
const installations = new Map<string, Promise<Installed>>();
const execute = promisify(execFile);
const checkInterval = 24 * 60 * 60 * 1000;

async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout = 10_000) {
  const invocation = acpCommandInvocation(command, args);
  const { stdout } = await execute(invocation.command, invocation.args, { cwd, env, windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments, timeout, encoding: 'utf8' });
  return stdout.trim();
}

function versionNumber(text: string) { return text.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0]; }
const compare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

async function check(command: string, env: NodeJS.ProcessEnv): Promise<Installed> {
  const version = await run(command, ['--version'], path.dirname(command), env);
  if (!versionNumber(version)) throw new Error('无法读取 ' + command + ' 的版本');
  return { command, version };
}

async function installManaged(commandName: string, pkg: string, role: AcpComponent, root: string,
  env: NodeJS.ProcessEnv, existing?: Installed): Promise<Installed> {
  const marker = path.join(root, role + '.checked');
  if (existing) {
    const last = await stat(marker).catch(() => undefined);
    if (last && Date.now() - last.mtimeMs < checkInterval) return existing;
  }
  const npm = await findAcpCommand('npm', { cwd: root, env });
  if (!npm) throw new Error('安装 Agent 需要本机 Node.js 22 或更新版本及 npm，请安装后重试');
  await mkdir(root, { recursive: true });
  const config = { ...env, npm_config_update_notifier: 'false', npm_config_fetch_retries: '0' };
  if (existing) {
    // A failed online check must not make every new connection wait for the registry.
    await writeFile(marker, '');
    const versions = JSON.parse(await run(npm, ['view', pkg, 'version', '--json', '--tag=latest',
      '--fetch-timeout=3500'], root, config, 6_000));
    const latest = Array.isArray(versions) ? versions.sort(compare).at(-1) : versions;
    if (typeof latest !== 'string' || !/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('未找到稳定版本');
    if (compare(latest, versionNumber(existing.version)!) <= 0) return existing;
  }
  // npm resolves the newest engine-compatible stable release by name. Never replace files of a live session.
  const staging = await mkdtemp(path.join(root, role + '-'));
  try {
    await run(npm, ['install', '--prefix', staging, '--global=false', '--save-exact', '--omit=dev',
      '--engine-strict', '--tag=latest', '--no-audit', '--no-fund', role === 'adapter' ? '--omit=optional' : '--include=optional', pkg],
    staging, config, 180_000);
    const command = await findAcpCommand(commandName, { cwd: staging, env,
      directories: [path.join(staging, 'node_modules', '.bin')] });
    if (!command) throw new Error('安装结束但未找到 ' + commandName + ' 入口');
    const next = await check(command, env);
    const version = versionNumber(next.version)!;
    if (version.includes('-')) throw new Error('安装结果不是稳定版');
    if (existing && compare(version, versionNumber(existing.version)!) <= 0) {
      await rm(staging, { recursive: true, force: true });
      return existing;
    }
    const pending = path.join(staging, 'current');
    await writeFile(pending, path.basename(staging));
    await writeFile(marker, '');
    await rename(pending, path.join(root, role + '.current'));
    return next;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function prepareComponent(definition: AcpDefinition, role: AcpComponent, options: RuntimeOptions, native?: Installed): Promise<Installed> {
  const env = options.env ?? process.env;
  // claude-agent-acp 0.114 switched both MCP and settings to stdin. The 0.113 line still
  // delivers both via argv to an external CLI that predates --initialize-fields=settings.
  const legacyClaude = definition.id === 'claude' && native && compare(versionNumber(native.version)!, '2.1.327') < 0;
  const pkg = role === 'native' ? definition.nativePackage : definition.package + (legacyClaude ? '@0.113' : '');
  let existing: Installed | undefined, failure: unknown;
  await findAgentComponent(definition, role, { ...options, accept: async command => {
    try {
      const candidate = await check(command, env);
      if (legacyClaude && compare(versionNumber(candidate.version)!, '0.114.0') >= 0) return false;
      existing = candidate;
      return true;
    }
    catch (error) { failure = error; return false; }
  } });
  if (role === 'native' && selectedCli(definition, env)) {
    if (!existing) throw new Error(`指定的 ${definition.variable} 无法运行，请检查 CLI 路径和版本`, { cause: failure });
    return existing;
  }
  if (!options.runtimeDirectory) {
    if (existing) return existing;
    throw new Error(`未找到可用的 ${definition[role]}，且未配置 Agent 安装目录`, { cause: failure });
  }
  const root = path.resolve(options.runtimeDirectory, definition.id);
  // System commands keep their normal upgrades. Only our own isolated components are ever refreshed.
  if (existing && !existing.command.startsWith(root + path.sep)) return existing;
  const key = path.join(root, pkg);
  const pending = installations.get(key);
  if (pending) return pending;
  const installation = installManaged(definition[role], pkg, role, root, env, existing).catch(error => {
    const reason = `${definition[role]} ${existing ? '更新' : '安装'}失败，${error instanceof Error ? error.message : String(error)}`;
    if (existing) return { ...existing, warning: reason };
    throw new Error(reason, { cause: error });
  });
  installations.set(key, installation);
  try { return await installation; } finally { installations.delete(key); }
}

/** One entry for a new chat connection or a delegated job. Never run from a prompt or a menu refresh. */
export async function prepareAcpAgent(agentId: ExternalAgentId, options: RuntimeOptions):
  Promise<{ launch: AcpAgentLaunch; agents: AcpAgentChoice[] }> {
  const definition = acpAgentDefinitions.find(agent => agent.id === agentId);
  if (!definition) throw new Error('未知 Agent');
  const native = await prepareComponent(definition, 'native', options);
  const adapter = agentId === 'opencode' ? native : await prepareComponent(definition, 'adapter', options, native);
  const { agents } = await discoverAcpAgents(options);
  const updateWarning = [...new Set([native.warning, adapter.warning].filter(Boolean))].join('\n');
  return { agents, launch: { id: agentId, command: adapter.command, args: [...definition.args],
    nativeCommand: native.command, nativeVersion: native.version, adapterVersion: adapter.version,
    ...(updateWarning && { updateWarning }) } };
}
