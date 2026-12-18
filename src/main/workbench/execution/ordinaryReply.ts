import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'

const inQuotation = (prefix: string) => /[“‘][^”’\n]*$/u.test(prefix)

// Do not map a URL or a different path (presales.csv, sales.csv.old) to sales.csv.
function namesEntry(text: string, name: string, directory = false) {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (/[\w./-]/.test(text[i - 1] ?? '')) continue
    // A quoted filename is a reference. A filename inside a longer quoted
    // instruction, e.g. a line of tutorial copy, is part of that quotation.
    if (inQuotation(text.slice(0, i)) && !/[“‘]/.test(text[i - 1])) continue
    const tail = text.slice(i + name.length)
    if (directory ? tail.startsWith('/') : !/^(?:[\w/-]|\.\w)/.test(tail)) return true
  }
  return false
}

/** Undefined keeps the ordinary reply. An empty list requests file tools
 * for a directory action or a new destination, without inventing a match.
 * Neither the names nor the prompt grant authority or perform the action. */
export async function mentionedWorkspaceEntries(input: ExecutionStart): Promise<string[] | undefined> {
  if (!input.workspaceRoot) return
  const text = input.instruction.trim().toLowerCase().replaceAll('\\', '/')
  if (/^(?:请)?(?:只(?:讨论|解释|举例)|如何|怎样|\bhow (?:to|do i)\b)/.test(text)) return
  const locations = [...text.matchAll(/(?:工作区|工作空间|当前目录|当前文件夹|本目录|本地文件|\b(?:workspace|current (?:folder|directory))\b)([^，。！？；\n]*)/gu)]
  const directoryAction = locations.some(match =>
    /(?:列出|查看|查找|浏览|搜索|读取|查一下|\b(?:list|read|search|show)(?: the)?)\s*$/.test(text.slice(0, match.index)))
  // A local destination may imply a source referred to by its stem. Only
  // look for that stem before the destination, not inside the target name.
  const destination = /(?:存[到为]|写[到入]|新建文件|\b(?:write|save) (?:to|as) )\s*[“"'‘]?(?!https?:\/\/)[^<>\s，。；！？]+\.\w+/.exec(text)
  const source = destination ? text.slice(0, destination.index) : undefined
  const target = source !== undefined && !inQuotation(source)
  const operation = directoryAction || target
  // An inline attachment is already present. Its name is not a second local reference.
  if (input.inputContext?.attachments.length || !locations.length && !/[./]/.test(text)) return operation ? [] : undefined
  const local = text.replaceAll(path.resolve(input.workspaceRoot).toLowerCase().replaceAll('\\', '/') + '/', ' ')
    .replace(/(?<![\w./-])\.\//g, ' ')
  const entries = await readdir(input.workspaceRoot, { withFileTypes: true }).catch(() => [])
  const names = entries.filter(entry => {
    const name = entry.name.toLowerCase()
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
    || run.initialPayload?.tools.length !== 0 || run.initialPayload.automaticContext.length)) return false
  // Main freezes the conversation/vision role and the submitted input together.
  // Engine callers that supply their own task and environment retain that environment.
  const context = input.inputContext
  return !!(input.selectionSource && context && !context.context.length && !input.context?.length
    && !input.directOutput && !input.studioProposal && !input.orchestration && !input.workflow
    && (!input.capabilityProfile || run && input.capabilityProfile === 'general') && !input.skills?.length
    && !input.documents.length && !input.contentOutput && !input.fileContext?.references.length && !input.fileContext?.officeCard
    && !input.boundReadPaths?.length && !input.materials && !input.webAuthorization
    && context.attachments.every(item => item.delivery !== 'source' && item.representationId !== 'original-file'
      && item.role !== 'target' && !item.region))
}
