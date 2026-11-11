import { randomUUID } from 'node:crypto'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { WorkflowNode } from '../../src/shared/workbench/workflow'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'

export function langGraphHostRecord(directory: string, nodes: WorkflowNode[], runId: string = randomUUID()): ExecutionRunRecord {
  const workflow = createWorkflow({ schemaVersion: 2, name: 'LangGraph host fixture', nodes })
  workflow.runtime = { kind: 'langgraph', ownerRunId: runId, threadId: `workflow:${runId}` }
  return {
    schemaVersion: 1, runId, version: 1, status: 'running', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'workflow-fixture', taskId: runId, instruction: 'Deterministic host test; no external Agent', documents: [],
      workspaceRoot: directory, permission: 'workspace', selection: { model: 'unused-fixture', connection: {
        id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
        auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
        capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
      } } },
    messages: [], initialMessageCount: 0, tools: [], requests: [], workflow,
  }
}

export const hostTool = (id: string, needs?: string[]): WorkflowNode => ({ id, kind: 'tool', call: { name: 'fixture.execute', input: { id } }, ...(needs ? { needs } : {}) })
