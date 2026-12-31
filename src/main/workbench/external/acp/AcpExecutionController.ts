import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExecutionRunStore } from '../../execution/ExecutionRunStore';
import { formatExecutionFileContext } from '../../../../shared/workbench/fileContext';
import { glxFocusLabel } from '../../../../shared/workbench/executionDesktop';
import { isRegionLocation } from '../../../../shared/workbench/visualRegion';
import { randomUUID } from 'node:crypto';
import type { ConversationPatch, ConversationRecord } from '../../../../shared/workbench/conversations';
import { HTML_DRAFT_COMMIT_ITEM_ID, type ExecutionBlobRef, type ExecutionEventInput, type ExecutionProjection } from '../../../../shared/workbench/executionEvents';
import type { AcpDesktopRequest, AcpDesktopResult, AcpSendInput } from '../../../../shared/workbench/acpDesktop';
import { acpReadOnly, type AcpHandoffReadInput, type AcpHostEvent, type AcpHostSnapshot, type AcpSessionSegment, type AcpStructuredHandoff } from '../../../../shared/workbench/acp';
import type { ExecutionPermissionMode } from '../../../../shared/workbench/executionPermission';
import { AcpAgentHost, acpPublicMessage, acpTurnOutcome, type AcpDomainBinding } from './AcpAgentHost';
import { AcpHandoffFacts } from './AcpHandoffFacts';
import { acpImageResult, type AcpImageResult } from './AcpImageResult';
import { AcpHtmlEntry, type HtmlDocuments } from './AcpHtmlEntry';
import { acpPagePrompt, boundPage, type AcpPageEnd } from './AcpPageContext';
import { htmlReferenceFacts } from '../../execution/ordinaryReply';

type Identity = { workspaceId: string; conversationId: string };
interface Turn { runId: string; taskId: string; messages: Map<string, string>; startedAt: number; generation: number; images: Promise<void>[]; html?: AcpHtmlEntry; protectedProject: boolean }
interface SubmissionAuthority { generation: number; segmentId?: string }
export interface AcpExecutionControllerOptions extends Identity {
  cwd: string;
  runs?: ExecutionRunStore;
  runtimeDirectory?: string;
  read(): Promise<ConversationRecord>;
  /** Existing event-store projection, scoped to this product conversation. */
  readSegments?(): Promise<AcpSessionSegment[]>;
  readExecution?(): Promise<ExecutionProjection>;
  readExecutionBlob?(ref: ExecutionBlobRef): Promise<Uint8Array>;
  receiveImage?(runId: string, image: AcpImageResult, assertActive: () => void): Promise<string>;
  htmlDocuments?: HtmlDocuments;
  /** Refine nonempty conversation history using the existing durable event sequence. */
  canReplaceUnpersistedSession?(segment: AcpSessionSegment, acceptedRunIds: readonly string[]): Promise<boolean>;
  /** Prepare current document scopes only for a new submission, never for an ACK lookup. */
  prepareDocuments?(input: AcpSendInput): Promise<AcpSendInput['documents']>;
  /** Host-only receipt identity, never exposed to the provider or timeline. */
  committedGlxTurn?(submissionId: string, runId: string, document: AcpSendInput['documents'][number]): void;
  update(change: (current: ConversationRecord) => ConversationPatch | null): Promise<ConversationRecord>;
  stopBuiltin(): Promise<void>;
  append(event: ExecutionEventInput): Promise<void>;
  flush(): Promise<void>;
  onSnapshot(snapshot: AcpHostSnapshot): void;
  openDocumentation(url: string): Promise<void>;
  artifactFacts(): AcpStructuredHandoff['artifacts'];
  createBinding(input: { agentId: import('../../../../shared/workbench/acp').AcpAgentId; segmentId: string; handoff: AcpStructuredHandoff; permission(): ExecutionPermissionMode;
    readHandoff(input: AcpHandoffReadInput): Promise<unknown>;
    pending(operations: string[]): void; linkRun(input: { runId: string; portId: string }): Promise<string> }): Promise<AcpDomainBinding>;
}

