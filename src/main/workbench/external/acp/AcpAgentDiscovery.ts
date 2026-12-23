import { access, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { AcpAgentChoice, AcpAgentId } from '../../../../shared/workbench/acp';

export interface AcpAgentLaunch {
  id: Exclude<AcpAgentId, 'builtin'>;
  command: string;
  args: string[];
  nativeCommand?: string;
  nativeVersion?: string;
  adapterVersion?: string;
  updateWarning?: string;
}

export const acpAgentDefinitions = [
  { id: 'codex', name: 'Codex', native: 'codex', nativePackage: '@openai/codex', variable: 'CODEX_PATH', adapter: 'codex-acp', package: '@agentclientprotocol/codex-acp', args: [], documentationUrl: 'https://github.com/agentclientprotocol/codex-acp', nativeLoginHint: 'codex login' },
  { id: 'claude', name: 'Claude Code', native: 'claude', nativePackage: '@anthropic-ai/claude-code', variable: 'CLAUDE_CODE_EXECUTABLE', adapter: 'claude-agent-acp', package: '@agentclientprotocol/claude-agent-acp', args: [], documentationUrl: 'https://github.com/agentclientprotocol/claude-agent-acp', nativeLoginHint: 'claude auth login' },
  { id: 'opencode', name: 'OpenCode', native: 'opencode', nativePackage: 'opencode-ai', variable: 'OPENCODE_PATH', adapter: 'opencode', package: 'opencode-ai', args: ['acp'], documentationUrl: 'https://opencode.ai/docs/acp/', nativeLoginHint: 'opencode auth login' },
  { id: 'antigravity', name: 'Antigravity', native: 'agy', nativePackage: undefined, variable: undefined, adapter: 'agy', package: undefined, args: ['acp'], documentationUrl: 'https://antigravity.google/docs/cli/acp/', nativeLoginHint: 'agy login',
    installHint: '尚未发现 Antigravity CLI，请通过官方渠道安装 agy 并运行 agy login' },
] as const;

export type AcpDefinition = (typeof acpAgentDefinitions)[number];
export type AcpComponent = 'native' | 'adapter';
interface CommandDiscoveryOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (filePath: string) => Promise<boolean>;
  directories?: string[];
  accept?: (filePath: string) => Promise<boolean>;
}

