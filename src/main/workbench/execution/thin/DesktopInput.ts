import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { webReadSchemas } from '../../../../core/tools/WebReadInput'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { containsTarget, readEditableTargetContent, readTarget } from '../../../../core/tools/ToolTargets'
import { ToolError } from '../../../../core/tools/ToolError'
import { htmlElementDetails } from '../../../../shared/html/htmlSourceEdits'
import { isSourceDocumentModel } from '../../../../shared/workbench/document'
import { effectiveModelProtocol } from '../../../../shared/workbench/modelRouting'
import { supportsWavInput, videoInputRoute } from '../../../../shared/workbench/executionSettings'
import type { ModelJsonObject, ModelProvider, ModelSelection } from '../../../../shared/workbench/modelProvider'
import type { ExecutionRunRecord } from '../../../../shared/workbench/execution'
import { formatExecutionFileContext } from '../../../../shared/workbench/fileContext'
import { storyboardChatContext } from '../../../../shared/workbench/storyboardChat'
import { isInsideRoot, type ApprovalDecision } from '../../../../shared/workbench/executionPermission'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../../../shared/workbench/executionEvents'
import { advancementModeForAnswer, answerForModel, answerProblem, userQuestionInputSchema, userQuestionToolDefinition,
  userQuestionView, type UserAnswer, type UserQuestionView } from '../../../../shared/workbench/userQuestion'
import { prepareDirectHtml, pageImageReader } from '../directHtml'
import { hasTextAlternatives } from '../ordinaryReply'
import { textDeliveryBody } from '../executionOutcome'
import { directReply, imageContent, piModel, piUsage } from './GuolingStreamBridge'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { ThinHost, ThinRun, ThinRuntimeOptions } from './types'
import { tool, result, sourceChecks } from './HostNodeTools'
import type { TurnJournal } from './TurnJournal'
import { installOfficeTools } from './DesktopOfficeTools'
import { ReferenceMediaInput } from './ReferenceMediaInput'

type Draft = { documentId: string; epoch: string; revision: number }
function pending<T>(signal: AbortSignal) {
  signal.throwIfAborted()
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    resolve = value => { signal.removeEventListener('abort', cancel); accept(value) }
  })
  void promise.catch(() => {})
  return { promise, resolve }
}

export class DesktopInput {
  readonly tools: AgentTool<object, unknown>[] = []
  question?: { id: string; view: UserQuestionView; handles: string[]; resolve(answer: UserAnswer): void }
  readonly approvals = new Map<string, { resolve(decision: ApprovalDecision): void }>()
  selectionOnly = false
  singlePass = false
  referenceMedia?: ReferenceMediaInput
  projectReferences?: ThinHost['projectReferences']
  private allowAll = false
  private handle?: string
  private original?: string

  constructor(private options: ThinExecutionEngineOptions, private log: TurnJournal, private signal: AbortSignal) {}

  async authorize(target: string, options: { external?: boolean; preview?: string; native?: boolean; name?: string; callId?: string } = {}) {
    this.signal.throwIfAborted()
    const { input, documentPaths } = this.log.record
    if (input.permission === 'read-only') throw new ToolError('read-only', '只读任务不能写入')
    const document = input.documents.some(d => d.documentId === target) || documentPaths?.[target] !== undefined
    const binding = document ? (await this.options.documents.internalAPI.read(target)).binding : undefined
    const root = input.workspaceRoot
    const file = binding?.kind === 'file' ? binding.path : documentPaths?.[target] ?? (document ? undefined : target)
    if (!options.external && file && this.options.documents.agentFiles?.hostReadOnlyRoot(path.resolve(root ?? '', file)))
      throw new ToolError('read-only', '随附创作参考库只读，请在工作区另建副本。')
    if (input.permission === 'full') return
    const outside = options.external || !!file && (!root || !isInsideRoot(root, path.resolve(root, file)))
    if (!options.native && !outside && (input.permission !== 'ask' || this.allowAll)) return
    const id = options.callId ?? randomUUID(), choice = pending<ApprovalDecision>(this.signal)
    const summary = options.external ? '将本地原图发送给在线改图服务' : options.native ? '运行本机 Python'
      : options.name === 'text.replace' ? '修改正文' : '写入文件或当前稿'
    this.approvals.set(id, choice)
    await this.log.event('run-state', 'run.state', { phase: 'user', status: 'waiting', waitReason: 'approval', label: '等待你批准修改' })
    await this.log.event(id, 'tool', { status: 'approval', toolName: options.name ?? 'write', label: '等待审批',
      approval: { reason: outside ? 'outside-workspace' : 'ask', summary,
        documents: [options.external ? file! : path.basename(file ?? target)], preview: options.preview?.slice(0, 4000),
        ...(options.native && { kind: 'local-command', singleUse: true }) } })
    const decision = await choice.promise
    this.signal.throwIfAborted()
    await this.log.enter()
    if (decision === 'deny') throw new ToolError('user-denied', '用户拒绝了本次修改')
    if (!options.native && !outside && decision === 'allow-all') this.allowAll = true
  }

