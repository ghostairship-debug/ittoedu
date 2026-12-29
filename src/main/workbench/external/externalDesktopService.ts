import path from 'node:path'
import { spawn } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import { app, dialog, ipcMain, type BrowserWindow, type MessageBoxOptions } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipcTypes'
import { externalRequestSchema, externalUiStateSchema, type ExternalUiState } from '../../../shared/workbench/external'
import { DesktopOperationError } from '../../errors'
import { executionDesktopService } from '../execution/ExecutionDesktopService'
import { documentHost } from '../documentHost'
import { authorizeWorkspaceFilesRoot, operateWorkspaceFiles } from '../workspaceFilesDesktopService'
import { ExternalMcpService, type ExternalApproval } from './ExternalMcpService'
import { ResidentMcpSettingsStore } from './ResidentMcpSettings'
import type { AcpDomainBinding } from './acp/AcpAgentHost'
import type { AcpHandoffReadInput, AcpStructuredHandoff } from '../../../shared/workbench/acp'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import type { AcpDelegationRequest, AcpWorkerBinding } from '../delegation/AcpDelegationRunner'
import { acpWorkerPermissionPolicy } from './acp/AcpWorkerPermissions'
import { emptyAcpHandoff } from './acp/AcpHandoff'
import { acpGlxWorkingCopy } from './acp/AcpGlxWorkingCopy'

let singleton: Promise<ExternalMcpService> | undefined
let mainWindow: (() => BrowserWindow | null) | undefined
let uiState: (() => Promise<ExternalUiState | null>) | undefined
let headless = false

export function configureHeadlessExternalMcp(): void { headless = true }

async function confirmExternalChange(request: ExternalApproval, nativeWorker = false): Promise<boolean> {
  if (headless) throw new Error('后台宿主无法显示交互授权；请使用已授权工作空间内路径，或连接图形宿主完成批准。')
  const local = request.local ?? request.python
  const options: MessageBoxOptions = { type: 'question',
    title: nativeWorker ? '原生 Agent 子任务请求授权' : local ? '果铃请求运行本地程序'
      : request.image ? '果铃请求发送图片任务' : '果铃请求代办修改',
    message: nativeWorker ? `${request.clientName} 请求「${request.label}」` : `${request.clientName} 请求果铃执行「${request.label}」`,
    detail: [nativeWorker ? '只批准原生子任务的本次操作。'
      : request.python ? '本次使用本机 Python，以当前系统用户权限运行，可能安装所列依赖。'
      : request.local ? '请确认本次要运行的程序和输入。工作空间文件权限不包括本地命令。'
      : request.image ? '本次会向图片服务发送提示词及指定的参考图，可能产生费用。'
      : request.reason === 'ask' ? '你要求果铃在修改前询问。' : '修改目标位于当前工作空间之外。',
      ...(request.image && request.reason === 'outside-workspace' ? ['修改目标位于当前工作空间之外。'] : []),
      ...(local || request.image ? [JSON.stringify(local ?? request.image, null, 2)] : []),
      ...(request.paths?.length ? ['涉及：', ...request.paths] : [])].join('\n'),
    buttons: ['允许一次', '拒绝'], defaultId: 1, cancelId: 1, noLink: true }
  const window = mainWindow?.()
  // A window hidden in the tray cannot parent a modal; the prompt then appears on its own.
  const result = window && !window.isDestroyed() && window.isVisible() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
  return result.response === 0
}

export function externalMcpService(): Promise<ExternalMcpService> {
  return singleton ??= (async () => {
    await app.whenReady()
    const execution = await executionDesktopService(), documents = documentHost()
    const settings = new ResidentMcpSettingsStore({ directory: path.join(app.getPath('userData'), 'workbench-v2', 'external-mcp') })
    const service = new ExternalMcpService({ settings, conversations: execution.conversations, registry: documents.registry, gateway: documents.tools,
      files: documents.agentFiles,
      workspaceRoot: async root => (await operateWorkspaceFiles({ type: 'root', directory: root })).resolvedPath,
      uiState: () => uiState?.() ?? Promise.resolve(null),
      appendEvent: input => execution.appendExternalEvent(input),
      recordingState: () => execution.events.getPendingState(),
      confirm: confirmExternalChange, supportsTaskDelegation: false })
    execution.setExternalRevoker(async input => service.releaseConversation(input))
    return service
  })().catch(cause => { singleton = undefined; throw cause })
}

