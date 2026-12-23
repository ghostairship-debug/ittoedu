/** Product-facing ACP state. Capability values always originate in the native Agent response. */
export const acpExternalAgentIds = ['codex', 'claude', 'opencode', 'antigravity'] as const;
export type AcpAgentId = 'builtin' | typeof acpExternalAgentIds[number];
export function isAcpExternalAgentId(value: unknown): value is Exclude<AcpAgentId, 'builtin'> {
  return acpExternalAgentIds.some(id => id === value);
}

/** An explicit workflow executor choice. Built-in workers keep their native execution loop. */
export interface AcpWorkerExecutor {
  kind: 'acp';
  agentId: Exclude<AcpAgentId, 'builtin'>;
  modelId?: string;
  effort?: string;
  /** Exact IDs and values advertised by the selected ACP Agent; no inferred fallback. */
  configuration?: Record<string, string | boolean>;
}

/** Facts for this process, independent of later discovery and of any model turn. */
export interface AcpConnectionFacts {
  protocolVersion?: 1 | 2;
  nativeCommand?: string;
  nativeVersion?: string;
  adapterVersion?: string;
  updateWarning?: string;
}

/** Job-owned identity checkpoint, never a second model transcript or permission grant. */
export interface AcpWorkerSessionReceipt extends AcpConnectionFacts {
  agentId: Exclude<AcpAgentId, 'builtin'>;
  nativeSessionId: string;
  phase: 'prepared' | 'prompting' | 'settled';
  /** Current configuration read back from ACP, not a claim about the model that ran. */
  modelId?: string;
  effort?: string;
  messageId?: string;
  stopReason?: string;
  errorCode?: string;
  rpcCode?: number;
}
export type AcpAgentReadiness = 'missing' | 'adapter_missing' | 'unverified' | 'installing' | 'connecting' | 'authentication_required' | 'ready' | 'error';

export interface AcpAgentChoice {
  id: Exclude<AcpAgentId, 'builtin'>;
  name: string;
  nativeInstalled: boolean;
  manualInstallation?: boolean;
  adapterInstalled: boolean;
  readiness: AcpAgentReadiness;
  detail?: string;
  documentationUrl: string;
  nativeLoginHint: string;
}

export interface AcpSelectValue { value: string; name: string; description?: string; group?: string }
export type AcpConfigurationControl = {
  id: string;
  name: string;
  description?: string;
  category?: string;
} & ({ type: 'select'; currentValue: string; options: AcpSelectValue[] } | { type: 'boolean'; currentValue: boolean });

export interface AcpAuthenticationMethod { id: string; name: string; description?: string }
export interface AcpPermissionPrompt {
  id: string;
  title: string;
  /** Native request identity for display, never a host file grant. */
  mcp?: { server: string; tool: string; innerTool?: string; path?: string };
  activity?: string;
  kind?: string;
  paths?: string[];
  options: Array<{ optionId: string; name: string; kind: string }>;
}

/** A segment keeps the native history boundary. Handoffs contain public work facts, never provider-private reasoning. */
export interface AcpSessionSegment extends AcpConnectionFacts {
  id: string;
  agentId: Exclude<AcpAgentId, 'builtin'>;
  nativeSessionId: string;
  recoveryFailure?: string;
  startedAt: string;
  endedAt?: string;
  modelId?: string;
  effort?: string;
  /** Only explicit user choices that still matched the native configuration readback. */
  configurationChoices?: Record<string, string | boolean>;
}

export interface AcpStructuredHandoff {
  version: 1;
  goal?: string;
  userInstructions?: string[];
  latestPublicReply?: string;
  confirmedDecisions: string[];
  artifacts: Array<{ path: string; documentId?: string; revision?: string; dirty?: boolean;
    undoHead?: { operationId: string; actor?: 'human' | 'agent' | 'external' }; summary?: string }>;
  unfinishedWork: string[];
  unsettledOperations: string[];
  /** Describes protected edits; it never authorizes overwriting them. */
  humanChanges: string[];
  /** Read-only projections of the existing conversation/event owners, not old MCP connection tickets. */
  history?: {
    instructionCount: number;
    includedInstructions: number;
    workItemCount: number;
    confirmedDecisionCount: number;
    includedDecisions: number;
    unfinishedRunCount: number;
    pendingOperationCount: number;
    eventCursor?: number;
    instructions: { tool: 'file.read'; input: { source: 'handoff'; section: 'instructions'; offset: number } };
    work: { tool: 'file.read'; input: { source: 'handoff'; section: 'work'; offset: number } };
  };
}

export type AcpHandoffReadInput =
  | { section: 'instructions'; offset?: number; limit?: number; messageId?: string; textOffset?: number }
  | { section: 'work'; offset?: number; limit?: number }
  | { section: 'item'; runId: string; itemId: string; field?: 'input' | 'output' | 'diff' | 'error' | 'text' | 'decision' | 'facts'; offset?: number; limit?: number };

export interface AcpHostSnapshot {
  selectedAgentId: AcpAgentId;
  phase: 'idle' | 'installing' | 'switching' | 'ready' | 'prompting' | 'authenticating' | 'error';
  /** Only a blocking repair is surfaced. Another Agent may still own a ready session. */
  setup?: {
    agentId: Exclude<AcpAgentId, 'builtin'>;
    action: 'install' | 'update' | 'manual';
    status: 'required' | 'running' | 'failed' | 'cancelled';
    detail: string;
  };
  agents: AcpAgentChoice[];
  configuration: AcpConfigurationControl[];
  authenticationMethods: AcpAuthenticationMethod[];
  pendingPermissions: AcpPermissionPrompt[];
  segment?: AcpSessionSegment;
  segments: AcpSessionSegment[];
  error?: string;
  /** Native processes can access disk outside the workbench domain gateway. */
  nativeDiskAccess: boolean;
}

export function acpModeControl(snapshot: AcpHostSnapshot) {
  return snapshot.configuration.find(option => option.category === 'mode' || option.id === 'mode' || option.id === 'session_mode');
}

/** A restrictive native mode also constrains the document bridge. No native
 * option, display name or approval can expand the user's grant to Guoling. */
export function acpReadOnly(snapshot: AcpHostSnapshot) {
  const mode = acpModeControl(snapshot)?.currentValue;
  return mode === 'read-only' || (snapshot.selectedAgentId === 'claude' && mode === 'plan');
}

export interface AcpHostEvent {
  type: 'state' | 'update';
  snapshot?: AcpHostSnapshot;
  segmentId?: string;
  nativeSessionId?: string;
  update?: Record<string, unknown>;
  replay?: boolean;
}