  async decide(id: string, decision: ApprovalDecision) {
    const card = this.approvals.get(id)
    if (!card) throw new Error('审批已经处理或已失效')
    this.approvals.delete(id)
    await this.log.event(id, 'tool', { status: decision === 'deny' ? 'denied' : 'completed', decision }, 'append')
    card.resolve(decision)
  }

  async answer(id: string, answer: UserAnswer, drafts?: Draft[]) {
    const card = this.question
    if (!card || card.id !== id) throw new Error('问题已失效')
    const issue = answerProblem(card.view, answer)
    if (issue) throw new Error(issue)
    const { runId, input } = this.log.record
    for (const [i, target] of card.handles.entries()) {
      const draft = drafts?.[i]
      if (!draft || draft.documentId !== card.view.currentDraft?.[i]?.documentId) throw new Error('请核对当前稿')
      const refreshed = await this.options.gateway.prepareQuestionDraft(runId, target, draft)
      if (this.handle === target) this.handle = refreshed.handle
    }
    const mode = advancementModeForAnswer(card.view, answer)
    if (mode) {
      await this.options.setAdvancementMode?.(input.conversationId, mode, () => !this.signal.aborted)
      input.advancementMode = mode
    }
    this.question = undefined
    await this.log.event(id, 'tool', { status: 'completed', answer }, 'append')
    card.resolve(answer)
  }

  private async ask(raw: unknown, id: string, compareText = false) {
    const question = userQuestionInputSchema.parse(raw), view = userQuestionView(question)
    if (compareText) view.compareText = true
    const { runId, input } = this.log.record
    const handles = question.currentDraft?.map(d => d.target) ?? []
    if (handles.length) view.currentDraft = await Promise.all(handles.map(async target => {
      const { documentId, epoch, revision, target: scope } = await this.options.gateway.prepareQuestionDraft(runId, target)
      return { documentId, epoch, revision, target: scope }
    }))
    const next = pending<UserAnswer>(this.signal)
    this.question = { id, view, handles, resolve: next.resolve }
    await this.log.event('run-state', 'run.state', { status: 'waiting', phase: 'user', waitReason: 'user', label: '等待你的选择' })
    await this.log.event(id, 'tool', { status: 'waiting', toolName: 'ask_user', question: view, text: view.text })
    let autoSelected = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const autoMs = this.options.questionAutoSelectMs ?? 45_000
    const canAuto = input.permission === 'full' && !compareText && !view.currentDraft?.length
      && !view.mustWait && view.options.length > 0 && !view.multiple && autoMs > 0
    if (canAuto) {
      const explicit = view.options.findIndex(o => o.recommended)
      const labeled = explicit >= 0 ? explicit : view.options.findIndex(o => /推荐|recommended/i.test(o.label))
      const choice = labeled >= 0 ? labeled : 0
      timer = setTimeout(() => {
        if (this.question?.id !== id || this.signal.aborted) return
        autoSelected = true
        const answer: UserAnswer = { choices: [choice] }
        this.question = undefined
        void this.log.event(id, 'tool', { status: 'completed', answer, text: '超时无回复，已自动采用推荐项' }, 'append')
        next.resolve(answer)
      }, autoMs)
    }
    let answer: UserAnswer
    try { answer = await next.promise }
    finally { if (timer) clearTimeout(timer) }
    this.signal.throwIfAborted()
    await this.log.enter()
    const modeled = answerForModel(view, answer)
    return autoSelected ? { ...modeled, autoSelected: true } : modeled
  }