/** Adapts native ACP turns to the existing conversation and ordered execution event owners. */
export class AcpExecutionController {
  readonly host: AcpAgentHost;
  private turn?: Turn;
  private lastPage?: AcpPageEnd;
  private accepting = false;
  private authorityGeneration = 0;
  private submissions = new Map<string, { text: string; result: Promise<AcpDesktopResult> }>();
  private settlingTurn?: Promise<void>;
  private session?: AbortController;
  private permission: ExecutionPermissionMode = 'read-only';
  private unsettled: string[] = [];
  private disposed = false;
  private readonly handoffFacts: AcpHandoffFacts;

  constructor(private readonly options: AcpExecutionControllerOptions) {
    this.handoffFacts = new AcpHandoffFacts({ read: options.read, artifacts: options.artifactFacts,
      execution: options.readExecution, blob: options.readExecutionBlob });
    this.host = new AcpAgentHost({ cwd: options.cwd, runtimeDirectory: options.runtimeDirectory,
      onSwitchStarted: () => { ++this.authorityGeneration; },
      beforeSwitch: async () => { await this.settlingTurn; await options.stopBuiltin(); },
      createBinding: async ({ agentId, segmentId }) => options.createBinding({ agentId, segmentId, handoff: await this.handoff(),
        readHandoff: input => this.handoffFacts.read(input),
        permission: () => this.permission, pending: operations => { this.unsettled = operations; },
        linkRun: async ({ runId, portId }) => {
          const current = await options.update(record => ({ runIndex: { ...record.runIndex,
            externalRunIds: [...new Set([...record.runIndex.externalRunIds, runId])], externalPortIds: [...new Set([...record.runIndex.externalPortIds, portId])] } }));
          return current.conversationId;
        } }),
      readSegments: options.readSegments, onSegment: segment => this.recordSegment(segment),
      canReplaceUnpersistedSession: async segment => {
        const accepted = (await options.read()).runIndex.externalRunIds;
        if (!Array.isArray(accepted)) return false;
        return accepted.length === 0 || await options.canReplaceUnpersistedSession?.(segment, accepted) === true;
      },
      onEvent: event => this.onEvent(event),
    });
  }

  // The native peer can already be idle while the product is still receiving files or saving the reply.
  private desktopSnapshot(snapshot = this.host.snapshot): AcpHostSnapshot {
    return this.turn && snapshot.phase === 'ready' ? { ...snapshot, phase: 'prompting' } : snapshot;
  }

  async operate(input: AcpDesktopRequest): Promise<AcpDesktopResult> {
    if (this.disposed) throw new Error('ACP 会话已关闭');
    switch (input.action) {
      case 'documentation': {
        const agent = this.host.snapshot.agents.find(candidate => candidate.id === input.agentId);
        if (!agent) throw new Error('Agent 安装说明不可用');
        await this.options.openDocumentation(agent.documentationUrl); break;
      }
      case 'status': if (!this.host.snapshot.agents.length) await this.host.discover(); break;
      case 'discover': await this.host.discover(); break;
      case 'select':
        if (!input.fresh && this.host.retainSelection(input.agentId)) break;
        await this.host.selectAgent(input.agentId, { fresh: input.fresh });
        await this.settlingTurn;
        break;
      case 'install':
        if (this.accepting || this.turn) throw new Error('请等待当前任务处理结束后安装 Agent');
        await this.host.installAgent(input.agentId); await this.settlingTurn; break;
      case 'cancelSetup': await this.host.cancelSetup(input.agentId); break;
      case 'authenticate': await this.host.authenticate(input.methodId); break;
      case 'configure':
        if (this.accepting || this.turn) throw new Error('请等待当前任务处理结束后修改配置');
        await this.host.configure(input.values); break;
      case 'permission': this.host.respondPermission(input.id, input.optionId); break;
      case 'cancel':
        ++this.authorityGeneration;
        if (this.session) this.session.abort();
        else await this.host.cancel();
        await this.settlingTurn; break;
      case 'confirm': await this.submissions.get(input.submissionId)?.result.catch(() => undefined); break;
    }
    // A turn can finish and publish its ready state while the conversation is read.
    const conversation = await this.options.read();
    return { snapshot: this.desktopSnapshot(), conversation };
  }

