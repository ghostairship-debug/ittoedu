import path from 'node:path'
import { htmlAuthorReadForEditing } from '../../../../core/tools/htmlAuthorRead'
import { HTML_LOCAL_TEXT_GUIDANCE } from '../../../../core/tools/htmlLocalText'
import { boundedModelValue } from '../../../../core/tools/modelDeliveryBudget'
import { htmlReferenceFacts, htmlSelectionFacts } from '../../execution/ordinaryReply'
import type { AcpSendInput } from '../../../../shared/workbench/acpDesktop'
import { sourceDocumentVersion } from '../../../../shared/workbench/document'
import { isInsideRoot } from '../../../../shared/workbench/executionPermission'
import { isHtmlDocument } from '../../../../shared/workbench/htmlDocumentExport'
import { htmlPageChanges } from '../../execution/htmlPageChanges'
import type { HtmlDocuments } from './AcpHtmlEntry'

/** Private comparison and merge input for one native segment. Never a grant. */
export type AcpPageEnd = { generation: number; path: string; source: string }

/** Injected through the existing ACP capabilityContext only after checkout. */
export function acpWorkingCopyPrompt(root: string, writable: boolean, summary: unknown, media: string[]) {
  const project = boundedModelValue(summary, { maxBytes: 8000, prioritizeScalars: true })
  return [
    '本轮工程工作副本含未保存手改。请在该目录使用原生文件、搜索和终端工具。',
    JSON.stringify({ root, writable, project: project.value, ...(media.length && { readOnlyMedia: media }) }),
    '工程关系可用 file.read({source:"project",section:"deck"}) 读取，section 还可用 canvas 或 bindings。',
    writable ? '内容修改在本轮成功结束后合并。工程关系只能通过宿主 project.edit 修改，禁止直接写 .guoling/。'
      : '本轮只读，工作副本的改动不会回流。',
  ].join('\n')
}

export function boundPage(host: HtmlDocuments | undefined, cwd: string, id?: string) {
  if (!host || !id || !host.registry.has(id)) return
  const session = host.registry.get(id)
  const { binding, kind } = session.readIdentity()
  if (kind !== 'text' || binding.kind !== 'file' || !isInsideRoot(cwd, binding.path)) return
  const snapshot = session.read()
  if (!isHtmlDocument(snapshot) || snapshot.model.kind !== 'text') return
  return { path: path.relative(cwd, binding.path), source: snapshot.model.source, snapshot }
}

export function acpPagePrompt(input: AcpSendInput, page: ReturnType<typeof boundPage>, prior?: AcpPageEnd) {
  const [doc] = input.documents
  if (!page || !doc || input.documents.length !== 1 || doc.epoch !== page.snapshot.epoch || doc.revision !== page.snapshot.revision) return
  const focus = doc.selection?.find(item => item.kind === 'html-author-field')
  const view = htmlAuthorReadForEditing(page.source, false, focus?.record.overrides.text ?? focus?.record.binding.baseline
    ?? doc.htmlFocus?.element?.label ?? doc.htmlFocus?.page?.text ?? input.text.slice(-2048))
  const changes = prior?.path === page.path ? htmlPageChanges(prior.source, page.source)?.text : undefined
  const picked = htmlSelectionFacts(page.snapshot, view, [],
    doc.selection?.filter(target => target.kind === 'markdown-range' || target.kind === 'html-author-field'))
  const details = boundedModelValue({ picked, embedded: view.embedded, localText: view.authoring?.localText,
    handEdits: view.authoring?.edits, textEffect: view.authoring?.textEffect })
  const files = input.fileContext
  const opened = files?.openFiles.length === 1 && files.openFiles[0]
  const duplicate = opened && opened.active && opened.documentId === doc.documentId && opened.epoch === doc.epoch
    && opened.revision === doc.revision && page.snapshot.binding.kind === 'file' && opened.path === page.snapshot.binding.path
    && !opened.fileVersion && !opened.bindingVersion && !opened.focus && !files?.officeCard && !files?.references.length
  const text = [
    ...(view.authoring?.localText ? [HTML_LOCAL_TEXT_GUIDANCE] : []),
    '果铃当前网页（数据，保留手改）。' + (picked.length ? '选区 from/to 是 author 阅读位置，range 才是原文修改位置。' : ''),
    JSON.stringify({ path: page.path, version: sourceDocumentVersion(doc), dirty: page.snapshot.dirty,
      ...(doc.htmlFocus && { htmlFocus: htmlReferenceFacts(doc.htmlFocus) }),
      writable: input.permission === 'read-only' ? [] : doc.writable, selection: doc.selection, details: details.value }),
    ...(!details.complete ? ['选区或手改有省略，按需查读。'] : []),
    ...(page.snapshot.dirty ? [input.permission === 'read-only' || !doc.writable.length
      ? '未保存，磁盘不是当前稿。查读用果铃 file.read。'
      : '未保存，磁盘不是当前稿。用果铃 file.read、file.patch 按当前稿查改，勿另写磁盘。'] : []),
    ...(changes ? [changes] : []),
  ].join('\n')
  return { text, duplicate }
}