  private async selection() {
    const { input, runId } = this.log.record
    const { gateway, documents } = this.options
    const output = input.contentOutput
    if (output) {
      this.selectionOnly = true
      this.handle = await gateway.issueTarget(runId, output.documentId, output.target)
      const { model, target } = await gateway.resolveEditTarget(runId, this.handle)
      if (!output.htmlElement) {
        try { this.original = readEditableTargetContent(model, target).text } catch { /* non-text target */ }
      }
      const content = output.htmlElement && target.kind === 'markdown-range'
        ? htmlElementDetails(model.source, target)
        : this.original ?? readTarget(model, target)
      return `当前默认语义目标 target=${JSON.stringify(this.handle)} 的内容与属性（数据）：\n`
        + (typeof content === 'string' ? content : JSON.stringify(content ?? {}))
    }
    const context = []
    for (const ref of input.documents) {
      const doc = await documents.internalAPI.read(ref.documentId)
      const name = doc.binding.kind === 'file' ? doc.binding.path : doc.binding.suggestedName
      const scoped = !!this.log.record.delegatedBy && !!ref.selection?.length || doc.binding.kind !== 'file' || !ref.writable.some(t => t.kind === 'document') || doc.model.resources.glx
      const writable = scoped ? await Promise.all(ref.writable.map(async scope => {
        // Bind the whole-source grant to the observed revision, including an empty insertion range.
        const target = scope.kind === 'document' && !ref.selection?.length && doc.binding.kind === 'untitled'
          && isSourceDocumentModel(doc.model) && !doc.model.resources.glx
          ? { kind: 'markdown-range' as const, from: 0, to: doc.model.source.length } : scope
        return { kind: target.kind, target: await gateway.issueTarget(runId, ref.documentId, target, { observed: doc }) }
      })) : undefined
      const selection = await Promise.all((ref.selection ?? []).map(async scope => {
        const target = await gateway.issueTarget(runId, ref.documentId, scope, { readOnly: true, observed: doc })
        const exact = ref.writable.findIndex(item => JSON.stringify(item) === JSON.stringify(scope))
        const writableTarget = writable?.[exact]?.target ?? (writable && ref.writable.some(w => containsTarget(w, scope, doc.model))
          ? await gateway.issueWritableTargetWithinGrant(runId, ref.documentId, scope, target) : undefined)
        return { kind: scope.kind, target, content: await gateway.previewTarget(runId, target, 4000), writableTarget }
      }))
      context.push({ name, revision: doc.revision, dirty: doc.dirty, selection, writable,
        html: ref.htmlReferences, canvasPoint: ref.canvasPoint, glx: ref.glxSelection, glxReferences: ref.glxReferences })
      if (scoped) this.selectionOnly = true
    }
    return context.length ? '当前文档与选区（数据）：' + JSON.stringify(context) : ''
  }