  send(input: AcpSendInput): Promise<AcpDesktopResult> {
    input = structuredClone(input);
    const pending = this.submissions.get(input.submissionId);
    if (pending) return pending.text === input.text ? pending.result : Promise.reject(new Error('相同提交身份已绑定不同消息'));
    const result = this.acceptOrRecover(input);
    this.submissions.set(input.submissionId, { text: input.text, result });
    void result.finally(() => { if (this.submissions.get(input.submissionId)?.result === result) this.submissions.delete(input.submissionId); }).catch(() => undefined);
    return result;
  }

  private async acceptOrRecover(input: AcpSendInput): Promise<AcpDesktopResult> {
    if (this.disposed) throw new Error('ACP 会话已关闭');
    // A lost desktop ACK is a read of the original submission, even while its Agent is busy,
    // disconnected, or not yet selected after a product restart. Never require a new native turn.
    const current = await this.options.read();
    const previous = current.messages.find(message => message.messageId === input.submissionId);
    if (previous) {
      if (previous.role !== 'user' || previous.text !== input.text) throw new Error('相同提交身份已绑定不同消息');
      return { snapshot: this.desktopSnapshot(), conversation: current };
    }
    const snapshot = this.host.snapshot;
    if (this.disposed || snapshot.phase !== 'ready' || this.turn || this.accepting) throw new Error('所选 Agent 尚未就绪或上一条任务仍在处理中');
    const authority: SubmissionAuthority = { generation: this.authorityGeneration, segmentId: snapshot.segment?.id };
    // Reserve before the conversation owner's asynchronous CAS, so two different messages cannot
    // both be accepted into the same idle native session.
    this.accepting = true;
    try { return await this.accept(input, authority); }
    finally { this.accepting = false; }
  }