/** Resolve only an explicit selection or installed commands, never a job copy's node_modules. */
export async function findAcpCommand(command: string, options: CommandDiscoveryOptions): Promise<string | undefined> {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const filePath = platform === 'win32' ? path.win32 : path.posix;
  const exists = options.exists ?? (async candidate => {
    try { await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK); return (await stat(candidate)).isFile(); } catch { return false; }
  });
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  const roots = (options.directories ?? pathValue.split(filePath.delimiter))
    .map(value => value.replace(/^"|"$/g, '')).filter(value => filePath.isAbsolute(value));
  const extensions = platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')
    .filter(ext => /^\.(exe|cmd|bat|com)$/i.test(ext)).map(ext => ext.toLowerCase()) : [''];
  const candidates = filePath.isAbsolute(command) ? [command] : roots.flatMap(root =>
    extensions.map(ext => filePath.join(root, command + ext)));
  for (const candidate of new Set(candidates)) {
    const root = filePath.dirname(candidate);
    // A managed or project adapter's transitive dependency can also be on PATH via npm's .bin.
    if (command === 'codex' && filePath.basename(root) === '.bin' &&
        await exists(filePath.join(root, platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp'))) continue;
    // Claude's SDK spawns the executable directly. A Windows npm .cmd wrapper cannot be spawned that way.
    let executable = candidate;
    if (platform === 'win32' && /^claude\.(cmd|bat)$/i.test(filePath.basename(candidate))) {
      executable = filePath.join(root, filePath.basename(root) === '.bin' ? '..' : 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    }
    if (await exists(executable) && (!options.accept || await options.accept(executable))) return executable;
  }
  return undefined;
}

export function selectedCli(definition: AcpDefinition, env: NodeJS.ProcessEnv): string | undefined {
  if (!definition.variable) return undefined;
  return env[definition.variable]?.trim().replace(/^"|"$/g, '') || undefined;
}

/** Both components change at one rename. A missing key keeps system discovery and the original adapter root. */
export type ManagedComponents = Partial<Record<AcpComponent, string>>;
export interface ManagedPair { current: ManagedComponents; previous?: ManagedComponents; damaged?: boolean }

export async function readManagedPair(root: string): Promise<ManagedPair> {
  const manifest = await readFile(path.join(root, 'pair.json'), 'utf8').catch(() => undefined);
  const valid = (value: ManagedComponents | undefined): value is ManagedComponents => !!value && typeof value === 'object'
    && !Array.isArray(value) && (['native', 'adapter'] as const).every(role => {
      const entry = value[role];
      return entry === undefined || typeof entry === 'string' && entry.startsWith(role + '-') && path.basename(entry) === entry;
    });
  if (manifest) {
    try {
      const { current, previous } = JSON.parse(manifest);
      if (valid(current)) return { current, previous: valid(previous) ? previous : undefined };
      if (valid(previous)) return { current: previous, damaged: true };
    } catch { /* A damaged entry must not hide the other agents or a working legacy install. */ }
  }
  const legacy = async (role: AcpComponent) => readFile(path.join(root, role + '.current'), 'utf8').catch(() => undefined);
  const [native, adapter] = await Promise.all([legacy('native'), legacy('adapter')]);
  return { current: { native, adapter }, damaged: manifest !== undefined };
}

export async function findAgentComponent(definition: AcpDefinition, role: AcpComponent,
  options: CommandDiscoveryOptions & { runtimeDirectory?: string; components?: ManagedComponents }): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const selected = role === 'native' && selectedCli(definition, env);
  if (selected) return findAcpCommand(selected, options);
  const windows = (options.platform ?? process.platform) === 'win32';
  const filePath = windows ? path.win32 : path.posix;
  const home = env.USERPROFILE || env.HOME;
  const command = definition[role];
  if (definition.id === 'antigravity') {
    // A running desktop may predate the installer's PATH update. agy ships its own ACP server.
    const directory = windows ? env.LOCALAPPDATA && filePath.join(env.LOCALAPPDATA, 'agy', 'bin')
      : home && filePath.join(home, '.local', 'bin');
    return await findAcpCommand(command, options)
      ?? (directory ? findAcpCommand(command, { ...options, directories: [directory] }) : undefined);
  }
  const system = await findAcpCommand(command, options)
    ?? (role === 'native' && home ? await findAcpCommand(command, { ...options, directories: [
      filePath.join(home, '.local', 'bin'), filePath.join(home, '.opencode', 'bin'),
    ] }) : undefined);
  if (system || !options.runtimeDirectory) return system;
  const root = filePath.join(options.runtimeDirectory, definition.id);
  const active = (options.components ?? (await readManagedPair(root)).current)[role];
  const directories: string[] = [];
  if (active?.startsWith(role + '-') && filePath.basename(active) === active) directories.push(filePath.join(root, active, 'node_modules', '.bin'));
  else if (role === 'adapter' || definition.id === 'opencode') directories.push(filePath.join(root, 'node_modules', '.bin'));
  return findAcpCommand(command, { ...options, directories });
}

/** Read-only discovery: never executes, installs, authenticates, or invokes a model. */
export async function discoverAcpAgents(options: CommandDiscoveryOptions & {
  runtimeDirectory?: string;
}): Promise<{ agents: AcpAgentChoice[]; launches: AcpAgentLaunch[] }> {
  const agents: AcpAgentChoice[] = [], launches: AcpAgentLaunch[] = [];
  for (const definition of acpAgentDefinitions) {
    const components = options.runtimeDirectory && definition.nativePackage ? (await readManagedPair(path.join(options.runtimeDirectory, definition.id))).current : undefined;
    const nativeAcp = definition.native === definition.adapter;
    const [native, separateAdapter] = await Promise.all([
      findAgentComponent(definition, 'native', { ...options, components }),
      nativeAcp ? undefined : findAgentComponent(definition, 'adapter', { ...options, components }),
    ]);
    const adapter = nativeAcp ? native : separateAdapter;
    const selected = selectedCli(definition, options.env ?? process.env);
    agents.push({ id: definition.id, name: definition.name, nativeInstalled: !!native, adapterInstalled: !!adapter,
      ...(!definition.nativePackage && { manualInstallation: true }),
      readiness: !native ? 'missing' : adapter ? 'unverified' : 'adapter_missing',
      detail: !native && !definition.nativePackage ? definition.installHint
        : !native && selected ? `未找到指定的 ${definition.variable}，请检查可执行文件路径`
        : !adapter ? `尚未发现 ${definition.adapter}（${definition.package}），安装后自动连接`
        : !native ? `尚未发现 ${definition.name} CLI，连接时自动安装` : '已发现 CLI 和 ACP 入口，连接后确认认证和能力',
      documentationUrl: definition.documentationUrl, nativeLoginHint: definition.nativeLoginHint });
    if (native && adapter) launches.push({ id: definition.id, command: adapter, nativeCommand: native, args: [...definition.args] });
  }
  return { agents, launches };
}

/** npm's Windows .cmd shims need cmd.exe. Only discovered fixed commands/arguments may enter it. */
export function acpCommandInvocation(command: string, args: string[], platform: NodeJS.Platform = process.platform):
  { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return { command, args: [...args] };
  const tokens = [command, ...args];
  if (tokens.some(token => /["%!?&|<>^\r\n]/.test(token))) throw new Error('ACP 入口路径含不支持的命令字符，请使用不含这些字符的安装路径');
  return { command: 'cmd.exe', args: ['/d', '/s', '/c', `"${tokens.map(token => `"${token}"`).join(' ')}"`], windowsVerbatimArguments: true };
}

export function acpLaunchInvocation(launch: AcpAgentLaunch, platform: NodeJS.Platform = process.platform, parent = process.env) {
  const invocation = acpCommandInvocation(launch.command, launch.args, platform);
  const env = { ...parent };
  if (launch.id === 'opencode') {
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
    config.agent = { ...config.agent, title: { ...config.agent?.title, disable: true } };
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  } else if (launch.id === 'codex' || launch.id === 'claude') {
    if (!launch.nativeCommand) throw new Error('未指定本机 CLI，不能使用适配器的内置副本');
    if (launch.id === 'codex') {
      env.CODEX_PATH = launch.nativeCommand;
      env.CODEX_ACP_PROMPT_SUGGESTIONS = 'false';
    } else {
      env.CLAUDE_CODE_EXECUTABLE = launch.nativeCommand;
      env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE = '1';
      env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = 'false';
    }
  }
  return { ...invocation, env };
}
