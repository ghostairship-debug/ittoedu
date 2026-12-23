import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AcpAgentChoice } from '../../../../shared/workbench/acp';
import { acpAgentDefinitions, discoverAcpAgents, findAgentComponent, readManagedPair, selectedCli,
  type AcpAgentLaunch, type AcpComponent, type AcpDefinition, type ManagedComponents, type ManagedPair } from './AcpAgentDiscovery';
import { checkCommand, compatible, stageComponent, verifyPair, type Installed, type InstallContext } from './AcpRuntimeInstall';

type ExternalAgentId = AcpAgentLaunch['id'];
type Action = 'install' | 'update';
interface RuntimeOptions {
  cwd: string;
  runtimeDirectory?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onProgress?(detail: string, action: Action): void;
  repair?: boolean;
  incompatible?: AcpAgentLaunch;
}
interface Local {
  native?: Installed;
  adapter?: Installed;
  launch?: AcpAgentLaunch;
  damaged: boolean;
}

export class AcpRepairRequired extends Error {
  constructor(readonly action: Action | 'manual', message: string) { super(message); this.name = 'AcpRepairRequired'; }
}

const managed = (root: string, component?: Installed) => !!component && !component.explicit && !!root && component.command.startsWith(root + path.sep);
const matches = (left: AcpAgentLaunch, right: AcpAgentLaunch) => left.command === right.command && left.nativeCommand === right.nativeCommand
  && left.nativeVersion === right.nativeVersion && left.adapterVersion === right.adapterVersion;
const launchOf = (definition: AcpDefinition, native: Installed, adapter: Installed): AcpAgentLaunch => ({
  id: definition.id, command: adapter.command, args: [...definition.args], nativeCommand: native.command,
  nativeVersion: native.version, adapterVersion: adapter.version,
});

async function inspect(definition: AcpDefinition, options: RuntimeOptions, components: ManagedComponents): Promise<Local> {
  const env = options.env ?? process.env;
  const local: Local = { damaged: false };
  const find = async (role: AcpComponent) => {
    let brokenSystem = false;
    await findAgentComponent(definition, role, { ...options, components, accept: async command => {
      try {
        const entry = await checkCommand(command, env, options.signal);
        if (role === 'native' && selectedCli(definition, env)) entry.explicit = true;
        if (role === 'adapter' && local.native && !compatible(definition, local.native, entry)) {
          local.damaged = true; return false;
        }
        local[role] = entry;
        return true;
      } catch {
        options.signal?.throwIfAborted();
        local.damaged = true;
        if (!options.runtimeDirectory || !command.startsWith(path.resolve(options.runtimeDirectory) + path.sep)) brokenSystem = true;
        return false;
      }
    } });
    if (!local[role] && role === 'native' && selectedCli(definition, env))
      throw new AcpRepairRequired('manual', `指定的 ${definition.variable} 无法运行，请检查 CLI 路径和版本`);
    if (!local[role] && brokenSystem && role === 'native')
      throw new AcpRepairRequired('manual', `请通过原安装渠道修复 ${definition.name} CLI`);
    if (components[role] && !local[role]) local.damaged = true;
  };
  await find('native');
  if (definition.native === definition.adapter) local.adapter = local.native;
  else await find('adapter');
  if (local.native && local.adapter) local.launch = launchOf(definition, local.native, local.adapter);
  return local;
}

/** Publish compatible directories together, never modifying either live component in place. */
async function publish(root: string, before: ManagedComponents, pair: ManagedPair, signal?: AbortSignal) {
  const pending = path.join(root, 'pair-' + randomUUID() + '.json');
  await writeFile(pending, JSON.stringify(pair));
  try {
    const { current } = await readManagedPair(root);
    if (current.native !== before.native || current.adapter !== before.adapter) return false;
    signal?.throwIfAborted();
    await rename(pending, path.join(root, 'pair.json'));
    return true;
  } finally { await rm(pending, { force: true }).catch(() => undefined); }
}

async function revert(definition: AcpDefinition, root: string, pair: ManagedPair, local: Local, options: RuntimeOptions) {
  if (!pair.previous) return;
  const prior = await inspect(definition, options, pair.previous);
  if (!prior.launch || local.launch && matches(prior.launch, local.launch)) return;
  if (!managed(root, prior.native) && !managed(root, prior.adapter)) return;
  if (await publish(root, pair.current, { current: pair.previous }, options.signal)) {
    return { ...prior.launch, updateWarning: '当前受管版本无法启动，已恢复上一组可用版本' };
  }
}

/** The caller may request one rollback only before any session has been opened. */
export async function rollbackAcpAgent(launch: AcpAgentLaunch, options: RuntimeOptions): Promise<AcpAgentLaunch | undefined> {
  if (!options.runtimeDirectory) return;
  const definition = acpAgentDefinitions.find(agent => agent.id === launch.id)!;
  if (!definition.nativePackage) return;
  const root = path.resolve(options.runtimeDirectory, launch.id);
  const pair = await readManagedPair(root);
  if (!pair.previous) return;
  const local = await inspect(definition, options, pair.current);
  if (local.launch && matches(local.launch, launch)) return revert(definition, root, pair, local, options);
}

