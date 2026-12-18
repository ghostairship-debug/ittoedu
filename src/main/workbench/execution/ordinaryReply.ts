import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import type { AttachmentReader } from '../../../shared/workbench/attachments'

const inQuotation = (prefix: string) => /(?:“[^”\n]*|‘[^’\n]*|「[^」\n]*|『[^』\n]*)$/u.test(prefix)

/** A discussion can withhold an edit, never grant one. Both the inline
 * button and the ordinary composer use the user's unmodified instruction. */
export function textDiscussion(instruction: string) {
  // “不要改人数” and “不要改变原意” constrain the wording, not the action.
  return /(?:^|[，。；！,;!\s])(?:请)?(?:(?:只|仅)(?:需|要|想)?(?:讨论|解释|讲解|举例|给(?:我)?建议)|(?:不要|别|先不|不用|不必)(?:直接)?(?:改动?|修改|替换|写回|应用)(?:原文|原稿|选区)?(?=$|[，。；！,;!\s]))|\b(?:only|just) (?:discuss|explain)\b/i.test(instruction)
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
  // An explicit operation on the page needs the existing environment. This
  // only selects the catalog. No instruction can grant a direct replacement.
  return textDiscussion(input.instruction)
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
    if (inQuotation(text.slice(0, i)) && !/[“‘「『]/.test(text[i - 1])) continue
    const tail = text.slice(i + name.length)
    if (directory ? tail.startsWith('/') : !/^(?:[\w/-]|\.\w)/.test(tail)) return true
  }
  return false
}

/** Undefined keeps the ordinary reply. An empty list requests file tools
 * for a directory action or a new destination, without inventing a match.
 * Neither the names nor the prompt grant authority or perform the action. */
export async function mentionedWorkspaceEntries(input: ExecutionStart, materials?: AttachmentReader): Promise<string[] | undefined> {
  if (!input.workspaceRoot) return
  // A supplied line of translation copy is content, including any commands
  // inside it. Keep references in the request itself and later sentences.
  const text = input.instruction.trim().toLowerCase().replaceAll('\\', '/')
    .replace(/((?:翻译|翻译?[成为]|译[成为])(?:\p{L}{1,8}文|\p{L}{1,8}语)?\s*[：:])[^。！？；\n]*/gu, '$1')
  if (/^(?:请)?(?:只(?:讨论|解释|举例)|如何|怎样|\bhow (?:to|do i)\b)/.test(text)) return
  const locations = [...text.matchAll(/(?:工作区|工作空间|当前目录|当前文件夹|本目录|本地文件|\b(?:workspace|current (?:folder|directory))\b)([^，。！？；\n]*)/gu)]
    .filter(match => !inQuotation(text.slice(0, match.index)))
  const directoryAction = locations.some(match => {
    const prefix = text.slice(0, match.index)
    // A directory can be the subject of a question as well as the target
    // of a command. Its contents still come only from an authorized list.
    return /(?:列出|查看|查找|浏览|搜索|读取|查一下|\b(?:list|read|search|show)(?: the)?)\s*$/.test(prefix)
      || /\b(?:what|which) files are in (?:the )?$/.test(prefix)
      || /^\s*(?:里|中|下)?都?(?:有哪些文件|有什么文件|的?(?:全部|所有)?文件(?:列出来?|有哪些|有什么))/.test(match[1])
  })
  // A local destination may imply a source referred to by its stem. Only
  // look for that stem before the destination, not inside the target name.
  const destination = /(?:存[到为]|写[到入]|新建文件|\b(?:write|save) (?:to|as) )\s*[“"'‘]?(?!https?:\/\/)[^<>\s，。；！？]+\.\w+/.exec(text)
  const source = destination ? text.slice(0, destination.index) : undefined
  const target = source !== undefined && !inQuotation(source)
  const operation = directoryAction || target
  if (!locations.length && !/[./]/.test(text)) return operation ? [] : undefined
  // An inline attachment accounts for its own name, not for other
  // references. An explicit path still distinguishes a namesake on disk.
  const rooted = text.replaceAll(path.resolve(input.workspaceRoot).toLowerCase().replaceAll('\\', '/') + '/', './')
  const local = rooted.replace(/(?<![\w./-])\.\//g, ' ')
  const inline = new Set(await Promise.all((input.inputContext?.attachments ?? []).map(async item =>
    (await materials?.readSnapshot?.(item.attachmentId))?.name.toLowerCase())))
  const entries = await readdir(input.workspaceRoot, { withFileTypes: true }).catch(() => [])
  const names = entries.filter(entry => {
    const name = entry.name.toLowerCase()
    if (inline.has(name) || inline.has(undefined)) return namesEntry(rooted, './' + name, entry.isDirectory())
      || locations.some(match => {
        const target = match[1].replace(/^\s*(?:[里中下]?的?|[：:])\s*[“‘"']?/u, '')
        return target.startsWith(name) && namesEntry(target, name)
      })
    if (entry.isDirectory() && namesEntry(local, name, true)) return true
    const { name: stem, ext } = path.parse(name)
    if (entry.isFile() && ext && namesEntry(local, name)) return true
    if (target && entry.isFile() && namesEntry(source, stem)) return true
    return locations.some(match => namesEntry(match[1], stem))
  }).map(entry => entry.name)
  return names.length || operation ? names : undefined
}

/** A first desktop message that the selected API can receive in full.
 * An available workspace or a list of open tabs is not a file reference.
 * Recovery also checks the actual disclosure, since older runs sent tools. */
export function isOrdinaryReply(input: ExecutionStart, run?: Pick<ExecutionRunRecord,
  'continuedFrom' | 'delegatedBy' | 'frozenReview' | 'initialPayload' | 'steering' | 'tools'>): boolean {
  if (run && (run.continuedFrom || run.delegatedBy || run.frozenReview || run.steering?.length || run.tools.length
    || run.initialPayload?.tools.length !== 0 || run.initialPayload.automaticContext.some(item => item.provenance.kind !== 'history'))) return false
  // Main freezes the conversation/vision role and the submitted input together.
  // Engine callers that supply their own task and environment retain that environment.
  const context = input.inputContext
  return !!(input.selectionSource && context && context.context.every(item => item.provenance.kind === 'history') && !input.context?.length
    && !input.directOutput && !input.studioProposal && !input.orchestration && !input.workflow
    && (!input.capabilityProfile || run && input.capabilityProfile === 'general') && !input.skills?.length
    && !input.documents.length && !input.contentOutput && !input.fileContext?.references.length && !input.fileContext?.officeCard
    && !input.boundReadPaths?.length && !input.materials && !input.webAuthorization
    && context.attachments.every(item => item.delivery !== 'source' && item.representationId !== 'original-file'
      && item.role !== 'target' && !item.region))
}