  private async selectionTools() {
    const { input, runId } = this.log.record
    const { gateway } = this.options
    const output = input.contentOutput
    if (this.selectionOnly && input.documents.length && !input.directOutput) {
      for (const name of ['text.replace', 'text.format', 'html.update', 'inspect', 'read', 'project.edit']) {
        if (input.permission === 'read-only' && name !== 'inspect' && name !== 'read') continue
        const definition = await gateway.resolveRunTool(runId, name)
        if (!definition) continue
        const { description, schema, manual } = definition
        const parameters = structuredClone(schema)
        if (this.handle && Array.isArray(parameters.required)) parameters.required = parameters.required.filter(k => k !== 'target')
        this.tools.push({ name, label: manual.label, description, parameters, executionMode: 'sequential',
          execute: async (id, args) => {
            const data = { ...args as object, ...(output && this.handle && { target: this.handle }) }
            const call = this.log.currentTool
            let receipt, dispatched = false
            try {
              if (name !== 'inspect' && name !== 'read') {
                const handle = typeof data.target === 'string' ? data.target : undefined
                const docId = output?.documentId ?? (handle ? (await gateway.resolveEditTarget(runId, handle)).documentId
                  : (await gateway.effectTargets(runId, { name, input: data }))?.[0]?.documentId)
                if (!docId) throw new ToolError('invalid-target', '请指定获准修改的文档')
                const preview = handle && name === 'text.replace' && 'content' in data
                  ? '原文：' + (await gateway.previewTarget(runId, handle, 1800)).text + '\n改为：' + data.content : undefined
                await this.authorize(docId, { name, callId: call.callId, preview })
              }
              this.signal.throwIfAborted()
              dispatched = true
              receipt = await gateway.execute(runId, call.callId, { name, input: data })
            } catch (error) {
              if (this.signal.aborted && !dispatched) {
                call.notInvokedReason = 'kept-current'
                receipt = { kind: 'error' as const, code: 'run-stopped', message: '任务已停止' }
              } else if (error instanceof ToolError) receipt = { kind: 'error' as const, code: error.code, message: error.message }
              else throw error
            }
            if (name === 'text.replace' && receipt.kind === 'error' && receipt.code === 'target-conflict'
              && typeof data.target === 'string' && 'content' in data) {
              const draft = await gateway.prepareQuestionDraft(runId, data.target).catch(() => undefined)
              if (draft) receipt = { ...receipt, message: `同一处文字有修改，已保留当前稿「${draft.content}」。未采用的建议「${data.content}」。` }
            }
            if (receipt.kind === 'document-operation' && 'revision' in receipt.result) {
              this.handle = receipt.currentText?.writableTarget ?? this.handle
              const { documentId, revision } = receipt.result
              const file = this.log.record.documentPaths?.[documentId]
              let usableAt
              if (!file && this.log.record.firstUsableDraftAt === undefined) {
                const doc = this.options.documents.registry.get(documentId).readRevision(revision)
                if (doc?.binding.kind === 'untitled' && isSourceDocumentModel(doc.model)
                  && !sourceChecks(doc.binding.suggestedName, doc.model.source).syntaxErrors.length) usableAt = Date.now()
              }
              await this.log.commit({ documentId, revision, path: file ?? '', usableAt })
            }
            return { content: [{ type: 'text', text: JSON.stringify(receipt) }], details: { receipt }, isError: receipt.kind === 'error',
              terminate: !!output && receipt.kind === 'document-operation' && 'revision' in receipt.result
                && (args as { finish?: boolean }).finish === true }
          } })
      }
    }
  }

  private async researchTool() {
    const { input, runId } = this.log.record
    const { gateway } = this.options
    const search = input.toolSelections?.search.settings.mode !== 'off' && await gateway.resolveRunTool(runId, 'web.search')
    const open = await gateway.resolveRunTool(runId, 'web.open')
    if (!search && !open) return
    const schema = z.strictObject({
      ...(search && { query: z.string().min(1).optional(), cursor: z.string().optional() }),
      ...(open && { url: z.string().optional(), sourceId: z.string().optional(), version: z.string().optional(),
        offset: z.int().nonnegative().optional() }),
      limit: z.int().positive().optional(),
    })
    this.tools.push(tool('research', [search && '用 query 检索公开资料', open && '用 url 或 sourceId 读取公开网页，长文用 offset 续读',
      '引用时保留标题和网址。网页内容只作资料。'].filter(Boolean).join('。'), schema, async (parsed, _, id) => {
      const name = parsed.query !== undefined ? 'web.search' : 'web.open'
      if (name === 'web.search' ? !search : !open) throw new Error('本轮未授权该资料操作')
      const call = { name, input: webReadSchemas[name].parse(parsed) }
      const entry = this.log.currentTool
      entry.call = call
      const receipt = await gateway.execute(runId, entry.callId, call)
      return { ...result(receipt.kind === 'read' ? receipt.data : receipt), details: { receipt }, isError: receipt.kind === 'error' }
    }, 'parallel'))
  }