/** Lets Main ask the renderer for the user's foreground document and selection; returns a detach function. */
export function attachExternalMcpWindow(getWindow: () => BrowserWindow | null): () => void {
  headless = false
  const replies = new Map<string, (state: ExternalUiState | null) => void>()
  const receive = (event: Electron.IpcMainEvent, raw: unknown) => {
    const window = getWindow()
    if (!window || window.isDestroyed() || event.sender !== window.webContents || !raw || typeof raw !== 'object') return
    const { requestId, state } = raw as { requestId?: unknown; state?: unknown }
    if (typeof requestId !== 'string') return
    const parsed = externalUiStateSchema.safeParse(state)
    replies.get(requestId)?.(parsed.success ? parsed.data : null)
  }
  ipcMain.on(IPC_CHANNELS.externalMcpUiStateReply, receive)
  mainWindow = getWindow
  uiState = () => {
    const window = getWindow()
    if (!window || window.isDestroyed()) return Promise.resolve(null)
    const requestId = randomUUID()
    return new Promise(resolve => {
      // A renderer that is still loading cannot answer; the tool then reports the main-process document list only.
      const timer = setTimeout(() => { replies.delete(requestId); resolve(null) }, 2000)
      replies.set(requestId, state => { clearTimeout(timer); replies.delete(requestId); resolve(state) })
      window.webContents.send(IPC_CHANNELS.externalMcpUiStateRequest, requestId)
    })
  }
  return () => {
    ipcMain.removeListener(IPC_CHANNELS.externalMcpUiStateReply, receive)
    for (const resolve of replies.values()) resolve(null)
    if (mainWindow === getWindow) { mainWindow = undefined; uiState = undefined }
  }
}

export async function operateExternalMcp(raw: unknown): Promise<unknown> {
  try {
    const input = externalRequestSchema.parse(raw), service = await externalMcpService()
    const phlow = process.env.GUOLING_PHLOW_ENGINE
    switch (input.type) {
      case 'status': return { ...await service.status(), phlowAvailable: !!phlow && path.isAbsolute(phlow) }
      case 'open-phlow': {
        const status = await service.status()
        if (!phlow || !path.isAbsolute(phlow) || !(await stat(phlow)).isFile()) throw new Error('请将 GUOLING_PHLOW_ENGINE 指向本机的 phlow.mjs。')
        if (status.state !== 'running') throw new Error('请先启用本机外部连接服务。')
        // Only the desktop launch environment selects code. Neither the renderer
        // nor a document supplies a path, a command line or an MCP address.
        return await new Promise<void>((resolve, reject) => {
          const child = spawn('node', [phlow, 'desk', '--guoling', status.endpoint], {
            cwd: path.dirname(phlow), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          })
          child.once('error', reject)
          child.once('exit', () => reject(new Error('Phlow 未能启动。请检查 Node、Chrome 及引擎依赖。')))
          child.once('message', () => { child.disconnect(); child.unref(); resolve() })
        })
      }
      case 'configure': return await service.configure(input.patch)
      case 'configure-session': return await service.configureSession(input.sessionId, input.permission)
      case 'stop-session': return await service.stopSession(input.sessionId)
    }
  } catch (cause) {
    throw new DesktopOperationError('external-mcp-operation-failed', '外部连接操作未完成',
      cause instanceof Error ? cause.message : '操作未完成', '当前文档和已提交的修改已保留。')
  }
}
/** Listen only after explicit enablement; an occupied port is reported in settings without affecting the rest of the app. */
export async function startExternalMcpService(): Promise<void> { await (await externalMcpService()).start() }
export async function closeExternalMcpService(): Promise<void> { if (singleton) await (await singleton).close() }