async function refresh(definition: AcpDefinition, pair: ManagedPair, local: Local, context: InstallContext,
  mode: 'background' | 'repair' | 'incompatible') {
  const { root, signal } = context;
  await mkdir(root, { recursive: true });
  const current = { ...pair.current };
  const staged: string[] = [];
  async function stage(role: AcpComponent, required: boolean, native?: Installed) {
    const existing = local[role];
    if (!required && (mode === 'repair' || !managed(root, existing))) return existing!;
    const next = await stageComponent(definition, role, required || mode === 'incompatible' ? undefined : existing, native, context)
      .catch(error => {
        if (mode === 'background' && existing && !required) return existing;
        throw error;
      });
    if (next.staging) {
      current[role] = path.basename(next.staging);
      staged.push(next.staging);
    }
    return next;
  }
  try {
    const native = await stage('native', !local.native);
    const adapter = definition.native === definition.adapter ? native : await stage('adapter',
      !local.adapter || !compatible(definition, native, local.adapter), native);
    if (!staged.length) return;
    if (!compatible(definition, native, adapter)) throw new Error('该适配器与当前 CLI 的 MCP 和设置传递方式不兼容');
    await verifyPair(launchOf(definition, native, adapter), context);
    const previous = mode === 'background' ? pair.current : pair.previous;
    if (await publish(root, pair.current, { current, previous }, signal)) staged.length = 0;
  } finally {
    for (const directory of staged) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

interface Operation {
  controller: AbortController;
  listeners: Set<(detail: string) => void>;
  promise: Promise<void>;
  background: boolean;
}
const operations = new Map<string, Operation>();

function begin(definition: AcpDefinition, root: string, pair: ManagedPair, local: Local, options: RuntimeOptions,
  mode: 'background' | 'repair' | 'incompatible') {
  const prior = operations.get(root);
  if (prior) return prior;
  const controller = new AbortController(), listeners = new Set<(detail: string) => void>();
  const context: InstallContext = { root, signal: controller.signal, env: { ...(options.env ?? process.env) },
    progress: detail => { for (const notify of listeners) notify(detail); } };
  const promise = refresh(definition, pair, local, context, mode).finally(() => operations.delete(root));
  const operation = { controller, listeners, promise, background: mode === 'background' };
  operations.set(root, operation);
  return operation;
}

async function waitForSetup(operation: Operation, options: RuntimeOptions, action: Action) {
  const notify = (detail: string) => options.onProgress?.(detail, action);
  operation.listeners.add(notify);
  const signal = options.signal;
  let stop: (() => void) | undefined;
  try {
    signal?.throwIfAborted();
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(signal?.reason);
      signal?.addEventListener('abort', stop, { once: true });
    });
    await Promise.race([operation.promise, aborted]);
  } finally {
    if (stop) signal?.removeEventListener('abort', stop);
    operation.listeners.delete(notify);
    if (!operation.background && !operation.listeners.size && signal?.aborted) {
      operation.controller.abort();
      await operation.promise.catch(() => undefined);
    }
  }
}

/** Shared by chat and delegation. Local availability never waits for an update or a registry request. */
export async function prepareAcpAgent(agentId: ExternalAgentId, options: RuntimeOptions):
  Promise<{ launch: AcpAgentLaunch; agents: AcpAgentChoice[] }> {
  options.signal?.throwIfAborted();
  const definition = acpAgentDefinitions.find(agent => agent.id === agentId);
  if (!definition) throw new Error('未知 Agent');
  const root = options.runtimeDirectory && definition.nativePackage ? path.resolve(options.runtimeDirectory, agentId) : '';
  const pair = root ? await readManagedPair(root) : { current: {} };
  const local = await inspect(definition, options, pair.current);
  const incompatible = !!(local.launch && options.incompatible && matches(local.launch, options.incompatible));
  const controlled = managed(root, local.native) || managed(root, local.adapter);
  let launch = incompatible ? undefined : local.launch;
  options.signal?.throwIfAborted();
  if (launch) {
    if (controlled) void begin(definition, root, pair, local, options, 'background').promise.catch(() => undefined);
  } else {
    if (!definition.nativePackage) throw new AcpRepairRequired('manual', incompatible
      ? `请通过官方渠道更新 ${definition.name} CLI，确认支持 ${definition.native} acp` : definition.installHint);
    if (root) launch = await revert(definition, root, pair, local, options);
    if (!launch) {
      const action = pair.damaged || local.damaged || incompatible ? 'update' : 'install';
      if (!root || incompatible && !controlled)
        throw new AcpRepairRequired('manual', `请通过原安装渠道检查 ${definition.name} CLI 与适配器的兼容性`);
      const detail = `正在准备${action === 'install' ? '安装' : '更新'} ${definition.name}`;
      if (!options.repair) throw new AcpRepairRequired(action, detail);
      options.onProgress?.(detail, action);
      const prior = operations.get(root);
      if (prior?.background) await waitForSetup(prior, options, action).catch(() => options.signal?.throwIfAborted());
      options.signal?.throwIfAborted();
      const current = prior?.background ? await readManagedPair(root) : pair;
      const refreshed = prior?.background ? await inspect(definition, options, current.current) : local;
      if (!refreshed.launch || options.incompatible && matches(refreshed.launch, options.incompatible)) {
        const operation = begin(definition, root, current, refreshed, options, incompatible ? 'incompatible' : 'repair');
        await waitForSetup(operation, options, action);
      }
      launch = (await inspect(definition, options, (await readManagedPair(root)).current)).launch;
      if (!launch) throw new Error(`${definition.name} 安装后未找到可用组合`);
    }
  }
  const { agents } = await discoverAcpAgents(options);
  options.signal?.throwIfAborted();
  return { agents, launch };
}