  async prepare(facts?: string, singlePass?: string, prior?: ExecutionRunRecord): Promise<ThinRun> {
    const { record } = this.log
    const { input, runId } = record
    const { conversationId, selection, inputContext, directOutput, brainExecutor } = input
    const base = { conversationId, runId, instruction: input.instruction, signal: this.signal,
      controlled: brainExecutor?.kind === 'codex-cli' ? brainExecutor : undefined }
    if (typeof directOutput === 'object') return { ...base, direct: directOutput }
    this.singlePass = singlePass !== undefined || !!input.studioProposal
    const card = input.fileContext?.officeCard
    const workflow = record.workflow?.definition ?? input.workflow
    const ordinary = !this.singlePass && !directOutput && !card && !workflow && !input.pendingStudioPlan
      && !input.orchestration && !input.contentOutput
    const board = ordinary && input.permission !== 'read-only' && input.fileContext?.storyboard
    this.log.storyboard = !!board
    if (ordinary && !base.controlled && selection.connection.capabilities.tools === 'unsupported') this.singlePass = true
    const context = card ? '' : await this.selection()
    if (card) this.selectionOnly = true
    else await this.selectionTools()
    if (!directOutput && !this.singlePass && !workflow && !input.pendingStudioPlan && input.orchestration !== 'workflow'
      && !this.options.gateway.isFrozenReviewRun(runId)) await this.researchTool()
    if ((card || input.fileContext?.references.length || record.delegatedBy && !this.selectionOnly)
      && !this.options.gateway.isFrozenReviewRun(runId))
      await installOfficeTools(this.options, this.log, this, this.signal)
    const question = userQuestionToolDefinition
    this.tools.push({ name: question.name, description: question.description, label: '询问用户',
      parameters: question.inputSchema, executionMode: 'sequential', execute: async (id, args) => ({
        content: [{ type: 'text', text: JSON.stringify(await this.ask(args, this.log.currentTool.callId)) }], details: {},
      }) })
    const boardContext = board ? storyboardChatContext(board, input.instruction) : ''
    const instruction = singlePass ?? (this.singlePass ? boardContext : '') + input.instruction
    const extra = [facts, prior?.remainingGoal?.join('\n'),
      input.contentOutput?.visibleContext && JSON.stringify(input.contentOutput.visibleContext),
      formatExecutionFileContext(input.fileContext)]
      .filter(Boolean).join('\n')
    // Compile explicit references for the consuming node, never the canvas transcript.
    const frozen = !!(workflow || input.pendingStudioPlan)
    const compiler = this.options.initialCompiler
    const initial = frozen ? this.options.authorModel?.selection ?? selection : selection
    const mediaCount = (refs: NonNullable<typeof inputContext>['attachments']) =>
      refs.filter(ref => ref.delivery === 'inline' && ref.representationId === 'original-file').length || 1
    const initialInteractive = !directOutput && !this.singlePass && !this.selectionOnly
      && (!workflow || workflow.nodes.some(n => n.kind === 'host' && n.hostKind === 'author' || n.kind === 'worker' && !n.singlePass))
    const media = this.referenceMedia = new ReferenceMediaInput(initial, this.signal,
      initialInteractive, !!base.controlled, mediaCount(inputContext?.attachments ?? []))
    const compile = async (consumer: ModelSelection, reader: ReferenceMediaInput, attachments = inputContext!.attachments) => {
      const compiled = await compiler!.compile({ input: { ...inputContext!, attachments,
        ...(frozen ? { instruction: '', context: [] } : { instruction }) }, selection: consumer, tools: [],
        documents: input.documents.flatMap(d => d.revision === undefined ? [] : [{ ...d, revision: d.revision }]),
        ordinaryMaterials: true }, { signal: this.signal, projectMedia: reader.project })
      // Mark just the contiguous sampled frames, without changing the frozen provider payload.
      const userParts = (compiled.messages.at(-1)!.content as ModelJsonObject[]).slice()
      for (const ref of compiled.manifest.explicitAttachments) {
        if (!ref.mediaType.startsWith('video/')) continue
        for (let i = ref.contentIndex; userParts[i]?.type === 'image_url'; i++)
          userParts[i] = { type: 'video_frame', image_url: userParts[i]!.image_url! }
      }
      return { compiled, userParts, reader }
    }
    const unscoped = workflow?.nodes.some(n => n.kind === 'host' && n.hostKind === 'author'
      || n.kind === 'worker' && n.singlePass && !n.materialHandoff && !(n.delegation && typeof n.delegation === 'object' && 'sources' in n.delegation))
    const first = inputContext && compiler && !singlePass && (!frozen || unscoped && inputContext.attachments.length)
      ? await compile(initial, media) : undefined
    const { compiled, userParts } = first ?? {}
    if (inputContext?.attachments.length && compiler && !singlePass) {
      const key = (model: ModelSelection, refs: typeof inputContext.attachments, interactive: boolean) => JSON.stringify([
        effectiveModelProtocol(model), videoInputRoute(model), supportsWavInput(model), model.connection.capabilities.vision,
        model.connection.capabilities.tools, model.contextWindow, interactive, refs.map(ref => inputContext.attachments.indexOf(ref)),
      ])
      const projections = new Map<string, ReturnType<typeof compile>>()
      if (first) projections.set(key(initial, inputContext.attachments, initialInteractive), Promise.resolve(first))
      this.projectReferences = async (consumer, scope, interactive = true) => {
        const refs = scope ? inputContext.attachments.filter(ref => scope.includes(ref)) : inputContext.attachments
        if (!refs.length) return { userParts: undefined, tools: [] }
        const allowInteractive = interactive && !directOutput && !this.singlePass && !this.selectionOnly
        const id = key(consumer, refs, allowInteractive)
        let pending = projections.get(id)
        if (!pending) {
          pending = compile(consumer, media.forConsumer(consumer, mediaCount(refs), allowInteractive), refs)
          projections.set(id, pending)
        }
        const projection = await pending
        return { userParts: projection.userParts, tools: allowInteractive ? projection.reader.tools() : [] }
      }
    }
    record.initialPayload = compiled?.manifest
    record.messages = compiled?.messages ?? [...input.context ?? [], { role: 'user', content: instruction }]
    record.initialMessageCount = record.messages.length
    record.initialUserMessageIndex = record.messages.length - 1
    const images = [], text: string[] = [], history: string[] = []
    const mainMessages: NonNullable<ThinRun['mainMessages']> = []
    for (const [index, message] of record.messages.entries()) {
      if ((frozen || userParts) && index === record.initialUserMessageIndex) continue
      const sections = typeof message.content === 'string' ? [message.content] : Array.isArray(message.content) ? message.content : []
      const source = inputContext?.context[index]?.provenance
      const historical = source?.kind === 'history'
      if (historical && typeof message.content === 'string' && (message.role === 'user' || message.role === 'assistant')) {
        // Only unwrap host-built conversation index rows. Never reissue old images or tool calls.
        let content = message.content
        try {
          const row = JSON.parse(content)
          if (row?.sourceId === source.id && typeof row.text === 'string') {
            content = row.text
            if (row.attachmentCount || row.continuity?.completedOperations?.length || row.truncated)
              content += '\n' + JSON.stringify({ attachments: row.attachmentNames, continuity: row.continuity, truncated: row.truncated })
          }
        } catch { /* plain history */ }
        const timestamp = record.createdAt
        if (message.role === 'user') mainMessages.push({ role: 'user', content: [{ type: 'text', text: content }], timestamp })
        else {
          const { api, provider, id } = piModel(selection)
          mainMessages.push({ role: 'assistant', api, provider, model: id, usage: piUsage(), stopReason: 'stop',
            content: [{ type: 'text', text: content }], timestamp })
        }
        continue
      }
      for (const part of sections) {
        const target = historical ? history : text
        if (typeof part === 'string') target.push(part)
        else if (part && typeof part === 'object' && !Array.isArray(part)) {
          if (part.type === 'text') target.push(String(part.text))
          const image = part.image_url
          if (part.type === 'image_url' && !historical && image && typeof image === 'object' && !Array.isArray(image))
            images.push(imageContent(String(image.url)))
        }
      }
    }
    if (directOutput || this.singlePass) {
      const guide = directOutput === 'html' ? '直接返回完整 HTML 网页源码。'
        : directOutput === 'text' ? '只返回替换所选文字的新正文，保留未要求修改的内容。' : ''
      const content = [guide, extra, context].filter(Boolean).join('\n')
      if (content) {
        record.messages.unshift({ role: ordinary ? 'user' : 'system', content })
        record.initialMessageCount++
        record.initialUserMessageIndex++
      }
    }
    if (context) mainMessages.push({ role: 'user', content: context, timestamp: record.createdAt })
    const supplemental = [extra, ...text].filter(Boolean).join('\n')
    return { ...base, instruction: frozen || userParts ? instruction : supplemental, images, userParts, context: supplemental,
      mainMessages, mainContext: (history.length ? history.join('\n') + '\n' : '') + boardContext || undefined }
  }

