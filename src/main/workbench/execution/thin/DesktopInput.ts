import { randomUUID } from 'node:crypto'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { containsTarget, readEditableTargetContent, readTarget } from '../../../../core/tools/ToolTargets'
import { ToolError } from '../../../../core/tools/ToolError'
import { htmlElementDetails } from '../../../../shared/html/htmlSourceEdits'
import type { ModelJsonObject, ModelProvider } from '../../../../shared/workbench/modelProvider'
import type { ExecutionRunRecord } from '../../../../shared/workbench/execution'
import { formatExecutionFileContext } from '../../../../shared/workbench/fileContext'
import type { ApprovalDecision } from '../../../../shared/workbench/executionPermission'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../../../shared/workbench/executionEvents'
import { advancementModeForAnswer, answerForModel, answerProblem, userQuestionInputSchema, userQuestionToolDefinition,
  userQuestionView, type UserAnswer, type UserQuestionView } from '../../../../shared/workbench/userQuestion'
import { prepareDirectHtml, pageImageReader } from '../directHtml'
import { hasTextAlternatives } from '../ordinaryReply'
import { textDeliveryBody } from '../executionOutcome'
import { imageContent, piModel, piUsage } from './GuolingStreamBridge'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { ThinRun } from './types'
import type { TurnJournal } from './TurnJournal'
import { installOfficeTools } from './DesktopOfficeTools'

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
  approval?: { id: string; resolve(decision: ApprovalDecision): void }
  selectionOnly = false
  singlePass = false
  private allowAll = false
  private handle?: string
  private original?: string

  constructor(private options: ThinExecutionEngineOptions, private log: TurnJournal, private signal: AbortSignal) {}

  async authorize(file: string, options: { outside?: boolean; preview?: string; native?: boolean; name?: string } = {}) {
    this.signal.throwIfAborted()
    const { input } = this.log.record
    if (input.permission === 'read-only') throw new Error('只读任务不能写入')
    if (input.permission === 'full' || !options.native && !options.outside && (input.permission !== 'ask' || this.allowAll)) return
    const id = randomUUID(), choice = pending<ApprovalDecision>(this.signal)
    this.approval = { id, resolve: choice.resolve }
    await this.log.event('run-state', 'run.state', { phase: 'user', status: 'waiting', label: '等待审批' })
    await this.log.event(id, 'tool', { status: 'approval', toolName: options.name ?? 'write', label: '等待审批',
      approval: { reason: options.outside ? 'outside-workspace' : 'ask', summary: options.native ? '运行本机 Python' : '写入文件或当前稿',
        documents: [file], preview: options.preview?.slice(0, 4000), ...(options.native && { kind: 'local-command', singleUse: true }) } })
    const decision = await choice.promise
    this.signal.throwIfAborted()
    await this.log.enter(this.log.node)
    if (decision === 'deny') throw new ToolError('user-denied', '用户拒绝了本次修改')
    if (!options.native && !options.outside) this.allowAll = decision === 'allow-all'
  }

  async decide(id: string, decision: ApprovalDecision) {
    const card = this.approval
    if (!card || id !== card.id) throw new Error('审批已失效')
    this.approval = undefined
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

  private async ask(raw: unknown, callId: string, compareText = false) {
    const question = userQuestionInputSchema.parse(raw), view = userQuestionView(question)
    if (compareText) view.compareText = true
    const { runId, tools } = this.log.record
    const id = tools.findLast(t => t.providerCallId === callId)!.callId
    const handles = question.currentDraft?.map(d => d.target) ?? []
    if (handles.length) view.currentDraft = await Promise.all(handles.map(async target => {
      const { documentId, epoch, revision, target: scope } = await this.options.gateway.prepareQuestionDraft(runId, target)
      return { documentId, epoch, revision, target: scope }
    }))
    const next = pending<UserAnswer>(this.signal)
    this.question = { id, view, handles, resolve: next.resolve }
    await this.log.event('run-state', 'run.state', { status: 'waiting', phase: 'user', label: '等待你的选择' })
    await this.log.event(id, 'tool', { status: 'waiting', toolName: 'ask_user', question: view, text: view.text })
    const answer = await next.promise
    this.signal.throwIfAborted()
    await this.log.enter(this.log.node)
    return answerForModel(view, answer)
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
      const scoped = doc.binding.kind !== 'file' || !ref.writable.some(t => t.kind === 'document') || doc.model.resources.glx
      const writable = scoped ? await Promise.all(ref.writable.map(async target => ({
        target, handle: await gateway.issueTarget(runId, ref.documentId, target, { observed: doc }),
      }))) : undefined
      const selection = await Promise.all((ref.selection ?? []).map(async target => ({
        target: await gateway.issueTarget(runId, ref.documentId, target, { readOnly: true, observed: doc }),
        content: readTarget(doc.model, target),
        writableTarget: writable?.some(w => containsTarget(w.target, target, doc.model))
          ? await gateway.issueTarget(runId, ref.documentId, target, { observed: doc }) : undefined,
      })))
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
    if (input.documents.length && !input.directOutput) {
      for (const name of this.selectionOnly ? ['text.replace', 'text.format', 'html.update', 'inspect', 'read', 'project.edit'] : ['inspect']) {
        const definition = await gateway.resolveRunTool(runId, name)
        if (!definition) continue
        const { description, schema, manual } = definition
        const parameters = structuredClone(schema)
        if (this.handle && Array.isArray(parameters.required)) parameters.required = parameters.required.filter(k => k !== 'target')
        this.tools.push({ name, label: manual.label, description, parameters, executionMode: 'sequential',
          execute: async (id, args) => {
            const data = { ...args as object, ...(output && this.handle && { target: this.handle }) }
            if (name !== 'inspect' && name !== 'read') await this.authorize(output?.documentId ?? '当前稿')
            const call = this.log.record.tools.findLast(t => t.providerCallId === id)!
            let receipt = await gateway.execute(runId, call.callId, { name, input: data })
            if (name === 'text.replace' && receipt.kind === 'error' && receipt.code === 'target-conflict'
              && typeof data.target === 'string' && 'content' in data) {
              const draft = await gateway.prepareQuestionDraft(runId, data.target).catch(() => undefined)
              if (draft) receipt = { ...receipt, message: `同一处文字有修改，已保留当前稿「${draft.content}」。未采用的建议「${data.content}」。` }
            }
            if (receipt.kind === 'document-operation' && 'revision' in receipt.result) {
              this.handle = receipt.currentText?.writableTarget ?? this.handle
              await this.log.commit({ ...receipt.result, path: this.log.record.documentPaths?.[receipt.result.documentId] ?? '' })
            }
            return { content: [{ type: 'text', text: JSON.stringify(receipt) }], details: { receipt }, isError: receipt.kind === 'error',
              terminate: !!output && receipt.kind === 'document-operation' && 'revision' in receipt.result
                && (args as { finish?: boolean }).finish === true }
          } })
      }
    }
  }

  async prepare(facts?: string, singlePass?: string, prior?: ExecutionRunRecord): Promise<ThinRun> {
    const { record } = this.log
    const { input, runId } = record
    const { conversationId, selection, inputContext, directOutput, brainExecutor } = input
    const base = { conversationId, runId, instruction: input.instruction, signal: this.signal }
    if (typeof directOutput === 'object') return { ...base, direct: directOutput }
    this.singlePass = singlePass !== undefined || !!input.studioProposal
    const card = input.fileContext?.officeCard
    const context = card ? '' : await this.selection()
    if (card) this.selectionOnly = true
    else await this.selectionTools()
    if ((card || input.fileContext?.references.length || record.delegatedBy && !this.selectionOnly)
      && !this.options.gateway.isFrozenReviewRun(runId))
      await installOfficeTools(this.options, this.log, this, this.signal)
    const question = userQuestionToolDefinition
    this.tools.push({ name: question.name, description: question.description, label: '询问用户',
      parameters: question.inputSchema, executionMode: 'sequential', execute: async (id, args) => ({
        content: [{ type: 'text', text: JSON.stringify(await this.ask(args, id)) }], details: {},
      }) })
    const instruction = singlePass ?? input.instruction
    const extra = [facts, prior?.remainingGoal?.join('\n'),
      input.contentOutput?.visibleContext && JSON.stringify(input.contentOutput.visibleContext),
      formatExecutionFileContext(input.fileContext)]
      .filter(Boolean).join('\n')
    // A frozen graph has isolated node inputs, not a root model request.
    const compiled = inputContext && this.options.initialCompiler && !singlePass && !input.workflow && !input.pendingStudioPlan
      ? await this.options.initialCompiler.compile({ input: { ...inputContext, instruction }, selection, tools: [],
        documents: input.documents.flatMap(d => d.revision === undefined ? [] : [{ ...d, revision: d.revision }]),
        ordinaryMaterials: true }, { signal: this.signal }) : undefined
    record.initialPayload = compiled?.manifest
    record.messages = compiled?.messages ?? [...input.context ?? [], { role: 'user', content: instruction }]
    record.initialMessageCount = record.messages.length
    record.initialUserMessageIndex = record.messages.length - 1
    const images = [], text: string[] = [], history: string[] = []
    const mainMessages: NonNullable<ThinRun['mainMessages']> = []
    const userParts = compiled?.messages.at(-1)?.content as ModelJsonObject[] | undefined
    for (const [index, message] of record.messages.entries()) {
      if (userParts && index === record.initialUserMessageIndex) continue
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
      record.messages.unshift({ role: 'system', content: [guide, extra, context].filter(Boolean).join('\n') })
      record.initialMessageCount++
      record.initialUserMessageIndex++
    }
    if (context) mainMessages.push({ role: 'user', content: context, timestamp: record.createdAt })
    const supplemental = [extra, ...text].filter(Boolean).join('\n')
    const turn: ThinRun = { ...base, instruction: userParts ? instruction : supplemental, images, userParts, context: supplemental,
      mainMessages, mainContext: history.length ? history.join('\n') + '\n' : undefined }
    if (brainExecutor?.kind === 'codex-cli' && !this.selectionOnly && !input.orchestration && !input.workflow && !input.pendingStudioPlan) {
      const entry = Object.values(record.documentPaths ?? {})[0]
      turn.direct = { action: entry ? 'edit' : 'create', to: entry ?? 'index.html' }
      turn.chooseEntry = !entry
      turn.authorEngine = brainExecutor?.kind === 'codex-cli' ? 'codex' : 'pi'
      turn.controlled = brainExecutor
      if (!entry) turn.workKey = 'workspace:' + input.workspaceRoot
    }
    return turn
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
          return this.log.commit({ ...result.result, path: record.documentPaths?.[result.result.documentId] ?? '' })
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

  async direct(provider: ModelProvider) {
    const { record } = this.log
    const { runId, input } = record
    const requestId = randomUUID()
    await this.log.enter('host_deliver')
    for await (const event of provider.stream({ selection: input.selection, requestId, tools: [], messages: [...record.messages] },
      { signal: this.signal })) {
      if (event.type === 'response.failed') throw new Error(event.failure.message)
      if (event.type !== 'response.completed') continue
      const text = textDeliveryBody(event.assistant)
      if (!text || event.toolCalls.length || event.finishReason !== 'stop') throw new Error('没有收到完整正文，未应用')
      this.signal.throwIfAborted()
      if (input.directOutput === 'html') {
        const page = await prepareDirectHtml(text, input.inputContext?.attachments ?? [], this.options.materials, pageImageReader(input))
        await this.authorize('未命名.html')
        const doc = await this.options.documents.createHtmlDraft(page.source, page.resources, runId, () => !this.signal.aborted)
        await this.log.commit({ ...doc, path: '' }, HTML_DRAFT_COMMIT_ITEM_ID)
        if (page.missing.length) record.remainingGoal = page.missing
        record.htmlDraftNotice = [page.pageReceipt, ...page.syntaxErrors ?? []].filter(Boolean).join('\n')
      } else if (input.directOutput === 'text' && this.handle && !hasTextAlternatives(text, this.original)) {
        await this.authorize(input.contentOutput!.documentId)
        await this.replaceText(this.handle, text)
      }
      record.status = record.remainingGoal?.length ? 'partial' : 'completed'
      return
    }
    throw new Error('未收到交付回执')
  }
}