  private async accept(input: AcpSendInput, authority: SubmissionAuthority): Promise<AcpDesktopResult> {
    if (acpReadOnly(this.host.snapshot)) input = { ...input, permission: 'read-only' };
    const prepared = await this.options.prepareDocuments?.(input) ?? input.documents;
    const documents = input.permission === 'read-only' ? prepared.map(document => ({ ...document, writable: [] })) : prepared;
    this.assertUnacceptedAuthority(authority);
    const page = documents.length === 1 ? boundPage(this.options.htmlDocuments, this.options.cwd, documents[0].documentId) : undefined;
    const previousPage = this.lastPage?.generation === authority.generation ? this.lastPage : undefined;
    const currentPage = acpPagePrompt({ ...input, documents }, page, previousPage);
    let accepted = false;
    const registry = this.options.htmlDocuments?.registry;
    const turn: Turn = { runId: randomUUID(), taskId: input.submissionId, messages: new Map(), startedAt: Date.now(),
      protectedProject: documents.some(({ documentId }) => registry?.has(documentId) && registry.get(documentId).glx),
      generation: authority.generation, images: [] };
    const conversation = await this.options.update(current => {
      const previous = current.messages.find(message => message.messageId === input.submissionId);
      if (previous) {
        if (previous.role !== 'user' || previous.text !== input.text) throw new Error('相同提交身份已绑定不同消息');
        return null; // Confirm an accepted submission without replaying the native turn.
      }
      this.assertUnacceptedAuthority(authority);
      if (current.revision !== input.expectedRevision || current.inputDraft !== input.text || current.inputAttachments.length) throw new Error('会话草稿已有变化；新草稿已保留，请核对后重新发送');
      accepted = true;
      return { inputDraft: '', frozenContextRefs: current.frozenContextRefs.filter(ref => !isRegionLocation(ref)),
        title: current.title || input.text.slice(0, 30),
        messages: [...current.messages, { messageId: input.submissionId, role: 'user', text: input.text, createdAt: turn.startedAt, attachmentIds: [], runId: turn.runId }],
        runIndex: { ...current.runIndex, externalRunIds: [...current.runIndex.externalRunIds, turn.runId] } };
    });
    if (!accepted) return { snapshot: this.desktopSnapshot(), conversation };
    this.permission = input.permission; this.turn = turn; this.lastPage = undefined;
    if (!this.currentAuthority(authority)) return this.stopAcceptedBeforePrompt(turn);
    try { await this.emit(turn, 'state', 'run.state', { status: 'running', label: '原生 Agent 处理中', phase: 'waiting-response' }); }
    catch (error) { if (this.turn === turn) this.turn = undefined; throw error; }
    const htmlDocuments = input.permission !== 'read-only' ? this.options.htmlDocuments : undefined;
    if (htmlDocuments) {
      try { turn.html = await AcpHtmlEntry.begin(this.options.cwd, !documents.length && !input.fileContext?.references.length); }
      catch (error) {
        if (this.turn === turn) this.turn = undefined;
        await this.emit(turn, 'end', 'run.end', { status: 'failed', phase: 'ended',
          label: '准备原生网页监听失败，未交给原生 Agent', error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
        throw error;
      }
    }
    if (!this.currentAuthority(authority)) { turn.html?.close(); return this.stopAcceptedBeforePrompt(turn); }
    const documentPrompt = currentPage ? input.text + '\n\n' + currentPage.text
      : documents.length ? input.text + '\n\n果铃文档引用（当前版本与范围，调用领域工具前重新读取）：\n'
      + JSON.stringify(documents.map(({ documentId, epoch, revision, writable, selection, canvasPoint, glxSelection, htmlFocus, referenceId, displayLabel }) => ({
        documentId, epoch, revision, writable, selection, glxSelection,
        ...(htmlFocus && { htmlFocus: htmlReferenceFacts(htmlFocus) }),
        glxReference: glxFocusLabel({ documentId, referenceId, displayLabel }),
        canvasPoint: canvasPoint && canvasPoint.epoch === epoch && canvasPoint.revision === revision
          && (glxSelection?.pageId === canvasPoint.surfaceId || selection?.some(scope => scope.kind === 'course-surface' && scope.surfaceId === canvasPoint.surfaceId)) ? canvasPoint : undefined,
      }))) : input.text;
    const fileContext = currentPage?.duplicate ? '' : formatExecutionFileContext(input.fileContext);
    const prompt = documentPrompt + (fileContext ? '\n\n' + fileContext : '');
    const stopObservingSaves = htmlDocuments && turn.html?.excludeWorkbenchSaves(htmlDocuments);
    const segment = this.host.snapshot.segment;
    let workingCopy: ExecutionEventInput['data'] | undefined;
    // Preserve the original ACK and external run identity. The graph owns
    // cancellation, while the native host alone owns the session and receipts.
    const session = this.session = new AbortController();
    let started!: () => void;
    const dispatched = new Promise<void>(resolve => { started = resolve; });
    let published: Promise<void> | undefined;
    const publish = async (result: Awaited<ReturnType<typeof acpTurnOutcome>>) => {
      const active = () => this.turn === turn && this.authorityGeneration === turn.generation;
      if (result.status === 'cancelled' && active()) ++this.authorityGeneration;
      await Promise.all(turn.images);
      if (workingCopy) await this.emit(turn, 'glx-working-copy', 'document.commit', workingCopy);
      // Streamed text and tool receipts stay in the timeline on every outcome. Only a completed
      // turn can contribute an assistant history entry or cause a newly written HTML file to open.
      if (result.status === 'completed' && active()) {
        const text = [...turn.messages.values()].join('');
        if (text) await this.options.update(current => !active() || current.messages.some(message => message.messageId === `${turn.taskId}:reply`) ? null : ({
          messages: [...current.messages, { messageId: `${turn.taskId}:reply`, role: 'assistant', text, createdAt: Date.now(), attachmentIds: [], runId: turn.runId }] }));
        let entry = currentPage && documents[0].documentId;
        if (!workingCopy && active() && turn.html && htmlDocuments) {
          const receipt = await turn.html.receive(htmlDocuments, turn.runId, active);
          if (receipt && active()) await this.emit(turn, HTML_DRAFT_COMMIT_ITEM_ID, 'edit', receipt);
          if (receipt?.status === 'ready' && receipt.documentId) entry = receipt.documentId;
        }
        if (active() && entry) {
          const end = boundPage(this.options.htmlDocuments, this.options.cwd, entry);
          if (end) this.lastPage = { generation: turn.generation, path: end.path, source: end.source };
        }
      }
      const status = result.status === 'cancelled' || result.status === 'completed' && !active() ? 'stopped'
        : result.status === 'completed' && (workingCopy?.status === 'conflict' || workingCopy?.status === 'failed') ? 'partial' : result.status;
      const label = { stopped: '原生会话已停止', completed: '原生 Agent 本轮结束', failed: '原生 Agent 本轮失败',
        partial: '原生 Agent 已结束，工作副本未完全合并',
        unknown: '原生 Agent 本轮结果未知，未自动重发' }[status];
      if (status !== 'completed') {
        for (const [id, text] of turn.messages) if (text) await this.emit(turn, id, 'text', { status, label: label + '，以下为已收到的内容' }, 'append');
      }
      await this.emit(turn, 'end', 'run.end', { status, label, phase: 'ended', error: result.error, usage: result.usage,
        output: JSON.stringify({ nativeSessionId: segment?.nativeSessionId, protocolVersion: segment?.protocolVersion, ...result.receipt }) });
    };
    const run = async () => {
      const { UnifiedSessionRuntime } = await import('../../execution/LangGraphWorkflowHost.js');
      const runtime = new UnifiedSessionRuntime(this.options.runs ?? new ExecutionRunStore(
        path.join(this.options.runtimeDirectory ?? tmpdir(), 'acp-runs')));
      let outcome: Awaited<ReturnType<typeof acpTurnOutcome>> | undefined;
      await runtime.run({ checkpointOwnerRunId: turn.runId, threadId: turn.runId, signal: session.signal,
        entry: { route: 'acp-session' }, acpSession: async signal => {
          let stopping: Promise<unknown> | undefined;
          const stop = () => { stopping ??= this.host.cancel(); };
          signal.addEventListener('abort', stop, { once: true });
          try {
            const response = this.host.prompt(prompt, { taskId: turn.taskId, documents, fileContext: input.fileContext,
              ...(currentPage && page && previousPage?.path === page.path && previousPage.source !== page.source
                ? { pageBeforeChanges: previousPage.source } : {}),
              capabilityProfile: input.capabilityProfile, skills: input.skills }, (receipt, committedRunId) => {
              workingCopy = receipt;
              if (committedRunId && documents.length === 1 && documents[0].documentId === receipt.documentId)
                this.options.committedGlxTurn?.(turn.taskId, committedRunId, documents[0]);
            });
            started();
            outcome = await acpTurnOutcome(response);
            // Publish the native receipt from its owning node before the final checkpoint.
            await (published = publish(outcome));
          } finally {
            signal.removeEventListener('abort', stop);
            await stopping;
          }
          return turn.runId;
        } });
      if (outcome) return outcome;
      if (session.signal.aborted) return acpTurnOutcome(Promise.resolve({ stopReason: 'cancelled' }));
      throw new Error('原生会话尚未取得回执，未重新发送。');
    };
    this.settlingTurn = run().catch(error => acpTurnOutcome(Promise.reject(error))).then(async result => {
      await (published ?? publish(result));
    }).finally(async () => {
      started();
      if (this.session === session) this.session = undefined;
      stopObservingSaves?.(); turn.html?.close();
      try { await this.options.flush(); }
      finally {
        if (this.turn === turn) this.turn = undefined;
        this.options.onSnapshot(this.desktopSnapshot());
      }
    });
    await dispatched;
    void this.settlingTurn.catch(() => undefined); // Durable owner reports event-storage failures; never replay a native task.
    return { snapshot: this.desktopSnapshot(), conversation };
  }

  async dispose(): Promise<void> {
    this.disposed = true; ++this.authorityGeneration;
    this.lastPage = undefined;
    this.session?.abort();
    await this.settlingTurn;
    await this.host.dispose();
  }

  private currentAuthority(authority: SubmissionAuthority): boolean {
    const snapshot = this.host.snapshot;
    return !this.disposed && authority.generation === this.authorityGeneration
      && authority.segmentId === snapshot.segment?.id && snapshot.phase === 'ready';
  }

  private assertUnacceptedAuthority(authority: SubmissionAuthority): void {
    if (!this.currentAuthority(authority)) throw new Error('Agent 已被停止或切换，消息尚未接受；当前草稿已保留。');
  }

  private async stopAcceptedBeforePrompt(turn: Turn): Promise<AcpDesktopResult> {
    const settled = (async () => {
      try {
        await this.emit(turn, 'end', 'run.end', { status: 'stopped', phase: 'ended',
          label: '消息已接收，但在发送前 Agent 已停止或切换；未交给原生 Agent' });
        await this.options.flush();
      } finally { if (this.turn === turn) this.turn = undefined; this.options.onSnapshot(this.desktopSnapshot()); }
    })();
    this.settlingTurn = settled;
    await settled;
    const conversation = await this.options.read();
    return { snapshot: this.desktopSnapshot(), conversation };
  }

  private async handoff(): Promise<AcpStructuredHandoff> {
    const handoff = await this.handoffFacts.project();
    return { ...handoff, unsettledOperations: [...handoff.unsettledOperations,
      ...this.unsettled.map(value => `${value}（旧连接传输提示，须核对持久事实，旧 ticket 不可跨连接重放）`)] };
  }

  private async recordSegment(segment: AcpSessionSegment): Promise<void> {
    await this.options.append({ eventId: randomUUID(), conversationId: this.options.conversationId, runId: segment.id, taskId: segment.id,
      itemId: 'native-session', time: Date.now(), source: 'external-mcp', type: 'run.state', update: 'snapshot',
      data: { label: `${segment.agentId} 原生会话段${segment.endedAt ? '已结束' : '已连接'}`, status: segment.endedAt ? 'stopped' : 'ready',
        output: JSON.stringify({ kind: 'acp-session-segment', ...segment }) } });
  }

  private onEvent(event: AcpHostEvent): void {
    if (event.type === 'state' && event.snapshot) { this.options.onSnapshot(this.desktopSnapshot(event.snapshot)); return; }
    const turn = this.turn, update = event.update;
    if (!turn || !update || event.replay) return;
    const message = acpPublicMessage(turn.messages, update);
    if (message) {
      for (const content of message.blocks) {
        const image = acpImageResult(content);
        if (!image) continue;
        if (this.authorityGeneration !== turn.generation) return;
        const id = 'native-image:' + turn.images.length;
        // A reply is a candidate, never a request to run another provider or alter a document.
        turn.images.push(this.receiveImage(turn, id, image).catch(() => undefined));
      }
      if (message.changed) void this.emit(turn, message.id, 'text', { text: message.text, status: 'running' },
        message.replace ? 'snapshot' : 'append').catch(() => undefined);
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (typeof update.toolCallId !== 'string') return;
      turn.html?.observe(update.toolCallId, update);
      const first = update.sessionUpdate === 'tool_call';
      void this.emit(turn, `native:${update.toolCallId}`, 'tool', {
        ...(first ? { label: '原生工具', toolName: 'native.tool', status: 'running' } : {}),
        ...(!turn.protectedProject && typeof update.title === 'string' ? { label: `原生工具 · ${update.title}` } : {}),
        ...(typeof update.kind === 'string' ? { toolName: `native.${update.kind}` } : {}),
        ...(typeof update.status === 'string' ? { status: update.status === 'in_progress' ? 'running' : update.status } : {}),
        ...(!turn.protectedProject && Array.isArray(update.locations) && update.locations.length ? { output: JSON.stringify({ locations: update.locations }) } : {}),
      }).catch(() => undefined);
    }
  }

  private async receiveImage(turn: Turn, itemId: string, image: AcpImageResult): Promise<void> {
    let resource: string;
    try {
      if (!this.options.receiveImage) throw new Error('图片服务未连接');
      resource = await this.options.receiveImage(turn.runId, image, () => {
        if (this.turn !== turn || this.authorityGeneration !== turn.generation) throw new Error('原生 Agent 任务已停止');
      });
    } catch {
      if (this.authorityGeneration !== turn.generation) return;
      return this.emit(turn, itemId, 'image', { status: 'failed', label: '原生图片未接收',
        error: '请让 Agent 直接交回有效的 PNG、JPEG、WebP 原图或工作空间内的图片文件。没有重新生成。' });
    }
    await this.emit(turn, itemId, 'image', { status: 'ready', label: '原生 Agent 图片已加入工作空间图片成果',
      resourceIds: [resource], output: JSON.stringify({ resource, htmlSource: 'cw-result:' + encodeURIComponent(resource) }) });
  }

  private emit(turn: Turn, itemId: string, type: ExecutionEventInput['type'], data: ExecutionEventInput['data'], update: ExecutionEventInput['update'] = 'snapshot'): Promise<void> {
    return this.options.append({ eventId: randomUUID(), conversationId: this.options.conversationId, runId: turn.runId, taskId: turn.taskId,
      itemId, time: Date.now(), source: 'external-mcp', type, update, data });
  }
}