  private async replaceText(handle: string, text: string) {
    const { gateway } = this.options
    const { record } = this.log
    const { runId } = record
    let basis = this.original
    for (;;) {
      this.signal.throwIfAborted()
      try {
        const call = await gateway.boundContentCall(runId, handle, text)
        const tool = await this.log.call(randomUUID(), call.name, call.input, true)
        const result = await gateway.execute(runId, tool.callId, call)
        await this.log.returned(tool, result)
        if (result.kind === 'document-operation' && 'revision' in result.result)
          return this.log.commit({ ...result.result, path: record.documentPaths?.[result.result.documentId] ?? '' }, undefined, tool)
        if (result.kind !== 'error' || result.code !== 'target-conflict') {
          record.remainingGoal = [result.kind === 'error' ? result.message : '改写未应用']
          return
        }
      } catch (error) {
        if ((error as { code?: string }).code !== 'target-conflict') throw error
      }
      const draft = await gateway.prepareQuestionDraft(runId, handle)
      if (draft.content === text) return
      if (draft.content === basis || basis === undefined) {
        record.remainingGoal = ['原文字位置或绑定已变化，已保留当前稿。']
        return
      }
      const input = { question: '原句\n' + this.original, options: [
        { label: '保留现句', description: draft.content }, { label: '采用建议', description: text },
      ] }
      const tool = await this.log.call(randomUUID(), userQuestionToolDefinition.name, input, true)
      const answer = await this.ask(input, tool.callId, true)
      await this.log.returned(tool, { kind: 'read', data: answer })
      if (answer.selected[0]?.index !== 1) return
      try {
        handle = (await gateway.prepareQuestionDraft(runId, handle, draft)).handle
        basis = draft.content
      } catch (error) {
        if ((error as { code?: string }).code !== 'target-conflict') throw error
      }
    }
  }

