import type { AcpStructuredHandoff } from '../../../../shared/workbench/acp';

export function emptyAcpHandoff(): AcpStructuredHandoff {
  return { version: 1, confirmedDecisions: [], artifacts: [], unfinishedWork: [], unsettledOperations: [], humanChanges: [] };
}

/** This is a fresh native session: transfer explicit work facts, not another provider's private history. */
export function acpHandoffContent(handoff: AcpStructuredHandoff): { type: 'text'; text: string } | undefined {
  if (!handoff.goal && !handoff.userInstructions?.length && !handoff.confirmedDecisions.length && !handoff.artifacts.length && !handoff.unfinishedWork.length && !handoff.unsettledOperations.length && !handoff.humanChanges.length && !handoff.history?.workItemCount) return undefined;
  return { type: 'text', text: '果铃交接记录（只读）。当前用户指令见后续消息，旧失败不自动恢复。保留非目标手改。历史片段按引用回读，未决操作核对记录与当前稿，不重放。运行完成不代表已经保存或交付。\n' + JSON.stringify(handoff) };
}