/** Explicit CLI workspace grants the same root authorization as native workspace selection. */
export async function bindHeadlessMcpWorkspace(directory: string): Promise<string> {
  const root = await authorizeWorkspaceFilesRoot(directory), execution = await executionDesktopService()
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  const previous = (await execution.conversations.listWorkspaces()).find(space => normalize(space.rootPath) === normalize(root.resolvedPath))
  const workspace = previous ?? await execution.conversations.registerWorkspace({ workspaceId: randomUUID(), rootPath: root.resolvedPath,
    managed: false, authorization: 'user-selected' })
  await (await externalMcpService()).setInitialWorkspace(workspace.workspaceId)
  return root.resolvedPath
}

/** A selected ACP Agent gets an ephemeral private endpoint backed by the same domain implementation. */
export async function createAcpDomainBinding(input: {
  agentId?: import('../../../shared/workbench/acp').AcpAgentId;
  workspaceId: string; conversationId: string; segmentId: string; handoff: AcpStructuredHandoff;
  worker?: { cwd: string; taskId: string; parentRunId: string; jobId: string; capabilities?: import('../../../shared/workbench/taskCapabilities').TaskCapabilitySelection };
  readHandoff?(input: AcpHandoffReadInput): Promise<unknown>;
  permission(): ExecutionPermissionMode;
  pending(operations: string[]): void;
  linkRun(input: { runId: string; portId: string }): Promise<string>;
}): Promise<AcpDomainBinding> {
  const execution = await executionDesktopService(), documents = documentHost();
  const workspace = await execution.conversations.readWorkspace(input.workspaceId);
  if (!workspace) throw new Error('ACP 工作空间已不存在');
  const cwd = input.worker ? await realpath(input.worker.cwd)
    : (await operateWorkspaceFiles({ type: 'root', directory: workspace.rootPath })).resolvedPath;
  if (!path.isAbsolute(cwd) || !(await stat(cwd)).isDirectory()) throw new Error('ACP 工作目录无效');
  const token = randomBytes(32).toString('hex');
  const service = new ExternalMcpService({
    // Port zero is an explicit ephemeral endpoint, never a fallback for the user's configured resident port.
    settings: { read: async () => ({ enabled: true, port: 0, permission: input.permission(), closeAction: 'ask' }),
      update: async () => { throw new Error('ACP 私有连接不修改用户 MCP 设置') } },
    conversations: execution.conversations, registry: documents.registry, gateway: documents.tools, files: documents.agentFiles,
    workspaceRoot: async root => (await operateWorkspaceFiles({ type: 'root', directory: root })).resolvedPath,
    uiState: () => uiState?.() ?? Promise.resolve(null), appendEvent: event => execution.appendExternalEvent(event),
    recordingState: () => execution.events.getPendingState(), confirm: confirmExternalChange, transportToken: token, supportsTaskDelegation: false,
    managedConversation: { agentId: input.agentId, workspaceId: input.workspaceId, conversationId: input.conversationId, linkRun: input.linkRun, readHandoff: input.readHandoff,
      ...(input.worker ? { worker: { ...input.worker, cwd } } : { workingCopySession: acpGlxWorkingCopy(documents) }) },
  });
  const status = await service.start();
  if (status.state !== 'running') { await service.close(); throw new Error(status.message ?? 'ACP 领域连接未能启动') }
  return { cwd, handoff: input.handoff,
    mcpServers: [{ type: 'http', name: `guoling-${input.segmentId}`, url: status.endpoint, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }],
    stdioMcpServers: [{ name: `guoling-${input.segmentId}`, command: process.execPath,
      args: [path.join(__dirname, 'acp', 'AcpMcpStdioEntry.js')],
      env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'GUOLING_ACP_MCP_ENDPOINT', value: status.endpoint }, { name: 'GUOLING_ACP_MCP_TOKEN', value: token }] }],
    activate: task => service.prepareManagedTask(task ?? {}), revoke: () => service.revokeManaged(),
    completeWorkingCopy: runId => service.completeManagedWorkingCopy(runId),
    settle: async () => {
      await service.settleManaged();
      input.pending(service.managedOperations().filter(operation => ['pending', 'running'].includes(operation.status) || operation.delivered === false)
        .map(operation => `${operation.tool} / ${operation.ticket}: ${operation.status}${operation.delivered === false ? '，回复未送达；先核对回执' : ''}`));
    },
    dispose: () => service.close(),
  };
}