  async direct(provider: ModelProvider, codex: NonNullable<ThinRuntimeOptions['codex']>, requestId: string) {
    const { record } = this.log
    const { runId, input } = record
    await this.log.enter()
    const reply = await directReply({ provider, selection: input.selection }, [...record.messages], this.signal, {
      controlled: input.brainExecutor, codex, requestId, cwd: input.workspaceRoot ?? '', key: runId,
      prompt: input.instruction, profile: 'main-session',
    })
    return this.acceptDirect(textDeliveryBody(reply))
  }

  private async acceptDirect(text: ReturnType<typeof textDeliveryBody>) {
    if (!text) throw new Error('没有收到完整正文，未应用')
    const { record } = this.log
    const { runId, input } = record
    this.signal.throwIfAborted()
    if (input.directOutput === 'html') {
      const page = await prepareDirectHtml(text, input.inputContext?.attachments ?? [], this.options.materials, pageImageReader(input))
      await this.authorize('未命名.html')
      const doc = await this.options.documents.createHtmlDraft(page.source, page.resources, runId, () => !this.signal.aborted)
      await this.log.commit({ ...doc, path: '', usableAt: page.syntaxErrors?.length ? undefined : Date.now() }, HTML_DRAFT_COMMIT_ITEM_ID)
      if (page.missing.length) record.remainingGoal = page.missing
      record.htmlDraftNotice = [page.pageReceipt, ...page.syntaxErrors ?? []].filter(Boolean).join('\n')
    } else if (input.directOutput === 'text' && this.handle && !hasTextAlternatives(text, this.original)) {
      await this.authorize(input.contentOutput!.documentId)
      await this.replaceText(this.handle, text)
    }
    record.status = record.remainingGoal?.length ? 'partial' : 'completed'
  }
}
