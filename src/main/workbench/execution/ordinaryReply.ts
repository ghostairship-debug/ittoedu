import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { AttachmentReader } from '../../../shared/workbench/attachments'
import { primaryHtmlReply } from '../../../shared/html/htmlReplyCandidates'
import { recordedPermissionMode } from '../../../shared/workbench/executionPermission'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import { committedFact, currentSave, saveFact, serviceToolOutcome } from '../../../core/tools/modelToolResult'

const inQuotation = (prefix: string) => /(?:“[^”\n]*|‘[^’\n]*|「[^」\n]*|『[^』\n]*)$/u.test(prefix)
  || (prefix.match(/"/g)?.length ?? 0) % 2 === 1

const quotedCopy = /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)/gu

// A mode directive applies to the run, including files without a bound
// document. “只读取…” names a read step and “用只读模式展示” describes the page.
const readOnlyDirective = /^(?:只读(?=$|[\s：:])|read[- ]only(?=$|[：:]))/i

// Only an explicit hold on editing applies to every local tool. A constraint
// on a field, an example in quotes or a hold on saving alone does not.
export function editRestriction(instruction: string): 'run' | 'source' | undefined {
  const copy = instruction.replace(quotedCopy, '""')
  for (const [, deferred] of copy.matchAll(/等我确认(?:后)?\s*再\s*([^，。；！？,;!?\n]+)/gu)) {
    if (/^(?:改|修|应用|写回)/.test(deferred) || !persistence.test(deferred) && requestedObject(deferred) === 'work') return 'run'
  }
  let source = false
  for (const part of copy.split(/[，。；！？,;!?\n]/u)) {
    const step = part.trim().replace(/^请\s*/, '')
    if (readOnlyDirective.test(step) || /之?前\s*先问我/.test(step) && !persistence.test(step)) return 'run'
    if (draftRestriction(step, 'local')) source = true
  }
  return source ? 'source' : undefined
}

const discussionOnly = /(?:^|[，。；！,;!\s])(?:请)?(?:只|仅)(?:需|要|想)?(?:讨论|解释|讲解|举例|给(?:我)?建议)|\b(?:only|just) (?:discuss|explain)\b/i

/** A discussion can withhold an edit, never grant one. Both the inline
 * button and the ordinary composer use the user's unmodified instruction. */
export function textDiscussion(instruction: string) {
  return !!editRestriction(instruction) || discussionOnly.test(instruction)
}

// Classify the object of a request, not the subject of its explanation.
// A work can be named by its purpose (e.g. a clickable map), without naming
// its format. A request for a listing alone has no editor destination.
type Output = 'work' | 'edit' | 'listing' | 'discussion' | 'save' | 'continue' | 'unspecified'
const draftAction = /(?:另(?:外)?)?(?:落稿|建稿|出稿|交稿)(?![好过成出]?的)/
const listing = /源?代码|源码|\b(?:source|code)\b/i
const page = /网页|页面|草稿|工作稿|网站|\b(?:web\s*page|website|app|game)\b/i
const otherTarget = /另[一个份张]|其他|其它|别的|副本|附件|参考文件|\.(?:html?|txt|md)\b|\b(?:another|other|copy of)\b/i
const replyChannel = /发(?:给)?我|给我发|(?:贴|放|写|发|附|展示|显示)(?:出|上|在|到|进)?(?:这条|本次)?(?:回复|回信|回答|聊天|对话|消息)|(?:在|通过|用)(?:这条|本次)?(?:回复|回信|回答|聊天|对话|消息)|\b(?:send|return|show) (?:me|the)\b/i
const replyBody = /完整的?\s*(?:html|源码|代码)|(?:html|源码|代码)\s*全文/i
const sendBody = /回复|返回|贴出|发来|给我|附上|提供/
const pageEvent = /(?:点击?|按下|提交|触发|输入|加载|刷新|访问|报名|登录).*(?:后|时)\s*$/
const persistence = /^(?:保存|另存|存盘|写盘|落盘|(?:写入?|写回|存)(?:到|在)?(?:本地|硬盘|磁盘|文件))/
const prohibitedAction = /(?:不要|不需要|不能|不许|不准|不得|不用|不必|无需|禁止|勿|别(?!的)|不)\s*(?:再|直接|自动|帮我|给我|对)?\s*/g

/** A whole-source edit reaches every part of the draft. Keep a negative
 * action even if its object is fronted, qualified or implicit. Only a
 * clear constraint on the rest of the work can accompany a local edit. */
function draftRestriction(step: string, edit: 'whole' | 'local' = 'whole') {
  if (edit === 'whole') {
    if (/只读(?!取)|\b(?:do not|don't|never) (?:edit|change|modify|update|replace|touch|overwrite)\b/i.test(step)) return true
    if (/^(?:保持|保留).*(?:原样|不变)|(?:当前|原稿|原文|现有).*保持原样/.test(step) && !/其[他它]|其余/.test(step)) return true
  }
  for (const veto of step.matchAll(prohibitedAction)) {
    const before = step.slice(0, veto.index)
    const action = step.slice(veto.index + veto[0].length)
    // Only a condition *preceding* the prohibition can make it an event
    // handler. The object of a veto can itself describe a page interaction.
    if (pageEvent.test(before) || persistence.test(action) && !/[或和及、与并]/.test(action)) continue
    if (/^(?:其[他它]|其余|剩下|别的)/.test(before) || /^(?:改动?|修改|更改|调整|替换|动)(?:其[他它]|其余|剩下|别的)/.test(action)) continue
    if (edit === 'local') {
      // A negated list can include both saving and editing. Withhold local
      // tools only when the prohibition covers the draft itself.
      if (veto[0] === '不' && before && !before.endsWith('先')) continue
      if (action.split(/[或和及、与并]/).some(part =>
        /^(?:改动?|修改|替换|写回|应用)(?:原文|原稿|选区|当前(?:网页|页面|文档|稿)(?:的?内容)?)?$/.test(part.trim()))) return true
      continue
    }
    if (/^(?:不要|禁止|勿|别|不许|不准|不得)/.test(veto[0])
      || /改|替换|调整|更新|编辑|覆盖|写回|写入|应用|动|变|操作|碰|影响/.test(action)) return true
  }
  return false
}

// Parse the object and complement separately. In a 把/将 construction the
// object precedes the verb. A following deliverable can govern the whole
// phrase, in which case the change merely describes that deliverable.
function changeRequest(step: string) {
  const action = step.replace(/^(?:(?:只|仅|直接|先|帮我|在(?:当前|这个|这份)(?:网页|页面|草稿|文档)上?)\s*)+/, '')
  const change = /^(?:[把将](.+?)(?:改[为成到]|换[为成]|调[为至到]|替换为|更新为)|(?:修改|更改|替换|调整|更新|编辑|改写|改动?)|(?:please )?(?:only )?(?:change|edit|update|replace)\b)\s*(.*)$/i.exec(action)
  if (change) return { target: (change[1] ?? change[2]).trim(), complement: change[2].trim() }
}

// An unsolicited whole-page replacement is much broader than local editing.
// The implicit shortcut only accepts a self-contained value: a quoted string
// (masked above the clause parser), one word or a quantity with a unit.
// A longer instruction still has its page and the normal editing tools.
const words = new Intl.Segmenter('zh', { granularity: 'word' })
function replacementValue(value: string) {
  if (value === '""') return true
  const rest = value.replace(/^[+-]?(?:\d+(?:\.\d+)?|[零〇一二三四五六七八九十百千万两]+)\s*/u, '')
  if (!rest || rest === '%') return true
  const first = words.segment(rest)[Symbol.iterator]().next().value
  return first?.isWordLike && first.segment === rest
}

function requestedObject(step: string): Output {
  const predicate = step.replace(/[把将].+?(?=(?:做|制作|写)成)/, '')
  const create = /(?:制作|做|设计|开发|实现|创建|新建|建|生成|写|编一?个|交付|出一|来一)(?![好过成出]?的)|\b(?:make|build|create|design|write|develop)\b/i.exec(predicate)
    ?? /给我|提供|\bgive me\b/i.exec(predicate)
  const head = predicate.slice(0, create?.index)
  const object = create ? predicate.slice(create.index + create[0].length).trim() : predicate
  const sample = /示例|例子|\b(?:sample|example)\b/i
  const explains = /讲解|解释|讲一?讲|举例|讨论|分析|(?<!的)说明|为什么|为何|什么原因|原因是什么|(?<!无论|不论|不管)(?:如何|怎样|怎么)|(?:想|希望|要|需)(?:要)?(?:了解|知道|理解|明白|弄懂|弄明白|弄清楚?|学习)|\b(?:explain|discuss|how|why)\b/i
  // The first governing action owns the following object. An attachment,
  // quotation or teaching example is not a second creation request.
  if (/(?:附(?!件)|贴出|配个)/.test(head)) return 'unspecified'
  if (explains.test(head) || create && /给我|提供|give me/i.test(create[0]) && explains.test(object)) return 'discussion'
  if (/另存|保存为|存到|导出|\bsave as\b/i.test(step)) return 'save'
  const change = changeRequest(step)
  if (change) {
    const { target, complement } = change
    if (listing.test(complement) || /html|回复|回信|回答|聊天|发给|给我|提供|\b(?:send|return|show)\b/i.test(complement)) return 'listing'
    if (!target || !complement || sample.test(complement) || explains.test(complement)
      || /的(?:完整)?(?:网页|页面|版本)|是否|还是|或者|吗$/.test(complement)
      || otherTarget.test(target) || /回复|回信|回答|示例|例子/.test(target)) return 'discussion'
    return 'edit'
  }
  if (draftAction.test(predicate)) return 'work'
  if (!create) {
    if (/(?:继续|接着|\bcontinue\b)/i.test(predicate)) return 'continue'
    // A noun phrase can be the brief. Only its governing action can make it
    // a reference: “读一个网页” vs “一个断网可用的网页”.
    const request = /(?:需要|想要|我要)/.exec(object)
    const item = object.search(/一[个张份页]/)
    const action = request && item > request.index ? object.slice(0, item) : object
    if (sample.test(object) || /(?:读|看|查|根据|按照|参考|用)/.test(action)) return 'unspecified'
    if (listing.test(object)) return 'listing'
    return page.test(object) && (request || item >= 0 || /(?:可点击|互动)/.test(object)) ? 'work' : 'unspecified'
  }
  const example = object.search(sample)
  const work = object.search(page)
  if (example >= 0 && (work < 0 || example < work && !/含|带/.test(object.slice(0, example)))) return 'discussion'
  const code = object.search(listing)
  if (code >= 0 && (work < 0 || code > work || !/含|带/.test(object.slice(0, code)))) return 'listing'
  if (/(?:给我|提供|give me)/i.test(create[0]) && work < 0 && /html/i.test(object)) return 'listing'
  // In "做一页说明…的网页" the explanation is content of the work.
  if (work >= 0 || /html/i.test(object)) return 'work'
  if (explains.test(object)) return 'discussion'
  return /(?:制作|做|设计|开发|实现|创建|新建|生成|编|交付|make|build|create|design|develop)/i.test(create[0])
    || /(?:一[个份张页]|能|可|互动)/.test(object) ? 'work' : 'unspecified'
}

function requestedOutput(instruction: string, names: readonly string[], bound = false): 'work' | 'replace' | 'chat' | 'continue' {
  // Mask filenames and quoted copy before separating actions. Protecting a
  // source does not prohibit a new work. Prohibiting save still allows a draft.
  let delivery = instruction.replace(quotedCopy, '""').toLowerCase()
  for (const name of names) if (path.extname(name)) delivery = delivery.replaceAll(name.toLowerCase(), '""')
  // A restriction can precede a placement verb (仅贴到回复中) or follow
  // the channel (在回复中即可).
  const chatOnly = [
    /(?<!不|别|不要)(?:仅|只)(?:需|要|限|能)?(?:在|用|通过|(?:[放留贴发写附]|保留|展示|显示)[在到])(?:当前|本次|这条)?(?:聊天|对话|回复|回答|消息)/,
    /(?:在|到)(?:当前|本次|这条)?(?:聊天|对话|回复|回答|消息)(?:里|中|内)?(?:即可|就(?:好|行|够|可以))了?(?=$|[，。；！？,;!?\s])/,
    /\b(?:(?:only|just) in (?:the )?chat|in (?:the )?chat only|chat[- ]only)\b/i,
  ]
  if (chatOnly.some(restriction => restriction.test(delivery))) return 'chat'
  if (bound && /[?？]/.test(delivery)) return 'chat'
  // A question can start an action or follow a preliminary step (读完后能否…).
  // Keep the action's own negation and the rest of the question intact.
  const request = (text: string) => text.trim().replace(/(^|后)\s*(?:(?:请问?|(?:你|您)?(?:能不能|可不可以|[能可]否|可以|能)|帮我)\s*)+/gu, '$1')
  const negated = /(?:^|后|但(?:是)?|并且?|同时)\s*(?:请)?(?:先)?(?:别|不(?:要|用|必|需要)?|无需|禁止|勿)\s*(?:自动|直接|再)?\s*(.+)/
  // These verbs name the draft itself. Use the same action for a request
  // and a veto, independently of whether the user also asks for code.
  const intoEditor = /^(?:[把将].+?)?(?:放|贴|写|插)(?:进|入|到|在)\s*(?:当前)?编辑器(?:里|中|内)?(?:了|吧)?$/
  function targetsDraft(action: string) {
    // Opening the page itself is a delivery decision. Opening a link on it isn't.
    const target = /^(?:另(?:外)?)?(?:打开|新开|开|新建|建|创建|生成)\s*(?:任何|一[个份])?新?的?\s*(.+)/.exec(action)?.[1]
    return !!target && (/^(?:网页|页面)?(?:草稿|工作稿|文档)/.test(target)
      || /(?:草稿|工作稿)(?:了|吧)?$/.test(target) || /^(?:网页|页面|编辑器)(?:了|吧)?$/.test(target))
  }
  const outputs = new Set<Output>()
  for (const part of delivery.split(/[，。；！？,;!?\n]/u)) {
    const clause = request(part)
    // A reply limit can take an object and follow a source-reading step.
    // “提交后只回复…” and “只要回复…就…” describe the page's own behavior.
    const replyStep = clause.replace(/^(?:先)?(?:阅?读|看|查|分析).*?后\s*/, '')
    // The requested channel can occur before or after the change, in a
    // different sentence. A field change can describe the requested reply.
    if (bound) {
      for (const scope of replyStep.split(/但(?:是)?|并且?|同时|然后/)) {
        if (draftRestriction(scope) || /^(?:在|对|针对|仅在|只在).*(?:副本|另一|附件|示例)/.test(scope)) return 'chat'
        if (replyChannel.test(scope) || replyBody.test(scope) || sendBody.test(scope) && /html|源码|代码|完整|全文/i.test(scope))
          outputs.add('listing')
        // A description of a change can be part of a preview, proposal
        // or later decision. Never drop unresolved clauses and turn just
        // the edit-shaped part into consent to replace the current draft.
        const action = request(scope)
        if (!action) continue
        if (requestedObject(action) === 'edit') {
          const change = changeRequest(action)
          if (!change || !replacementValue(change.complement)) return 'chat'
          outputs.add('edit')
          continue
        }
        const blocked = negated.exec(action)
        if (blocked && (persistence.test(blocked[1]) || pageEvent.test(action.slice(0, blocked.index + 1)))) continue
        if (!/^(?:保留|保持|其[它他]|其余|剩下|别的)/.test(action)) return 'chat'
      }
      continue
    }
    if (/^(?:仅|只)(?:需要?|要|用|能)?(?:回复|回答|答复)/.test(replyStep)
      && !/^只要.+就(?!(?:好|行|够|可以)了?$)/.test(replyStep)) return 'chat'
    if (readOnlyDirective.test(clause)
      || /^(?:仅|只)(?:需|要)?(?:阅读|分析|查看|看看|说明|做(?:解释|讲解|说明|讨论|分析)$)/.test(clause)
      || /\b(?:read[- ]only|(?:just|only) (?:read|review|discuss))\b/i.test(clause)) return 'chat'

    // An explicit veto on delivering a draft can follow a time modifier.
    // Keep the same veto and event boundaries as for an existing draft.
    for (const veto of replyStep.matchAll(prohibitedAction)) {
      if (pageEvent.test(replyStep.slice(0, veto.index))) continue
      const action = replyStep.slice(veto.index + veto[0].length).replace(/^[给帮替]我们?\s*(?:自动|直接|再)?\s*/, '')
      if (targetsDraft(action) || intoEditor.test(action) || action.search(draftAction) === 0) return 'chat'
    }
    const restriction = negated.exec(replyStep)
    if (restriction) {
      const blocked = restriction[1]
      // After removing a preliminary read, “点击后不要打开草稿” describes
      // the page's own behavior, not a restriction on the response.
      const afterEvent = pageEvent.test(replyStep.slice(0, restriction.index + 1))
      // Strip the beneficiary only for actions with an explicit delivery target.
      // “不要给我创建账号” must not turn into a blanket ban on creation.
      const action = afterEvent ? blocked : blocked.replace(/^[给帮替]我们?\s*(?:自动|直接|再)?\s*/, '')
      if (!afterEvent && /^(?:改动?|修改|替换|写回|应用)$/.test(action)) return 'chat'
      if (restriction.index === 0 && replyStep === clause) {
        if (persistence.test(blocked)) continue
        if (/^(?:创建|新建|写入|写回|生成(?:文件|网页))/.test(blocked)) return 'chat'
        continue
      }
    }
    if (/\b(?:do not|don't) (?:(?:open|save as) (?:a |the |any )?(?:draft|document)|create|write(?! (?:it )?to (?:the )?disk))\b/i.test(clause)) return 'chat'

    for (const step of replyStep.split(/(?:然后|并且?|同时|再|另外)/u)) {
      const action = request(step)
      if (!action || action.search(negated) === 0) continue
      outputs.add(requestedObject(action))
    }
  }
  // Resolve the complete commission before using the frozen grant. An
  // editor target is never inferred from the presence of a runnable reply.
  if (bound) return outputs.has('edit') && !outputs.has('listing') ? 'replace' : 'chat'
  if (outputs.has('save')) return 'chat' // only the save receipt can deliver a file
  if (outputs.has('work')) return 'work'
  if (outputs.has('discussion') || outputs.has('listing')) return 'chat'
  return outputs.has('continue') ? 'continue' : 'chat'
}

/** The same commission authorizes both the implicit whole-page tool target
 * and adoption of a plain answer. Neither can be granted by a later read. */
export function requestsDraftEdit(instruction: string) {
  return !editRestriction(instruction) && !workspaceDestinations(instruction).length && requestedOutput(instruction, [], true) === 'replace'
}

/** A read-shaped result is not enough: file writes have that shape too. */
export function manuscriptLookup({ call, result, notInvokedReason }: ExecutionToolRecord) {
  if (notInvokedReason === 'kept-current' && (call.name === 'file.patch' || call.name === 'file.write')) return true
  if (['tools.load', 'context.read', 'task.note'].includes(call.name)) return true
  // Every child effect of a sandbox script is separately journalled.
  if (call.name === 'programmatic.execute') return result?.kind === 'read' && (result.data as { status?: string })?.status === 'completed'
  const tool = toolRegistration(call.name)
  return tool?.capability === 'read' && tool.effect === null
}

export const FROZEN_HTML_DRAFT = 'frozen-html-draft'
export const FROZEN_HTML_INPUT = 'frozen-html-input'

export function copiedPages(tool: ExecutionToolRecord): string[] {
  if (tool.call.name !== 'file.copy' || tool.result?.kind !== 'read'
    || serviceToolOutcome(tool.call.name, tool.result)?.status !== 'written') return []
  const data = tool.result.data as { operation: { items?: { targetPath?: string; status: string }[] } }
  return data.operation.items?.flatMap(item => item.status === 'success' && item.targetPath && /\.html?$/i.test(item.targetPath)
    ? [item.targetPath] : []) ?? []
}
export type OrdinaryDelivery = { kind: 'chat' | 'applied' } | { kind: 'draft'; source: string } | { kind: 'file'; paths: string[] }
  | { kind: 'replace'; source: string; document: NonNullable<ExecutionToolRecord['hostExpectedDocument']> }

/** Both live completion and recovery consult the same frozen commission and
 * settled calls. Undefined leaves non-ordinary or unsettled work with its owner. */
export async function ordinaryDelivery(record: ExecutionRunRecord, reply: string | null,
  priorCommission: () => Promise<string | undefined>): Promise<OrdinaryDelivery | undefined> {
  const { input, tools } = record
  if (input.directOutput || record.workflow || record.steering?.length
    || record.continuedFrom || record.delegatedBy || record.frozenReview) return
  // The host recorded the draft it actually supplied. Recovery must never
  // derive the destination from a reopened tab or from the reply itself.
  const bound = input.documents.length === 1 ? input.documents[0] : undefined
  const binding = bound && record.initialPayload?.automaticContext.find(({ provenance: p }) =>
    p.kind === 'document' && p.documentId === bound.documentId && p.revision === bound.revision
    && (p.id === FROZEN_HTML_DRAFT || p.id === FROZEN_HTML_INPUT))?.provenance.id
  if (input.documents.length && (!binding || bound?.selection?.length && binding !== FROZEN_HTML_INPUT)) return
  const separate = binding === FROZEN_HTML_INPUT
  const paths: string[] = [], names: string[] = []
  let lookupOnly = true, applied = false
  for (const tool of tools) {
    if (!manuscriptLookup(tool)) lookupOnly = false
    if (tool.state !== 'returned' || !tool.result) return
    if (bound) {
      const edit = tool.call.name === 'text.replace' && committedFact(tool.call.name, tool.result)
      const save = tool.call.name === 'file.save' && saveFact(tool.call.name, tool.result)
      if (edit && edit.documentId === bound.documentId && edit.beforeRevision === bound.revision
        || save && currentSave(save) && save.documentId === bound.documentId && save.epoch === bound.epoch
          && save.savedRevision === bound.revision) applied = true
    }
    if (separate) paths.push(...copiedPages(tool))
    const data = tool.result.kind === 'read' ? tool.result.data as { path?: string; saved?: boolean } | null : null
    if (typeof data?.path !== 'string') continue
    names.push(path.basename(data.path))
    if ((tool.call.name === 'file.write' || tool.call.name === 'file.patch') && data.saved
      && serviceToolOutcome(tool.call.name, tool.result)?.status === 'written' && /\.html?$/i.test(data.path)) paths.push(data.path)
  }
  if (applied) return { kind: 'applied' }
  if ((!bound || separate) && paths.length) return { kind: 'file', paths: [...new Set(paths)] }
  if (!lookupOnly || !bound && !ordinaryInput(input, true) || !record.initialPayload
    || record.initialPayload.tools.some(tool => tool.name === 'workflow')) return
  const chat = { kind: 'chat' } as const
  if (!reply || recordedPermissionMode(input.permission) === 'read-only' || hasTextAlternatives(reply)) return chat
  if (bound && !separate) {
    const { documentId, epoch, revision } = bound
    const source = bound.writable.some(scope => scope.kind === 'document')
      && requestsDraftEdit(input.instruction) && primaryHtmlReply(reply, 'replace')
    return source && epoch && revision !== undefined ? { kind: 'replace', source, document: { documentId, epoch, revision } } : chat
  }
  if (workspaceDestinations(input.instruction).length) return chat
  let output = requestedOutput(input.instruction, names)
  if (output === 'continue') {
    // Only an explicit continuation can borrow an undelivered commission.
    const prior = await priorCommission()
    if (prior && !workspaceDestinations(prior).length) output = requestedOutput(prior, names)
  }
  if (output !== 'work') return chat
  const source = primaryHtmlReply(reply)
  return source ? { kind: 'draft', source } : chat
}

export function selectedHtmlField(documents: ExecutionStart['documents']) {
  const document = documents.length === 1 ? documents[0] : undefined
  const target = document?.selection?.length === 1 ? document.selection[0] : undefined
  return target?.kind === 'html-author-field' && target.field === 'text'
    ? { documentId: document!.documentId, epoch: document!.epoch, authorKey: target.authorKey } : undefined
}

/** A question about one selected text needs the original, without document
 * handles. Additional inputs and environment actions keep their usual route. */
export function ordinarySelectedText(input: ExecutionStart) {
  const field = selectedHtmlField(input.documents)
  if (!field || !input.selectionSource
    || input.directOutput || input.contentOutput || input.workflow || input.orchestration || input.studioProposal || input.skills?.length
    || input.fileContext?.references.length || input.fileContext?.officeCard || input.webAuthorization || input.materials
    || input.capabilityProfile || input.context?.length || input.inputContext?.attachments.length
    || input.inputContext?.context.some(({ provenance }) =>
      provenance.kind !== 'history' || provenance.documentId !== field.documentId)) return false
  if (discussionOnly.test(input.instruction)) return true
  if (editRestriction(input.instruction) === 'source' && independentPage(input.instruction)) return false
  // Only a source-backed text selection can stand alone. A runtime value
  // or a label on a control points into the page even for a question.
  // Access to that context is independent of permission to replace it.
  const target = input.documents[0].selection![0]
  if (target.kind !== 'html-author-field' || !target.source) return false
  const binding = target.record?.binding
  if (binding?.kind === 'dom' && binding.path.some(node =>
    ['button', 'a', 'select', 'label'].includes(node.tag) || node.attributes?.role === 'button')) return false
  return !!editRestriction(input.instruction)
    || !/(?:保存|另存|导出|改(?:成|为)[^，。！？\n]*色|(?:调整|修改|更改|设置)[^，。！？\n]*(?:样式|颜色|字号|字体|布局)|\b(?:save|export|restyle)\b)/i.test(input.instruction)
}

/** Do not replace one field with a labelled example or a list of alternatives. */
export function hasTextAlternatives(reply: string) {
  return /^(?:以下(?:是|为)?|下面(?:是|为)?)?(?:示例|举例|例如|参考写法|改写建议|example)\s*(?:如下)?[：:]/i.test(reply.trim())
    || (reply.match(/^\s*(?:版本|方案|选项|version|option)\s*[一二三四五六七八九十\dA-Z]+[：:.、]/gmi)?.length ?? 0) > 1
}

// Do not map a URL or a different path (presales.csv, sales.csv.old) to sales.csv.
function namesEntry(text: string, name: string, directory = false) {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (/[\w./-]/.test(text[i - 1] ?? '')) continue
    // A quoted filename is a reference. A filename inside a longer quoted
    // instruction, e.g. a line of tutorial copy, is part of that quotation.
    if (inQuotation(text.slice(0, i)) && !/[“‘「『"]/.test(text[i - 1])) continue
    const tail = text.slice(i + name.length)
    if (directory ? tail.startsWith('/') : !/^(?:[\w/-]|\.\w)/.test(tail)) return true
  }
  return false
}

export type WorkspaceReferences = {
  names: string[]; directory: boolean; hasDestination?: boolean
  source?: string; destination?: string
  /** Host only. Listing a directory later must not grant edits to its originals. */
  existingInputs?: string[]
}

function localDestination(destinations: ReturnType<typeof workspaceDestinations>) {
  const destination = destinations.length === 1 ? destinations[0].name : undefined
  return destination && !path.isAbsolute(destination) && !destination.split('/').includes('..') ? destination : undefined
}

/** A page supplied for reference is neither the output nor a workspace-wide veto. */
export function independentPage(instruction: string): WorkspaceReferences | undefined {
  const destinations = workspaceDestinations(instruction.replaceAll('\\', '/'))
  const destination = localDestination(destinations)
  if (destination) return { names: [], directory: false, hasDestination: true, destination }
  if (!destinations.length && requestedOutput(instruction, []) === 'work')
    return { names: [], directory: false }
}

const endQuote: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"', "'": "'" }

// A short name is a source only in the object position of a material
// reference. Do not match a topic elsewhere, or a prefix of a longer name.
function materialReferences(text: string) {
  const references: string[] = []
  for (const cue of text.matchAll(/(?:根据|依据|基于|参考|参照|按(?!钮)照?|结合|(?<!只)读取?|使用|\b(?:based on|using|read|refer to)\b)\s*/gi)) {
    const prefix = text.slice(0, cue.index)
    if (inQuotation(prefix) || /(?:不|不要|禁止|勿|别|不用|无需)\s*$/.test(prefix)) continue
    const object = text.slice(cue.index + cue[0].length)
    if (object && !/^(?:附件|下文|以下|下面|[：:])/.test(object)) references.push(object)
  }
  return references
}

function referencesStem(object: string, stem: string) {
  const close = endQuote[object[0]]
  if (close) return object.startsWith(stem + close, 1)
  return object.startsWith(stem) && /^(?:$|[\s，。；！？、,;!?]|的|里|中|上|内|内容|并|再|来|做|制作|生成|创建|设计|写|编|开发|整理|提取|告诉|回答|给我|和|与)/.test(object.slice(stem.length))
}

// A save request can expose file.write without supplying a default path.
// Never interpret an unfinished quotation as a bare filename.
function workspaceDestinations(text: string) {
  const destinations: { index: number; end: number; name?: string }[] = []
  for (const match of text.matchAll(/(?:存[到为]|写[到入]|新建文件|\b(?:write|save) (?:to|as) )\s*/gi)) {
    if (inQuotation(text.slice(0, match.index))) continue
    const rest = text.slice(match.index + match[0].length)
    const close = endQuote[rest[0]]
    const value = close ? rest.slice(1) : rest
    if (/^https?:\/\//i.test(value)) continue
    const name = (close ? /^[^<>\r\n“”‘’「」『』"']+\.\w+/ : /^[^<>\s，。；！？“”‘’「」『』"',;]+\.\w+/).exec(value)?.[0]
    if (!name) continue
    const after = value.slice(name.length)
    const complete = close ? after.startsWith(close) : /^(?:$|[\s，。；！？,;!?]|\.(?:$|\s))/.test(after)
    const end = match.index + match[0].length + name.length + (close ? (complete ? 2 : 1) : 0)
    destinations.push({ index: match.index, end, name: complete ? name : undefined })
  }
  return destinations
}

/** Keep the reason for leaving ordinary chat. A directory or destination
 * can require an operation even without a matching source file. */
export async function mentionedWorkspaceEntries(input: ExecutionStart, materials?: AttachmentReader): Promise<WorkspaceReferences | undefined> {
  if (!input.workspaceRoot) return
  // A supplied line of translation copy is content, including any commands
  // inside it. Keep references in the request itself and later sentences.
  const original = input.instruction.trim().replaceAll('\\', '/')
    .replace(/((?:翻译|翻译?[成为]|译[成为])(?:\p{L}{1,8}文|\p{L}{1,8}语)?\s*[：:])[^。！？；\n]*/gu, '$1')
  const destinations = workspaceDestinations(original)
  // Keep input references on either side of a destination. Its filename
  // cannot supply an input reference, even when it contains a source verb.
  const text = destinations.reduceRight((value, { index, end }) =>
    value.slice(0, index) + '，' + value.slice(end), original).toLowerCase()
  if (/^(?:请)?(?:只(?:讨论|解释|举例)|如何|怎样|\bhow (?:to|do i)\b)/.test(text)) return
  const locations = [...text.matchAll(/(?:工作区|工作空间|当前目录|当前文件夹|本目录|本地文件|\b(?:workspace|current (?:folder|directory))\b)([^，。！？；\n]*)/gu)]
    .filter(match => !inQuotation(text.slice(0, match.index)))
  const references = materialReferences(text)
  if (destinations.length && !references.length) {
    // A direct “把 … 另存为” also names a source. A word occurring
    // anywhere in the description of a new work is not such an object.
    const object = text.slice(0, destinations[0].index).split(/[，。；！？,;!?\n]/).at(-1)!
      .replace(/^(?:请)?(?:帮我)?[把将]?\s*/, '').replace(/(?:另|保)$/, '').trim()
    if (object) references.push(object)
  }
  if (!locations.length && !references.length && !destinations.length && !/[./]/.test(text)) return
  // An inline attachment accounts for its own name, not for other
  // references. An explicit path still distinguishes a namesake on disk.
  const rooted = text.replaceAll(path.resolve(input.workspaceRoot).toLowerCase().replaceAll('\\', '/') + '/', './')
  const local = rooted.replace(/(?<![\w./-])\.\//g, ' ')
  const inline = new Set(await Promise.all((input.inputContext?.attachments ?? []).map(async item =>
    (await materials?.readSnapshot?.(item.attachmentId))?.name.toLowerCase())))
  const attachedStems = new Set([...inline].map(name => name && path.parse(name).name))
  const localObjects = locations.map(match => match[1].replace(/^\s*(?:[：:]|[里中下]?的?)\s*/u, ''))
  const entries = await readdir(input.workspaceRoot, { withFileTypes: true }).catch(() => [])
  const matches = entries.filter(entry => {
    const name = entry.name.toLowerCase()
    const { name: stem, ext } = path.parse(name)
    if (entry.isFile() && localObjects.some(object => referencesStem(object, stem))) return true
    if (inline.has(name) || inline.has(undefined)) return namesEntry(rooted, './' + name, entry.isDirectory())
      || localObjects.some(object => referencesStem(object, name))
    if (entry.isDirectory() && namesEntry(local, name, true)) return true
    if (entry.isFile() && ext && namesEntry(local, name)) return true
    return entry.isFile() && !attachedStems.has(stem) && references.some(object => referencesStem(object, stem))
  })
  // A location can be the working directory for a task without the user
  // knowing its entry filename. Let the authorized list resolve it.
  if (!matches.length && !locations.length && !destinations.length) return
  // Only fill omitted arguments for one unambiguous local file. A destination
  // is never an implicit replacement, even when a namesake already exists.
  const directory = !matches.length && locations.length > 0 || matches.some(entry => entry.isDirectory())
  const files = matches.filter(entry => entry.isFile() && !destinations.some(match => match.name?.toLowerCase() === entry.name.toLowerCase()))
  return { names: matches.map(entry => entry.name), directory, hasDestination: destinations.length > 0,
    ...(!matches.length && directory && editRestriction(input.instruction) === 'source'
      && { existingInputs: entries.map(entry => entry.name) }),
    source: !directory && files.length === 1 ? files[0].name : undefined,
    destination: localDestination(destinations) }
}

/** A first desktop message that the selected API can receive in full.
 * An available workspace or a list of open tabs is not a file reference.
 * Recovery also checks the actual disclosure, since older runs sent tools. */
export function isOrdinaryReply(input: ExecutionStart, run?: Pick<ExecutionRunRecord,
  'continuedFrom' | 'delegatedBy' | 'frozenReview' | 'initialPayload' | 'steering' | 'tools'>): boolean {
  if (run && (run.continuedFrom || run.delegatedBy || run.frozenReview || run.steering?.length || run.tools.length
    || run.initialPayload?.tools.length !== 0 || run.initialPayload.automaticContext.some(item => item.provenance.kind !== 'history'))) return false
  return ordinaryInput(input, !!run) === 'inline'
}

/** A reference supplied as a source needs a read, not a production workflow. */
export function ordinaryInput(input: ExecutionStart, recovery = false) {
  // Main freezes the conversation/vision role and the submitted input together.
  // Engine callers that supply their own task and environment retain that environment.
  const context = input.inputContext
  // A referenced file needs its own tools up front. Once the calls have
  // settled, a source inspected for a new page is like any other attachment.
  const referenced = !!input.fileContext?.references.length
  if (!(input.selectionSource && context && context.context.every(item => item.provenance.kind === 'history') && !input.context?.length
    && !input.directOutput && !input.studioProposal && !input.orchestration && !input.workflow
    && (!input.capabilityProfile || recovery && (input.capabilityProfile === 'general' || referenced && input.capabilityProfile === 'office'))
    && !input.skills?.length && !input.documents.length && !input.contentOutput && (!referenced || recovery) && !input.fileContext?.officeCard
    && !input.boundReadPaths?.length && !input.materials && !input.webAuthorization
    && context.attachments.every(item => item.role !== 'target' && !item.region))) return
  return referenced || context.attachments.some(item => item.delivery === 'source' || item.representationId === 'original-file') ? 'source' : 'inline'
}