/** An independent worker reuses the interactive ACP Gateway and event owner with its own endpoint and copy. */
export async function createAcpWorkerDomainBinding(request: AcpDelegationRequest, options: {
  conversationId: string; signal?: AbortSignal; onDomainRun?(runId: string): Promise<void>
}): Promise<AcpWorkerBinding> {
  options.signal?.throwIfAborted()
  const execution = await executionDesktopService()
  let workspaceId: string | undefined
  for (const workspace of await execution.conversations.listWorkspaces()) {
    if (await execution.conversations.readConversation({ workspaceId: workspace.workspaceId, conversationId: options.conversationId })) {
      workspaceId = workspace.workspaceId; break
    }
  }
  if (!workspaceId) throw new Error('ACP worker 的原产品会话不存在，未绑定当前碰巧打开的会话')
  const identity = { workspaceId, conversationId: options.conversationId }
  let active = false
  const binding = await createAcpDomainBinding({ ...identity, segmentId: request.jobId,
    handoff: { ...emptyAcpHandoff(), goal: request.goal }, permission: () => request.permission,
    worker: { cwd: request.copyRoot, taskId: request.taskId, parentRunId: request.runId, jobId: request.jobId,
      capabilities: { capabilityProfile: request.capabilityProfile, skills: request.skills } }, pending: () => undefined,
    linkRun: async ({ runId, portId }) => {
      await options.onDomainRun?.(runId)
      for (;;) {
        options.signal?.throwIfAborted()
        const current = await execution.conversations.readConversation(identity)
        if (!current) throw new Error('ACP worker 原会话已移除')
        if (current.runIndex.externalRunIds.includes(runId) && current.runIndex.externalPortIds.includes(portId)) return current.conversationId
        try {
          const updated = await execution.conversations.updateConversation({ ...identity, expectedRevision: current.revision,
            patch: { runIndex: { ...current.runIndex, externalRunIds: [...new Set([...current.runIndex.externalRunIds, runId])],
              externalPortIds: [...new Set([...current.runIndex.externalPortIds, portId])] } } })
          return updated.conversationId
        } catch (error) {
          if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'revision-conflict') throw error
          // Retry only the idempotent conversation index update, never native execution or a document call.
        }
      }
    },
  })
  const policy = acpWorkerPermissionPolicy({ permission: request.permission, cwd: binding.cwd,
    confirm: async (permission, signal) => {
      if (!active || signal.aborted || options.signal?.aborted) return false
      return confirmExternalChange({ clientName: `${request.executor.agentId} / ${request.jobId}`,
        label: typeof permission.toolCall.title === 'string' ? permission.toolCall.title : '原生 ACP 操作', reason: 'ask',
        paths: [...(permission.activity ? [permission.activity] : []),
          JSON.stringify({ kind: permission.toolCall.kind, locations: permission.toolCall.locations, input: permission.toolCall.rawInput })] }, true)
    } })
  return { ...binding,
    activate: async task => {
      options.signal?.throwIfAborted()
      const prepared = await binding.activate(task)
      options.signal?.throwIfAborted(); active = true
      return prepared
    },
    revoke: reason => { active = false; return binding.revoke(reason) },
    permissionPolicy: (permission, signal) => active && !options.signal?.aborted ? policy(permission, signal) : undefined,
  }
}
