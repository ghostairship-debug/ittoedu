import { acpLaunchInvocation, type AcpAgentLaunch, type discoverAcpAgents } from './AcpAgentDiscovery';
import { prepareAcpAgent, rollbackAcpAgent } from './AcpAgentRuntime';
import { AcpAgentSession, type AcpSessionOptions, type AcpTransport, createStdioAcpTransport } from './AcpAgentSession';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};

interface ConnectionOptions {
  cwd: string;
  runtimeDirectory?: string;
  signal?: AbortSignal;
  onProgress?(detail: string, action: 'install' | 'update'): void;
  discover?(cwd: string): ReturnType<typeof discoverAcpAgents>;
  createTransport?(launch: AcpAgentLaunch, cwd: string): AcpTransport;
  onStderr?(text: string): void;
}

/** Use protocol and process facts. In particular, a login or limit error is not a broken installation. */
function failureCategory(error: unknown) {
  const failure = object(error), rpc = object(failure.rpcError);
  const air = object(object(object(failure._meta).jetbrains).air);
  const category = object(air.sessionFailure).category ?? rpc.category ?? object(rpc.data).category;
  if (rpc.code === -32000) return 'access';
  if (typeof category === 'string') return category;
  const code = typeof failure.code === 'string' ? failure.code : object(failure.cause).code;
  if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT'].includes(String(code))) return 'connection';
}

export function acpFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  switch (failureCategory(error)) {
    case 'access': return '请检查原生 Agent 的登录状态和访问权限。' + detail;
    case 'limit': return '原生 Agent 报告额度、请求频率或上下文限制。' + detail;
    case 'connection': return '连接异常，请检查网络和本机进程。' + detail;
    default: return detail;
  }
}

/** Discovery is read-only. Only a new connection may prepare a missing or unusable combination. */
export async function acpConnectionLaunch(agentId: AcpAgentLaunch['id'], options: ConnectionOptions) {
  const { cwd, runtimeDirectory, signal, onProgress } = options;
  if (!options.discover) return prepareAcpAgent(agentId, { cwd, runtimeDirectory, signal, onProgress, repair: true });
  const { launches, agents } = await options.discover(cwd);
  const launch = launches.find(candidate => candidate.id === agentId);
  if (!launch) throw new Error(agents.find(candidate => candidate.id === agentId)?.detail ?? '尚未发现所选 Agent 的 ACP 入口');
  return { launch, agents };
}

/** Fallback is confined to initialize. No session, authorization, model request or tool is replayed. */
export async function initializeAcpConnection(launch: AcpAgentLaunch, options: ConnectionOptions,
  hooks: Omit<AcpSessionOptions, 'transport' | 'agentId'>) {
  const { cwd, runtimeDirectory, signal, onProgress, onStderr } = options;
  const start = async (candidate: AcpAgentLaunch) => {
    signal?.throwIfAborted();
    const transport = options.createTransport?.(candidate, cwd)
      ?? createStdioAcpTransport({ ...acpLaunchInvocation(candidate), cwd, onStderr });
    const session = new AcpAgentSession({ ...hooks, transport, agentId: candidate.id });
    const stop = () => { void session.close().catch(() => undefined); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      const initialized = await session.initialize();
      signal?.throwIfAborted();
      return { session, initialized, launch: candidate };
    } catch (error) {
      await session.close();
      throw error;
    } finally { signal?.removeEventListener('abort', stop); }
  };
  try { return await start(launch); }
  catch (error) {
    signal?.throwIfAborted();
    const { code, rpcError } = object(error), rpcCode = object(rpcError).code;
    const incompatible = ['protocol_version', 'session_unsupported', 'invalid_frame', 'invalid_response', 'ENOENT', 'ENOEXEC'].includes(String(code))
      || rpcCode === -32022 || rpcCode === -32601;
    if (options.discover || !runtimeDirectory || failureCategory(error) || (!incompatible && code !== 'transport_closed')) throw error;
    const previous = await rollbackAcpAgent(launch, { cwd, runtimeDirectory, signal });
    if (previous) return start(previous);
    // An early exit alone does not prove incompatibility. Preserve the process error in that case.
    if (!incompatible) throw error;
    const repaired = await prepareAcpAgent(launch.id, { cwd, runtimeDirectory, signal, onProgress, repair: true, incompatible: launch });
    return start(repaired.launch);
  }
}
