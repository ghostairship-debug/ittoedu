import { DismissibleError } from '../ui/DismissibleError'
import { LocateDocumentButton } from './LocateDocumentButton'
import { createContext, memo, useContext, useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowRight, Copy, FileText, Sparkles } from 'lucide-react'
import { HTML_DRAFT_COMMIT_ITEM_ID, executionDetailKeys, executionProjectionChange, executionProjectionToken, type ExecutionEventSearchPage, type ExecutionBlobRef, type ExecutionContent, type ExecutionItem, type ExecutionProjection } from '../../shared/workbench/executionEvents'
import { ExecutionTimelineReadModel, readableExecutionData, readableExecutionText } from './executionTimelineModel'
import type { ExecutionTimelineBodyPage, ExecutionTimelineBodyRequest, ExecutionTimelineBodyWindow, ExecutionTimelineGroupPage,
  ExecutionTimelineGroupRange, ExecutionTimelineItemFact, ExecutionTimelinePageRequest, ExecutionTimelineWindowControl, ExecutionTimelineWindowItem } from '../../shared/workbench/executionTimelineWindow'
import './executionTimeline.css'
import type { ExecutionRunRecord } from '../../shared/workbench/execution'
import { ExecutionPreviewFacts } from './ExecutionPreviewFacts'
import type { ImageResultsDesktopAPI } from '../../shared/workbench/imageResultsDesktop'
import { ImageResultCard, type ImageEditDrafts } from './ImageResultCard'
import { WorkspaceImageThumbnail } from '../documentFiles/html/HtmlImageResults'
import type { ConversationMessage } from '../../shared/workbench/conversations'
import { type ExecutionRunDisplay, captureRendererTiming, type RendererTimingStamp } from '../../shared/workbench/executionDesktop'
import { ExecutionReplyContent, ReplyLink } from './ExecutionReplyContent'
import { ExecutionHtmlReplyAction, type HtmlReplyTarget } from './ExecutionHtmlReplyAction'
import { ExecutionDelegationCard, type ExecutionDelegationTimeline } from './ExecutionDelegationChildren'
import { htmlDraftDocumentId, isExecutionDelegationItem, isHtmlDraftNotice, isInterruptedPreparation, pendingJobReceipt, savedFile as isSavedFile } from '../../shared/workbench/executionTimelineReadModel'
import { useWorkbenchSurface } from '../lessonWorkspace/view/WorkbenchSurface'
import { distinguishFileFolders } from '../lessonWorkspace/view/workspaceFileLabels'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'

export interface ExecutionTimelineProps {
  projection: ExecutionProjection
  previewRun?: ExecutionRunRecord | ExecutionRunDisplay
  readBlob?(ref: ExecutionBlobRef): Promise<string>
  onLocateDocument?(documentId: string, replyTitle?: string): void
  onOpenSavedFile?(runId: string, itemId: string): void
  onOpenHtmlReply?: HtmlReplyTarget['open']
  imageResults?: ImageResultsDesktopAPI
  searchEvents?(input: { query: string; after?: number; limit?: number }): Promise<ExecutionEventSearchPage>
  workspaceId?: string
  userMessages?: readonly ConversationMessage[]
  workflowLink?(runId: string): React.ReactNode
  messageReferences?(messageId: string): React.ReactNode
  emptyContent?: React.ReactNode
  /** The assistant renders this after the timeline, outside its observed bounds. */
  continuationNotice?: string | null
  /** A fresh object requests the newest position after an explicit, confirmed submission. */
  latestRequest?: { conversationId: string; submissionId: string }
  /** The assistant opens search from its conversation menu; standalone timelines own a local affordance. */
  historySearchOpen?: boolean
  onHistorySearchClose?(): void
  /** Observed after a frame opportunity with nonempty task content inside the visible history viewport. */
  onFirstVisible?(taskId: string, itemId: string, stamp: RendererTimingStamp): void
  /** Existing view reading state may be held by the Assistant so its first host read restores the same range. */
  readingStates?: Map<string, ExecutionTimelineReadingState>
  delegation?: ExecutionDelegationTimeline
}
export interface ExecutionTimelineWindowProps extends Omit<ExecutionTimelineProps, 'projection'> { projection?: never; window: ExecutionTimelineWindowControl }
type DisplayItem = ExecutionItem | ExecutionTimelineWindowItem
function fileActionLabel({ data }: DisplayItem, fileName = data.documentName) {
  if (data.offlinePage === 'written' && data.targetLabel) return `打开离线页：${readableExecutionData(data.targetLabel)}`
  return fileName ? `打开文件：${readableExecutionData(fileName)}` : '打开文件'
}
type ReadBody = (input: ExecutionTimelineBodyRequest) => Promise<ExecutionTimelineBodyPage>
const NO_MESSAGES: readonly ConversationMessage[] = []
const twoDigits = (n: number) => String(n).padStart(2, '0')
function localTime(time: number) {
  const d = new Date(time)
  if (!(time > 0) || !Number.isFinite(d.getTime())) return
  const day = `${twoDigits(d.getMonth() + 1)}/${twoDigits(d.getDate())}`
  const clock = `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`
  const year = d.getFullYear()
  return { iso: d.toISOString(), title: `${year}/${day} ${clock}:${twoDigits(d.getSeconds())}`,
    label: `${year === new Date().getFullYear() ? '' : year + '/'}${day} ${clock}` }
}
function MessageTime({ time }: { time: number }) {
  const date = localTime(time)
  return date ? <time className="execution-timeline__time" dateTime={date.iso} title={date.title}>{date.label}</time> : null
}
function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60)
  return seconds < 1 ? '不足 1 秒' : `${hours ? hours + '小时' : ''}${minutes ? minutes % 60 + '分' : ''}${seconds % 60}秒`
}
function RunTime({ time, startedAt = 0 }: { time: number; startedAt?: number }) {
  const end = localTime(time), start = localTime(startedAt)
  if (!start || !end || time < startedAt) return <MessageTime time={time} />
  return <span className="execution-timeline__time" title={`${start.title} 至 ${end.title}（含等待）`}>用时 {elapsed(time - startedAt)}</span>
}
function LiveRunTime({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const start = localTime(startedAt)
  if (!start || now < startedAt) return null
  return <span className="execution-timeline__time" role="timer" title={`开始于 ${start.title}（含等待）`}>已用时 {elapsed(now - startedAt)}</span>
}
function sameDisplayItem(previous: DisplayItem, next: DisplayItem): boolean {
  if (previous === next) return true
  return 'body' in previous && 'body' in next && previous.runId === next.runId && previous.itemId === next.itemId
    && previous.sequence === next.sequence && previous.body.sequence === next.body.sequence && previous.type === next.type
    && previous.data.label === next.data.label && previous.data.status === next.data.status
}
const PAGE_SIZE = 100, TEXT_PAGE = 12000
const titles: Record<ExecutionItem['type'], string> = {
  text: '回复', reasoning: '模型提供的思考', tool: '工具执行', edit: '编辑预览', image: '图片结果', build: '构建结果', usage: '本次用量',
  'document.commit': '文档修改', 'document.save': '文件保存', 'run.state': '任务状态', 'run.end': '任务结果',
}
const statusLabel = (status?: string) => ({
  queued: '等待中', running: '进行中', stopping: '正在停止', stopped: '已停止', partial: '部分完成', completed: '已完成',
  failed: '失败', interrupted: '已中断', pending: '等待中', executing: '执行中', returned: '已返回', committed: '已提交', rejected: '已拒绝',
  preparing: '准备中', ready: '已生成', unapplied: '未应用', unknown: '结果未知', 'not-started': '未执行',
  waiting: '等待你选择', answered: '已回答', cancelled: '未回答', approval: '等待你批准', approved: '已允许', denied: '已拒绝',
  saved: '已保存', written: '已写入', generated: '已生成', applied: '已应用', 'draft-applied': '已应用到编辑稿',
}[status ?? ''] ?? status ?? '')

type CopyResult = 'idle' | 'copied' | 'failed'
interface CopyRequest { report(result: CopyResult): void }
const CurrentReplyCopy = createContext<React.RefObject<CopyRequest | null> | null>(null)

function codeAction(text: string, readText?: () => Promise<string>) {
  return <ReplyCopyAction code text={text} readText={readText} />
}

function ReplyCopyAction({ text, readText, version, more, target, code }: {
  text: string; readText?(): Promise<string>; version?: number; more?: boolean; target?: HtmlReplyTarget; code?: boolean
}) {
  const latest = useContext(CurrentReplyCopy)!
  const [result, setResult] = useState<CopyResult>('idle')
  useEffect(() => { setResult('idle') }, [text, version])
  useLayoutEffect(() => () => {
    if (latest.current?.report === setResult) latest.current = null
  }, [latest])
  useEffect(() => {
    if (result !== 'copied') return
    const timeout = window.setTimeout(() => setResult('idle'), 2000)
    return () => window.clearTimeout(timeout)
  }, [result])
  const copy = async () => {
    latest.current?.report('idle')
    const request = { report: setResult }
    latest.current = request
    try {
      // An expanded blob can be copied locally while a previous reply still waits for its full body.
      const content = readText ? await readText() : text
      if (latest.current !== request) return
      await navigator.clipboard.writeText(content)
      if (latest.current === request) setResult('copied')
    } catch {
      if (latest.current === request) setResult('failed')
    }
  }
  return <div className="execution-reply__actions">
    <button type="button" aria-label={code ? '复制代码' : '复制内容'} title={code ? '复制这段完整代码' : '复制这段已收到的完整内容'} onClick={() => void copy()}>
      <Copy size={14} />{code && '复制代码'}
    </button>
    {target && <ExecutionHtmlReplyAction key={version} target={target} shown={text} readMore={more ? readText : undefined} />}
    {result === 'copied' && <small role="status">已复制</small>}
    {result === 'failed' && <DismissibleError message="复制失败，请重试。" onDismiss={() => setResult('idle')} />}
  </div>
}
function TextContent({ text, reply = false, target }: { text: string; reply?: boolean; target?: HtmlReplyTarget }) {
  const [limit, setLimit] = useState(TEXT_PAGE)
  const safe = useMemo(() => reply ? text : readableExecutionText(text), [text, reply])
  return <>
    {reply ? <ExecutionReplyContent text={safe.slice(0, limit)} codeAction={codeAction} readMore={safe.length > limit ? async () => safe : undefined} /> : <pre className="execution-timeline__content">{safe.slice(0, limit)}</pre>}
    {safe.length > limit && <button type="button" onClick={() => setLimit(value => value + TEXT_PAGE)}>继续读取内容（剩余 {safe.length - limit} 字符）</button>}
    {reply && safe.length > 0 && <ReplyCopyAction text={safe.slice(0, limit)} readText={async () => safe} more={safe.length > limit} target={target} />}</>
}
function BlobContent({ content, readBlob, reply = false, target }: { content: Extract<ExecutionContent, { kind: 'blob' }>; readBlob?: (ref: ExecutionBlobRef) => Promise<string>; reply?: boolean; target?: HtmlReplyTarget }) {
  const [text, setText] = useState<string | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const generation = useRef(0)
  useEffect(() => { ++generation.current; setText(null); setError(''); setBusy(false); return () => { ++generation.current } }, [content.ref.id])
  const load = async () => {
    if (!readBlob || busy || text !== null) return
    const ticket = generation.current
    setBusy(true); setError('')
    try { const value = await readBlob(content.ref); if (ticket === generation.current) setText(value) }
    catch { if (ticket === generation.current) setError('完整内容暂不可读取，可以重试。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }
  if (text !== null) return <TextContent text={text} reply={reply} target={target} />
  return <div className="execution-timeline__blob">
    <button type="button" onClick={() => void load()} disabled={!readBlob || busy}>{busy ? '读取中…' : `读取完整内容（${content.ref.bytes} 字节）`}</button>
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </div>
}
async function completeText(item: DisplayItem, part: number, readBody: ReadBody) {
  const page = await readBody({ runId: item.runId, itemId: item.itemId, part, complete: true })
  if (page.hasMore || page.offset !== 0 || page.text.length !== page.total) throw new Error('回复未读取完整，请重试。')
  return page.text
}
// The built-in creation receipt is immutable. Only the matching open tab knows the current file and unsaved edits.
const draftCreationText = '可继续编辑，尚未保存。'
function useDraftTab(documentId: string) {
  return useWorkspaceMediaSource().workbookTabs?.tabs.find(tab => tab.kind === 'document' && tab.documentId === documentId)
}
function DraftStatus({ documentId }: { documentId: string }) {
  const tab = useDraftTab(documentId)
  if (!tab) return '创建时尚未保存。'
  if (!tab.path) return draftCreationText
  return tab.dirty ? '有未保存的修改。' : '已保存，可继续编辑。'
}
function WindowTextContent({ item, part, readBody, snapshotVersion, target }: { item: DisplayItem; part: Extract<ExecutionTimelineBodyWindow['parts'][number], { kind: 'text' }>; readBody: ReadBody; snapshotVersion?: object; target?: HtmlReplyTarget }) {
  const [limit, setLimit] = useState(TEXT_PAGE), [loaded, setLoaded] = useState<ExecutionTimelineBodyPage | null>(null), [error, setError] = useState('')
  const ticket = useRef(0), sequence = useRef(item.sequence), snapshot = useRef(snapshotVersion), loadedSnapshot = useRef(snapshotVersion)
  sequence.current = item.sequence; snapshot.current = snapshotVersion
  useEffect(() => {
    const current = ++ticket.current
    setLoaded(null); setError('')
    if (limit <= TEXT_PAGE) return
    void readBody({ runId: item.runId, itemId: item.itemId, part: part.part, maxChars: limit }).then(page => {
      if (current === ticket.current && snapshot.current === snapshotVersion && page.sequence >= sequence.current) { loadedSnapshot.current = snapshotVersion; setLoaded(page) }
    }).catch(() => { if (current === ticket.current) setError('内容暂不可读取，可以重试。') })
    return () => { ++ticket.current }
  }, [item.runId, item.itemId, item.sequence, part.part, limit, readBody, snapshotVersion])
  const shown = loaded && loadedSnapshot.current === snapshotVersion && loaded.sequence >= item.sequence ? loaded : part
  const reply = item.type === 'text'
  const more = shown.hasMore || shown.offset !== 0
  const readText = () => completeText(item, part.part, readBody)
  const draftId = item.source === 'builtin' && part.part === 0 && shown.text.startsWith(draftCreationText) && htmlDraftDocumentId(item)
  return <>
    {reply ? <ExecutionReplyContent text={shown.text} codeAction={codeAction} readMore={more ? readText : undefined} /> : <pre className="execution-timeline__content">{draftId
      ? <><DraftStatus documentId={draftId} />{shown.text.slice(draftCreationText.length)}</> : shown.text}</pre>}
    {shown.hasMore && <button type="button" onClick={() => setLimit(value => value + TEXT_PAGE)}>继续读取内容（剩余 {shown.total - shown.offset - shown.text.length} 字符）</button>}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {reply && shown.total > 0 && <ReplyCopyAction version={item.sequence} target={target} text={shown.text}
      more={more} readText={readText} />}</>
}
function WindowBodyContent({ item, body, readBody, readBlob, snapshotVersion, onOpenHtmlReply }: { item: DisplayItem; body: ExecutionTimelineBodyWindow; readBody: ReadBody; snapshotVersion?: object } & Pick<ExecutionTimelineProps, 'readBlob' | 'onOpenHtmlReply'>) {
  const target: HtmlReplyTarget | undefined = onOpenHtmlReply && { runId: item.runId, open: onOpenHtmlReply }
  if (target && body.parts.length > 1) target.readWhole = async () => (await Promise.all(body.parts.map(part => {
    if (part.kind === 'text') return completeText(item, part.part, readBody)
    if (!readBlob) throw new Error('完整回复暂不可读取，请重试。')
    return readBlob(part.ref)
  }))).join('')
  return <>{body.parts.map((part, index) => part.kind === 'text' ? <WindowTextContent key={part.part} item={item} part={part} readBody={readBody} snapshotVersion={snapshotVersion} target={target} />
    : <BlobContent key={`${index}:${part.ref.id}`} content={part} readBlob={readBlob} reply={item.type === 'text'} target={target} />)}</>
}
const ItemContent = memo(function ItemContent({ item, readBlob, readBody, snapshotVersion, onOpenHtmlReply }: Pick<ExecutionTimelineProps, 'readBlob' | 'onOpenHtmlReply'> & { item: DisplayItem; readBody?: ReadBody; snapshotVersion?: object }) {
  if ('body' in item && readBody) return <WindowBodyContent item={item} body={item.body} readBody={readBody} readBlob={readBlob} snapshotVersion={snapshotVersion} onOpenHtmlReply={onOpenHtmlReply} />
  return null
})
const detailLabels = { input: '参数', output: '工具输出', diff: '实际差异', error: '错误详情' } as const
/** Read-only record of an ask_user question. The live option card above the composer is the only place to answer. */
function QuestionRecord({ item, ended }: { item: DisplayItem; ended: boolean }) {
  const question = item.data.question!, answer = item.data.answer
  const status = item.data.status === 'waiting' && ended ? '任务已结束，未回答' : statusLabel(item.data.status)
  return <article data-execution-item={`${item.runId}:${item.itemId}`} className="execution-timeline__card execution-timeline__card--question" aria-label={item.data.delegationRef ? '子任务提问' : 'AI 提问'}>
    <header><strong>{item.data.delegationRef ? '子任务提问' : 'AI 提问'}</strong>{status && <span> · {status}</span>}</header>
    <p className="execution-timeline__question">{readableExecutionData(question.text)}</p>
    <ul className="execution-timeline__question-options" aria-label={question.multiple ? '选项（可多选）' : '选项'}>
      {question.options.map((option, index) => {
        const chosen = answer?.choices.includes(index) ?? false
        return <li key={index} data-chosen={chosen ? 'true' : 'false'}>{readableExecutionData(option.label)}
          {option.description && <small> · {readableExecutionData(option.description)}</small>}{chosen && <strong> · 你的选择</strong>}</li>
      })}
    </ul>
    {answer?.other && <p>{answer.choices.length ? '你的补充' : '你的回答'}：{readableExecutionData(answer.other)}</p>}
    {item.data.status === 'waiting' && !ended && <p className="execution-timeline__question-hint">请在输入框上方的选项卡中回答。</p>}
    {item.data.error && item.data.status !== 'answered' && <p>{readableExecutionData(item.data.error)}</p>}
  </article>
}
function OpenDraftButton({ documentId, item, subtitle, onLocateDocument }: Pick<ExecutionTimelineProps, 'onLocateDocument'> & {
  documentId: string; item: DisplayItem; subtitle?: string
}) {
  const tab = useDraftTab(documentId)
  const file = item.itemId === HTML_DRAFT_COMMIT_ITEM_ID ? item.data.targetLabel : undefined
  const bound = file && tab?.path?.replace(/\\/g, '/')
  const relative = useWorkspacePath(bound)
  const location = relative || bound || file
  const title = !file && !tab?.path ? subtitle || item.data.targetLabel : undefined
  const name = tab?.name ?? item.data.documentName
  const label = file && location !== file
    ? relative && name === item.data.documentName ? relative.replace(/\//g, ' / ') : name
    : subtitle && (file || !tab?.path) ? subtitle + ' / ' + name : name
  return <EditorLink documentId={documentId} file={!!file} label={label} location={location} title={title} onLocateDocument={onLocateDocument} />
}

// A Save As can keep the complete old relative path under a new parent folder.
function useWorkspacePath(bound?: string) {
  const root = useWorkspaceMediaSource().directory?.replace(/\\/g, '/').replace(/\/$/, '')
  return root && bound?.startsWith(root + '/') ? bound.slice(root.length + 1) : undefined
}

function CurrentDocumentResult({ item, onLocateDocument }: Pick<ExecutionTimelineProps, 'onLocateDocument'> & { item: DisplayItem }) {
  const documentId = item.data.documentId!
  const tab = useDraftTab(documentId)
  const bound = tab?.path?.replace(/\\/g, '/')
  const relative = useWorkspacePath(bound)
  if (!tab || !bound || tab.glx) return null
  const saved = item.data.saveStatus === 'saved'
  if (saved && relative && relative === item.data.targetLabel)
    return tab.dirty ? <p>本次保存已完成，当前稿另有未保存的修改。</p> : null
  return <>
    <div className="execution-timeline__group-files">
      <EditorLink documentId={documentId} file label={relative?.replace(/\//g, ' / ') || tab.name}
        location={relative || bound} onLocateDocument={onLocateDocument} />
    </div>
    {tab.dirty && <p>当前稿有未保存的修改。</p>}
  </>
}

function EditorLink({ documentId, file, label, location, title, onLocateDocument }: Pick<ExecutionTimelineProps, 'onLocateDocument'> & {
  documentId: string; file: boolean; label?: string; location?: string; title?: string
}) {
  const surface = useWorkbenchSurface()
  const [failed, setFailed] = useState(false)
  return <>
    <button type="button" className="execution-timeline__file-result" title={location || label} disabled={!onLocateDocument} onClick={async () => {
      setFailed(false)
      try {
        if (title) await onLocateDocument?.(documentId, title)
        else await onLocateDocument?.(documentId)
        // The same tab may already be active behind the conversation.
        surface?.showDocument()
      } catch { setFailed(true) }
    }}><FileText size={15} /><span>{file ? '回到编辑稿' : '打开草稿'}{label ? `：${readableExecutionData(label)}` : ''}</span><ArrowRight size={14} /></button>
    {failed && <DismissibleError message={file ? '无法打开这份文件，请检查它是否已关闭。' : '无法打开这份草稿，请检查它是否已关闭。'} onDismiss={() => setFailed(false)} />}
  </>
}
const TimelineItemCard = memo(function TimelineItemCard({ item, draftSubtitle, conversationId, facts, ended, endStatus, parentLabel, runCommitSequence, readBlob, readBody, onLocateDocument, onOpenSavedFile, onOpenHtmlReply, workflowLink, imageResults, workspaceId, imageDrafts, expanded, onExpanded, snapshotVersion, delegation }: Omit<ExecutionTimelineProps, 'projection'> & {
  imageDrafts: ImageEditDrafts
  item: DisplayItem; draftSubtitle?: string; expanded: boolean; onExpanded(open: boolean): void; conversationId: string; readBody?: ReadBody; snapshotVersion?: object
  facts: Pick<ExecutionTimelineItemFact, 'documentId' | 'application' | 'save'>; ended: boolean; endStatus?: string; parentLabel?: string; runCommitSequence?: number
}) {
  const [editingImage, setEditingImage] = useState(false)
  const nativeResultId = item.type === 'image' && item.source === 'external-mcp'
    ? item.data.resourceIds?.find(id => id.startsWith('workspace-image:')) : undefined
  const nativeImage = useMemo(() => nativeResultId && workspaceId
    ? { kind: 'workspace' as const, workspaceId, resourceId: nativeResultId } : undefined, [nativeResultId, workspaceId])
  const source = nativeImage ? '可在图片编辑面板中选择这张原图。' : item.source === 'external-mcp' ? '外部 MCP · 仅显示实际工具事实' : ''
  if (item.type === 'tool' && item.source === 'builtin' && item.data.question) return <QuestionRecord item={item} ended={ended} />
  // The tool returned when the job was accepted. The child card owns its subsequent outcome.
  const delegated = pendingJobReceipt(item) && isExecutionDelegationItem(item)
    && !!item.data.jobId && item.data.jobId === item.data.delegationChild?.jobId
  const incompleteAfterEnd = Boolean(ended && !delegated && ['running', 'executing', 'pending', 'queued', 'stopping', 'waiting', 'approval'].includes(item.data.status ?? ''))
  const fragment = item.type === 'text' && item.source === 'builtin'
    && (item.data.status === 'interrupted' || incompleteAfterEnd && endStatus !== 'completed')
  const draftId = htmlDraftDocumentId(item)
  if (draftId || isHtmlDraftNotice(item)) return <article data-execution-item={`${item.runId}:${item.itemId}`} className="execution-timeline__card execution-timeline__card--document-commit" aria-label={draftId ? item.data.label === '草稿已创建' ? '草稿' : '网页草稿' : '网页接收提示'}>
    <header><strong>{readableExecutionData(item.data.label || (draftId ? '网页草稿已创建' : '未自动打开网页'))}</strong></header>
    <ItemContent item={item} readBlob={readBlob} readBody={readBody} snapshotVersion={snapshotVersion} />
    {draftId && <OpenDraftButton documentId={draftId} item={item} subtitle={draftSubtitle} onLocateDocument={onLocateDocument} />}
  </article>
  // The final tool receipt records a denied action as failed, retaining the user's decision.
  const userDenied = item.type === 'tool' && item.source === 'builtin' && item.data.decision === 'deny'
    && (item.data.status === 'denied' || item.data.status === 'failed')
  const toolStatus = delegated ? '已委派' : userDenied ? '你已拒绝，未执行'
    : isInterruptedPreparation(item) ? '准备中断，未执行' : statusLabel(item.data.status)
  const displayedStatus = item.type === 'text' ? '' : ['run.state', 'run.end'].includes(item.type) && (endStatus ?? item.data.status) === 'completed' ? '本轮已结束'
    : item.type === 'run.state' && ended && !item.data.label ? statusLabel(endStatus) : incompleteAfterEnd ? '任务已结束' : toolStatus
  const operationItem = item.type === 'tool' || item.type === 'document.commit' || item.type === 'document.save'
  const application = ({ applied: '已应用', unchanged: '内容未变化', conflict: '应用冲突', denied: '未获应用授权', cancelled: '未应用（已取消）', failed: '应用失败' } as Record<string, string>)[facts.application ?? ''] ?? '未确认应用'
  const saving = ({ saved: '已保存', saving: '保存中', failed: '保存失败' } as Record<string, string>)[facts.save ?? ''] ?? '保存未确认'
  const heading = item.type === 'text' && item.data.applicationStatus === 'unchanged'
    ? '回复已保留，未修改当前稿'
    : readableExecutionData(item.data.label || (item.type === 'tool' ? item.data.toolName : undefined) || titles[item.type])
  const repeatedStatus = item.type === 'run.end' && (heading === displayedStatus || (heading === '执行失败' && displayedStatus === '失败'))
  const savedFile = isSavedFile(item)
  const editConflict = item.type === 'tool' && item.source === 'builtin' && facts.application === 'conflict'
    && (item.data.toolName === 'text.replace' || item.data.toolName === 'project.apply')
  const exportFailure = item.type === 'tool' && item.source === 'builtin' && item.data.toolName === 'document.export'
    && item.data.status === 'failed' && !userDenied
  const body = <>
    {nativeImage && imageResults?.readChoice && <WorkspaceImageThumbnail source={nativeImage} read={imageResults.readChoice} alt="原生 Agent 返回图片" />}
    {item.type === 'image' && item.data.jobId && imageResults && workspaceId && conversationId
      ? <ImageResultCard key={JSON.stringify([workspaceId, item.data.jobId])} api={imageResults} drafts={imageDrafts}
        refreshVersion={runCommitSequence} onEditingChange={setEditingImage}
        owner={{ workspaceId, conversationId, runId: item.runId, jobId: item.data.jobId }} />
      : <ItemContent item={item} readBlob={readBlob} readBody={readBody} snapshotVersion={snapshotVersion} onOpenHtmlReply={onOpenHtmlReply} />}
    {item.data.webSources?.length ? <ul aria-label="搜索来源">{item.data.webSources.map(source =>
      <li key={source.url}><ReplyLink href={source.url}>{source.title || source.url}</ReplyLink></li>)}</ul> : null}
    {operationItem && <dl className="execution-timeline__facts">
      {item.type === 'tool' && <><dt>工具执行</dt><dd>{['completed', 'returned'].includes(item.data.status ?? '') ? '已运行' : item.data.status === 'failed' && !userDenied ? '执行失败' : incompleteAfterEnd ? '结果未确认（任务已结束）' : toolStatus || '状态未确认'}</dd></>}
      {(facts.application !== undefined || item.type === 'document.commit') && <><dt>文档应用</dt><dd>{application}</dd></>}
      {(facts.save !== undefined || item.type === 'document.save') && <><dt>文件保存</dt><dd>{saving}</dd></>}
    </dl>}
    {facts.documentId && !facts.documentId.startsWith('workspace:') && <div>
      <LocateDocumentButton key={facts.documentId} documentId={facts.documentId} onLocateDocument={onLocateDocument}
        documentName={item.data.documentName && readableExecutionData(item.data.documentName)} />
    </div>}
    {item.data.approval && <p className="execution-timeline__approval">修改请求：{readableExecutionData(item.data.approval.summary)}
      {item.data.approval.documents.length ? ` · ${item.data.approval.documents.map(readableExecutionData).join('、')}` : ''} · {item.data.decision
        ? item.data.decision === 'allow-all' && item.data.delegationRef ? '你允许了本子任务的全部修改'
          : ({ allow: '你允许了这次修改', 'allow-all': '你允许了本任务的全部修改', deny: '你拒绝了这次修改' } as const)[item.data.decision]
        : ended || item.data.status !== 'approval' ? '等待已关闭，未提交决定' : '等待你在输入框上方批准'}</p>}
    {item.data.targetLabel && <p>对象：{readableExecutionData(item.data.targetLabel)}</p>}
    {executionDetailKeys.map(field => {
      if (nativeImage && field === 'output') return null
      const text = item.data[field], ref = item.data[`${field}Ref`]
      if (text === undefined && !ref) return null
      // Older service receipts also copied their successful status message into error.
      const receiptNote = field === 'error' && item.source === 'builtin'
        && ['draft-applied', 'written', 'saved', 'generated', 'applied-with-diagnostics'].includes(item.data.status ?? '')
      if (receiptNote && text && !ref && readBody && 'body' in item
        && item.body.parts.some(part => part.kind === 'text' && part.text === text)) return null
      const label = receiptNote ? item.data.status === 'draft-applied' ? '修改说明' : '执行说明' : detailLabels[field]
      return <section className="execution-timeline__detail" key={field} aria-label={label}><h4>{label} <small>敏感值已隐藏</small></h4>
        {ref ? <BlobContent key={ref.id} content={{ kind: 'blob', ref }} readBlob={readBlob} /> : <TextContent text={text!} />}
      </section>
    })}
    {item.parentItemId && <small>上游提供的子项{parentLabel ? ` · ${parentLabel}` : ''}</small>}
  </>
  const isCollapsible = item.type !== 'text'
  return <article data-execution-item={`${item.runId}:${item.itemId}`} className={`execution-timeline__card execution-timeline__card--${item.type.replace('.', '-')}`} aria-label={titles[item.type]}>
    {isCollapsible ? <details open={expanded} onToggle={event => { if (event.currentTarget.open !== expanded) onExpanded(event.currentTarget.open) }}>
      <summary><strong>{heading}</strong>{displayedStatus && !repeatedStatus && <span> · {editConflict ? '修改冲突' : savedFile && !item.data.offlinePage ? '已保存' : displayedStatus}</span>}
        {item.type === 'run.end' && 'body' in item && <RunTime time={item.time} startedAt={item.runStartedAt} />}</summary>
      {source && <small>{source}</small>}{item.data.toolName && <small>工具：{item.data.toolName}</small>}{(expanded || editingImage) && body}
    </details> : <><Sparkles className="execution-timeline__reply-mark" size={17} aria-hidden="true" />
      {fragment && <header><strong>回复中断，以下是已收到的片段</strong></header>}
      {heading !== titles.text && <header><strong>{heading}</strong></header>}{source && <small>{source}</small>}{body}
      <MessageTime time={item.firstTime ?? item.time} /></>}
    {(editConflict || exportFailure) && !expanded && <div role="status">
      {exportFailure && item.data.offlinePage === 'conflict' && item.data.targetLabel
        ? <>原文件已保留，{readableExecutionData(item.data.targetLabel)} 未更新。</>
        : item.data.error ? <TextContent text={item.data.error} />
        : <ItemContent item={item} readBlob={readBlob} readBody={readBody} snapshotVersion={snapshotVersion} />}
    </div>}
    {savedFile && onOpenSavedFile && <button type="button" className="execution-timeline__file-result" title={item.data.targetLabel || item.data.documentName}
      onClick={() => onOpenSavedFile(item.runId, item.itemId)}><FileText size={15} /><span>{fileActionLabel(item)}</span><ArrowRight size={14} /></button>}
    {((savedFile && onOpenSavedFile) || item.type === 'run.end') && workflowLink?.(item.runId)}
    {delegation && isExecutionDelegationItem(item) && <ExecutionDelegationCard item={item} conversationId={conversationId} delegation={delegation} />}
  </article>
}, (previous, next) =>
  sameDisplayItem(previous.item, next.item)
  && previous.expanded === next.expanded
  && previous.conversationId === next.conversationId
  && previous.facts.documentId === next.facts.documentId
  && previous.facts.application === next.facts.application
  && previous.facts.save === next.facts.save
  && previous.ended === next.ended
  && previous.endStatus === next.endStatus
  && previous.parentLabel === next.parentLabel
  && previous.draftSubtitle === next.draftSubtitle
  && previous.runCommitSequence === next.runCommitSequence
  && previous.snapshotVersion === next.snapshotVersion
  && previous.readBody === next.readBody
  && previous.readBlob === next.readBlob
  && previous.onLocateDocument === next.onLocateDocument
  && previous.workflowLink === next.workflowLink
  && previous.onOpenSavedFile === next.onOpenSavedFile
  && previous.onOpenHtmlReply === next.onOpenHtmlReply
  && previous.imageDrafts === next.imageDrafts
  && previous.imageResults === next.imageResults
  && previous.workspaceId === next.workspaceId
  && (!isExecutionDelegationItem(next.item) || previous.delegation === next.delegation))

export interface ExecutionTimelineReadingState {
  range: { start: number; end: number }; expanded: Set<string>; following: boolean; top: number
  imageDrafts?: ImageEditDrafts
  anchorKey?: string; groups?: Record<string, ExecutionTimelineGroupRange>
}
type ReadingState = ExecutionTimelineReadingState
type HistoryHit = ExecutionEventSearchPage['hits'][number]
function historySummary({ event, excerpt }: HistoryHit, previous?: HistoryHit) {
  // Excerpts may also come from a label, a blob or the middle of a longer version.
  const fullReply = event.type === 'text' && event.data.text === excerpt
  const prior = previous?.event
  const reference = fullReply && prior?.type === 'text' && prior.source === event.source && prior.runId === event.runId
    && prior.itemId === event.itemId && prior.data.text === excerpt && previous?.excerpt === excerpt
    ? `正文同事件 ${prior.sequence}` : ''
  const preview = readableExecutionData(excerpt)
  const kind = event.type !== 'text' ? titles[event.type]
    : event.data.status === 'interrupted' && event.data.label ? readableExecutionData(event.data.label)
    : event.update === 'append' ? '回复片段' : '回复快照'
  return <summary><MessageTime time={event.time} /> {kind} · 历史事件 {event.sequence}
    <span className={fullReply ? 'execution-timeline__reply-preview' : undefined}> · {reference && reference.length < preview.length ? reference : preview}</span>
  </summary>
}
function HistorySearch({ searchEvents, readBlob, onClose }: Pick<ExecutionTimelineProps, 'searchEvents' | 'readBlob'> & { onClose(): void }) {
  const [query, setQuery] = useState(''), [page, setPage] = useState<ExecutionEventSearchPage | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const ticket = useRef(0)
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const trigger = document.activeElement
    const panel = field.current?.closest('section')
    field.current?.focus({ preventScroll: true })
    return () => {
      if (panel?.contains(document.activeElement) && trigger instanceof HTMLButtonElement) {
        const target = trigger.closest('details:not([open])')?.querySelector('summary') ?? trigger
        target.focus({ preventScroll: true })
      }
    }
  }, [])
  useEffect(() => () => { ticket.current++ }, [])
  if (!searchEvents) return null
  const search = async (after = 0) => {
    const current = ++ticket.current; setBusy(true); setError('')
    try { const result = await searchEvents({ query: query.trim(), after, limit: 20 }); if (current === ticket.current) setPage(result) }
    catch { if (current === ticket.current) setError('历史暂不可搜索，请重试。') }
    finally { if (current === ticket.current) setBusy(false) }
  }
  return <section className="execution-timeline__search" aria-label="搜索全部历史" onKeyDown={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return
    event.preventDefault(); event.stopPropagation(); onClose()
  }}>
    <header><strong>搜索会话历史</strong><button type="button" onClick={onClose}>关闭搜索</button></header>
    <form onSubmit={event => { event.preventDefault(); void search() }}><input ref={field} aria-label="历史关键词" placeholder="输入关键词" value={query} maxLength={500} onChange={event => { ticket.current++; setBusy(false); setPage(null); setQuery(event.target.value) }} />
      <button type="submit" disabled={!query.trim() || busy}>{busy ? '搜索中…' : '搜索全部历史'}</button></form>
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {page && <div className="execution-timeline__hits"><p role="status">本页找到 {page.hits.length} 条历史事件{page.hasMore ? '，后面仍有记录可搜索' : '，已搜索到末尾'}。历史快照可能已被后续更新替换。</p>
      {page.hits.map((hit, index) => <details key={hit.event.eventId}>{historySummary(hit, page.hits[index - 1])}
        {(['text', ...executionDetailKeys] as const).map(field => { const ref = hit.event.data[`${field}Ref`], text = hit.event.data[field], reply = field === 'text' && hit.event.type === 'text'; return ref ? <BlobContent key={field} content={{ kind: 'blob', ref }} readBlob={readBlob} reply={reply} /> : text !== undefined ? <TextContent key={field} text={text} reply={reply} /> : null })}
      </details>)}
      {page.hasMore && <button type="button" disabled={busy} onClick={() => void search(page.cursor)}>继续搜索更后记录</button>}
    </div>}
  </section>
}
/** Adapt a complete local projection to the same explicit windows used by the host. */
function LocalTimeline({ projection, userMessages = NO_MESSAGES, readings, ...props }: ExecutionTimelineProps & { readings: Map<string, ReadingState> }) {
  const state = useRef<{ reader: ExecutionTimelineReadModel; token: object; messages: readonly ConversationMessage[]; snapshotVersion: object } | null>(null)
  const token = executionProjectionToken(projection)
  if (!state.current) state.current = { reader: new ExecutionTimelineReadModel(projection, userMessages), token, messages: userMessages, snapshotVersion: {} }
  else {
    // Public full snapshots may replace content without an event sequence change. Only a
    // real fold generation proves the per-item versions used by host window consumers.
    const plan = executionProjectionChange(projection)
    if (userMessages !== state.current.messages || token !== state.current.token && plan?.baseToken !== state.current.token) state.current.snapshotVersion = {}
    state.current.reader.update(projection, userMessages); state.current.token = token; state.current.messages = userMessages
  }
  const model = state.current.reader, saved = readings.get(projection.conversationId)
  const [request, setRequest] = useState<ExecutionTimelinePageRequest>(() => saved && !saved.following
    ? { start: saved.range.start, limit: PAGE_SIZE, anchorKey: saved.anchorKey, groups: saved.groups } : {})
  const callbacks = useMemo(() => ({
    readPage: async (input: ExecutionTimelinePageRequest) => { setRequest(input); return model.entryPage(input) },
    readGroup: async (input: Parameters<ExecutionTimelineWindowControl['readGroup']>[0]) => {
      setRequest(value => ({ ...value, groups: { ...value.groups, [input.key]: input } }))
      return model.groupPage(input)
    },
    readBody: async (input: ExecutionTimelineBodyRequest) => model.readBody(input),
  }), [model])
  const page = model.entryPage(request)
  return <ControlledTimeline {...props} window={{ page, ...callbacks }} readings={readings} snapshotVersion={state.current.snapshotVersion} />
}

function useLayoutVersion(values: readonly unknown[]): object {
  const current = useRef<{ values: readonly unknown[]; version: object } | null>(null)
  if (!current.current || current.current.values.length !== values.length || values.some((value, index) => value !== current.current!.values[index])) {
    current.current = { values, version: {} }
  }
  return current.current.version
}
function timelineItems(node: HTMLElement): HTMLElement[] {
  // Only direct rows participate in this grid. A group can contain hundreds of
  // descendants, including other timelines with their own scroll positions.
  return [...node.children].filter((item): item is HTMLElement => item.hasAttribute('data-execution-item'))
}
function readingContent(row: HTMLElement) {
  // Completion and interruption can insert a heading above a long reply.
  // Keep the text under the reader's eyes in place when that happens.
  const body = row.classList.contains('execution-timeline__card--text')
    ? row.querySelector(':scope > .execution-timeline__content') : null
  return body ?? row
}
function firstVisibleBlock<T extends Element>(rows: ArrayLike<T>, viewportTop: number) {
  let start = 0, end = rows.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (rows[middle].getBoundingClientRect().bottom <= viewportTop) start = middle + 1
    else end = middle
  }
  return rows[start]
}
// The task label above the main transcript can disappear while a reader is scrolled up.
// Nested child transcripts keep their own coordinate system.
function readingFrame(host: HTMLElement) {
  const panel = host.parentElement
  return panel?.classList.contains('execution-assistant__main') ? panel : host
}
function readingAnchor(node: HTMLElement, host: HTMLElement) {
  const viewportTop = host.getBoundingClientRect().top
  const first = firstVisibleBlock(timelineItems(node), viewportTop)
  if (!first) return null
  const frame = readingFrame(host)
  const origin = frame === host ? viewportTop : frame.getBoundingClientRect().top
  const content = readingContent(first)
  const top = content.getBoundingClientRect().top
  // Rewrapping earlier paragraphs can move the reader by many lines within one reply.
  const block = top < viewportTop && content.classList.contains('execution-reply') && content.children.length > 1
    ? firstVisibleBlock(content.children, viewportTop) : undefined
  return { key: first.dataset.executionItem!, offset: top - origin,
    block: block && { node: block, offset: block.getBoundingClientRect().top - origin } }
}
function ControlledTimeline({ window: control, readBlob, onLocateDocument, onOpenSavedFile, onOpenHtmlReply, imageResults, workspaceId, latestRequest, messageReferences, workflowLink, previewRun,
  searchEvents, historySearchOpen, onHistorySearchClose, onFirstVisible, readings, snapshotVersion, delegation, emptyContent, continuationNotice }: ExecutionTimelineWindowProps & { readings: Map<string, ReadingState>; snapshotVersion?: object }) {
  const page = control.page
  const groupEpoch = useMemo(() => ({}), [snapshotVersion, page.userHistoryRevision, page.userHistoryOffset])
  const currentGroupEpoch = useRef(groupEpoch); currentGroupEpoch.current = groupEpoch
  const [groupPages, setGroupPages] = useState<Map<string, { page: ExecutionTimelineGroupPage; epoch: object }>>(() => new Map())
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const saved = readings.get(page.conversationId)
  const [imageDrafts] = useState<ImageEditDrafts>(() => saved?.imageDrafts ?? new Map())
  const [expanded, setExpanded] = useState<Set<string>>(() => saved?.expanded ?? new Set()), [following, setFollowing] = useState(saved?.following ?? true)
  const [localSearchOpen, setLocalSearchOpen] = useState(false)
  const region = useRef<HTMLElement>(null), scroller = useRef<HTMLElement | null>(null), follow = useRef(saved?.following ?? true)
  const probeVisibility = useRef<() => void>(() => {})
  const cursor = useRef(page.cursor), ticket = useRef(0), anchor = useRef<ReturnType<typeof readingAnchor>>(null)
  const snapshot = useRef(snapshotVersion)
  if (snapshot.current !== snapshotVersion) cursor.current = page.cursor
  snapshot.current = snapshotVersion
  const prepend = useRef<{ height: number; top: number } | null>(null), top = useRef(saved?.top ?? 0), latestSeen = useRef<typeof latestRequest>(undefined)
  const pageRef = useRef(page), expandedRef = useRef(expanded), followingRef = useRef(following)
  const groupRanges = useRef<Record<string, ExecutionTimelineGroupRange>>({})
  pageRef.current = page; expandedRef.current = expanded; followingRef.current = following
  cursor.current = Math.max(cursor.current, page.cursor)
  useEffect(() => {
    const keys = new Set(page.entries.filter(entry => entry.kind === 'tools').map(entry => entry.key))
    setGroupPages(value => {
      const retained = new Map([...value].filter(([key, group]) => keys.has(key) && group.page.cursor === page.cursor && group.epoch === groupEpoch))
      return retained.size === value.size ? value : retained
    })
  }, [page, groupEpoch])
  useEffect(() => { ++ticket.current; setBusy(false); setError('') }, [groupEpoch])
  useEffect(() => () => { ++ticket.current; readings.set(pageRef.current.conversationId, {
    range: { start: pageRef.current.start, end: pageRef.current.end }, expanded: expandedRef.current, following: followingRef.current, top: top.current,
    ...(imageDrafts.size > 0 && { imageDrafts }),
    anchorKey: pageRef.current.anchorKey, groups: groupRanges.current,
  }) }, [readings, imageDrafts])
  const visibleEntries = useMemo(() => page.entries.map(entry => {
    const cached = entry.kind === 'tools' ? groupPages.get(entry.key) : undefined
    return cached?.page.cursor === page.cursor && cached.epoch === groupEpoch ? cached.page : entry
  }), [page, groupPages, groupEpoch])
  // A live tab describes today’s draft, not the historical tool result. Surface
  // it once at the latest visible edit or save for that exact document.
  const liveResults = useMemo(() => {
    const latest = new Map<string, { key: string; item: DisplayItem }>()
    for (const group of visibleEntries) {
      if (group.kind !== 'tools' || group.source !== 'builtin') continue
      for (const item of group.items) {
        const data = item.data
        if (item.type === 'tool' && data.status === 'draft-applied' && data.applicationStatus === 'applied'
          && (data.toolName === 'file.patch' || data.toolName === 'file.write') && data.documentId)
          latest.set(data.documentId, { key: group.key, item })
      }
      for (const item of group.files) {
        const id = item.data.documentId
        if (id && item.data.toolName === 'file.save' && (latest.get(id)?.item.sequence ?? -1) < item.sequence)
          latest.set(id, { key: group.key, item })
      }
    }
    // A creation card already provides its own editor link and current state.
    for (const entry of visibleEntries) {
      const id = entry.kind === 'item' && htmlDraftDocumentId(entry.item)
      if (id && latest.get(id)?.item.data.toolName === 'file.write') latest.delete(id)
    }
    const grouped = new Map<string, DisplayItem[]>()
    for (const { key, item } of latest.values()) {
      const results = grouped.get(key) ?? []
      results.push(item)
      grouped.set(key, results)
    }
    return grouped
  }, [visibleEntries])
  const draftLabels = useMemo(() => {
    const drafts = visibleEntries.flatMap(entry => {
      if (entry.kind !== 'item' || !htmlDraftDocumentId(entry.item)) return []
      const { itemId, data: { documentName: name, targetLabel } } = entry.item
      if (!name || !targetLabel) return []
      return [{ item: entry.item, name, path: itemId === HTML_DRAFT_COMMIT_ITEM_ID ? targetLabel : '', replyTitle: targetLabel }]
    })
    const labels = distinguishFileFolders(drafts, '工作空间根目录')
    return new Map(drafts.map(({ item }, index) => [item, labels[index]]))
  }, [visibleEntries])
  const fileLabels = useMemo(() => {
    // Repeated saves to one location are one file, even across tool groups.
    const names = new Map<string, string>()
    for (const entry of visibleEntries) if (entry.kind === 'tools') {
      for (const { data } of entry.files) if (data.targetLabel && data.documentName) names.set(data.targetLabel, data.documentName)
    }
    const files = Array.from(names, ([path, name]) => ({ path, name }))
    const folders = distinguishFileFolders(files, '工作空间根目录')
    files.forEach(({ path, name }, i) => { if (folders[i]) names.set(path, `${folders[i]} / ${name}`) })
    return names
  }, [visibleEntries])
  groupRanges.current = Object.fromEntries(visibleEntries.filter((entry): entry is ExecutionTimelineGroupPage => entry.kind === 'tools')
    .map(entry => [entry.key, { itemStart: entry.itemStart, itemLimit: PAGE_SIZE, fileStart: entry.fileStart, fileLimit: PAGE_SIZE }]))
  const facts = useMemo(() => new Map([...page.itemFacts, ...visibleEntries.flatMap(entry => entry.kind === 'tools' ? entry.itemFacts : [])]
    .map(fact => [JSON.stringify([fact.runId, fact.itemId]), fact])), [page.itemFacts, visibleEntries])
  const activityText = page.end === page.total && (page.activity.busy || page.activity.waitingRuns > 0)
    ? [page.status, page.activity.activeRuns ? `${page.activity.activeRuns} 个任务进行中` : '', page.activity.waitingRuns ? `${page.activity.waitingRuns} 个任务等待你的选择` : '',
      page.activity.externalTools ? `${page.activity.externalTools} 个外部工具未结束` : ''].filter(Boolean).join(' · ') : ''
  // Window producers stamp every changed item with its durable event sequence. Full
  // public snapshots additionally carry a local epoch, since they need not use it.
  // Compare only mounted content/facts and rendered page controls, never the cursor.
  const preview = page.end === page.total && previewRun?.input.conversationId === page.conversationId ? previewRun : undefined
  const layoutValues: unknown[] = [snapshotVersion, page.start, page.end, page.total, following, error, continuationNotice, activityText, preview?.previewDeltas,
    historySearchOpen ?? localSearchOpen, Boolean(onOpenSavedFile), Boolean(onOpenHtmlReply), Boolean(onLocateDocument), imageResults, workspaceId,
    delegation?.interaction.selected[page.conversationId]]
  const itemLayout = (item: ExecutionTimelineWindowItem) => {
    const fact = facts.get(JSON.stringify([item.runId, item.itemId]))!
    layoutValues.push(item.runId, item.itemId, item.sequence, item.body.sequence, item.type, item.data.label, item.data.status,
      expanded.has(`${item.runId}:${item.itemId}`), fact.documentId, fact.application, fact.save, fact.ended, fact.endStatus,
      fact.parent?.type, fact.parent?.label, fact.runCommitSequence)
  }
  for (const entry of visibleEntries) {
    if (entry.kind === 'message') layoutValues.push('message', entry.message.messageId, entry.message.text)
    else if (entry.kind === 'item') itemLayout(entry.item)
    else {
      const open = expanded.has(entry.key)
      layoutValues.push('tools', entry.key, entry.summary, entry.source, entry.runEnd?.time, entry.runEnd?.startedAt, open)
      if (open) { layoutValues.push(entry.itemStart, entry.itemEnd, entry.itemCount); entry.items.forEach(itemLayout) }
      if (onOpenSavedFile) {
        layoutValues.push(entry.fileStart, entry.fileEnd, entry.fileCount)
        for (const item of entry.files) layoutValues.push(item.runId, item.itemId, item.data.documentName, item.data.targetLabel)
      }
    }
  }
  const layoutVersion = useLayoutVersion(layoutValues)
  const requestPage = async (input: Parameters<ExecutionTimelineWindowControl['readPage']>[0]) => {
    const current = ++ticket.current; setBusy(true); setError('')
    try {
      const next = await control.readPage(input)
      if (current === ticket.current && next.cursor >= cursor.current) cursor.current = next.cursor
    } catch { if (current === ticket.current) setError('历史暂不可读取，可以重试。') }
    finally { if (current === ticket.current) setBusy(false) }
  }
  const requestGroup = async (group: ExecutionTimelineGroupPage, files = false, earlier = false) => {
    const current = ++ticket.current, requestedEpoch = groupEpoch; setBusy(true); setError('')
    try {
      const next = await control.readGroup({ key: group.key,
        itemStart: files ? group.itemStart : earlier ? Math.max(0, group.itemStart - PAGE_SIZE) : group.itemEnd, itemLimit: PAGE_SIZE,
        fileStart: files ? earlier ? Math.max(0, group.fileStart - PAGE_SIZE) : group.fileEnd : group.fileStart, fileLimit: PAGE_SIZE })
      if (current === ticket.current && currentGroupEpoch.current === requestedEpoch && next.cursor >= cursor.current) {
        setGroupPages(value => new Map(value).set(next.key, { page: next, epoch: requestedEpoch }))
      }
    } catch { if (current === ticket.current) setError('工具组暂不可读取，可以重试。') }
    finally { if (current === ticket.current) setBusy(false) }
  }
  const toggled = useRef(false)
  const toggle = (key: string, open: boolean) => {
    toggled.current = true
    setExpanded(value => { const next = new Set(value); if (open) next.add(key); else next.delete(key); return next })
  }
  const observe = () => {
    const host = scroller.current, node = region.current
    if (!host?.clientHeight || !node) return
    top.current = host.scrollTop
    // scrollTop may be fractional, but the heights are rounded to CSS pixels.
    // Even one line of intentional upward scrolling should pause the stream.
    follow.current = pageRef.current.end >= pageRef.current.total && host.scrollHeight - host.scrollTop - host.clientHeight <= 1
    setFollowing(follow.current)
    probeVisibility.current()
    if (follow.current) { anchor.current = null; return }
    anchor.current = readingAnchor(node, host)
  }
  useEffect(() => {
    const node = region.current, host = node?.closest<HTMLElement>('.execution-assistant__history') ?? node?.parentElement
    scroller.current = host ?? null
    if (!node || !host) return
    host.scrollTop = follow.current ? host.scrollHeight : saved?.top ?? 0
    host.addEventListener('scroll', observe, { passive: true })
    return () => { host.removeEventListener('scroll', observe); scroller.current = null }
  }, [])
  const maintainReadingPosition = () => {
    const host = scroller.current, timeline = region.current
    if (!host || !timeline || prepend.current) return
    if (follow.current) host.scrollTop = host.scrollHeight
    else if (anchor.current) {
      const item = timelineItems(timeline).find(node => node.dataset.executionItem === anchor.current!.key)
      if (!item) return
      const { block, offset } = anchor.current
      const target = block && item.contains(block.node) ? block : { node: readingContent(item), offset }
      host.scrollTop += target.node.getBoundingClientRect().top - readingFrame(host).getBoundingClientRect().top - target.offset
    }
  }
  useLayoutEffect(() => {
    const host = scroller.current
    // Expanding a receipt is a reading action. Measure the new distance to the end
    // before auto-follow can move the selected heading out of the viewport.
    if (toggled.current) { toggled.current = false; observe(); return }
    if (host && prepend.current) { host.scrollTop = prepend.current.top + host.scrollHeight - prepend.current.height; prepend.current = null }
    else maintainReadingPosition()
  }, [layoutVersion])
  // Reflow after moving the assistant or reopening its transcript must retain
  // the reader's anchor, including replies received while the card was closed.
  useEffect(() => {
    const host = scroller.current, timeline = region.current
    if (!host || typeof ResizeObserver === 'undefined' || !timeline) return
    const resize = new ResizeObserver(entries => {
      if (!host.clientHeight) return
      if (entries.some(entry => entry.target === host)) timeline.style.setProperty('--timeline-viewport', `${host.clientHeight}px`)
      maintainReadingPosition()
      probeVisibility.current()
    })
    resize.observe(timeline)
    resize.observe(host)
    return () => resize.disconnect()
  }, [])
  const latest = () => { follow.current = true; setFollowing(true); anchor.current = null; void requestPage({}) }
  const newer = page.total - page.end
  const latestLabel = newer > 0 ? `回到最新（${newer} 条新记录）` : '回到最新'
  useLayoutEffect(() => {
    if (!latestRequest || latestRequest === latestSeen.current || latestRequest.conversationId !== page.conversationId) return
    latestSeen.current = latestRequest; latest()
  }, [latestRequest, page.conversationId])
  useEffect(() => { if (imageResults && workspaceId && page.conversationId) void imageResults.list({ workspaceId, conversationId: page.conversationId }).catch(() => {}) }, [imageResults, workspaceId, page.conversationId])
  const observed = useRef(new Set<string>())
  const firstVisibleCallback = useRef(onFirstVisible); firstVisibleCallback.current = onFirstVisible
  useEffect(() => {
    if (!firstVisibleCallback.current) { probeVisibility.current = () => {}; return }
    const candidates = visibleEntries.flatMap(entry => entry.kind === 'item' ? [entry.item] : entry.kind === 'tools' && expanded.has(entry.key) ? entry.items : [])
      .filter(item => !observed.current.has(item.taskId) && (item.type === 'text' || item.type === 'edit') && item.body.parts.some(part => part.kind === 'text' && part.text.trim()))
    let frames: { first: number; second?: number } | undefined
    const schedule = () => {
      if (frames || !candidates.some(item => !observed.current.has(item.taskId))) return
      const pending = { first: 0, second: undefined as number | undefined }; frames = pending
      pending.first = requestAnimationFrame(() => { pending.second = requestAnimationFrame(() => {
        frames = undefined
        const host = scroller.current, parent = region.current
        if (!host || !parent) return
        const viewport = host.getBoundingClientRect(), cards = new Map([...parent.querySelectorAll<HTMLElement>('.execution-timeline__card[data-execution-item]')].map(node => [node.dataset.executionItem, node]))
        for (const item of candidates) {
          if (observed.current.has(item.taskId)) continue
          const content = [...cards.get(`${item.runId}:${item.itemId}`)?.querySelectorAll<HTMLElement>('.execution-timeline__content') ?? []].find(node => node.textContent?.trim())
          if (!content) continue
          const bounds = content.getBoundingClientRect()
          if (bounds.width <= 0 || bounds.height <= 0 || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) continue
          observed.current.add(item.taskId); firstVisibleCallback.current?.(item.taskId, item.itemId, captureRendererTiming())
        }
      }) })
    }
    probeVisibility.current = schedule; schedule()
    return () => {
      probeVisibility.current = () => {}
      if (frames) { cancelAnimationFrame(frames.first); if (frames.second !== undefined) cancelAnimationFrame(frames.second) }
    }
  }, [layoutVersion, Boolean(onFirstVisible)])
  const draftRuns = new Set(visibleEntries.flatMap(entry => entry.kind === 'item' && htmlDraftDocumentId(entry.item) ? [entry.item.runId] : []))
  const card = (item: ExecutionTimelineWindowItem, listedFiles?: Set<string>) => {
    const key = `${item.runId}:${item.itemId}`, fact = facts.get(JSON.stringify([item.runId, item.itemId]))!
    // Interrupted attempts can have metadata for both channels even when one never produced content.
    if ((item.type === 'text' || item.type === 'reasoning') && item.data.status === 'interrupted'
      && !item.body.parts.some(part => part.kind === 'blob' || part.total > 0)) return null
    const answer = item.type === 'text' && item.source === 'builtin' && fact.endStatus === 'completed'
      && !item.parentItemId && !draftRuns.has(item.runId)
      && (!item.data.label || item.data.label === '最终回答' || item.data.label === '回复')
      && (!item.data.status || item.data.status === 'completed')
    return <TimelineItemCard key={key} item={item} draftSubtitle={draftLabels.get(item)} conversationId={page.conversationId} facts={fact} ended={fact.ended} endStatus={fact.endStatus}
      parentLabel={fact.parent ? readableExecutionData(fact.parent.label || titles[fact.parent.type]) : undefined} runCommitSequence={fact.runCommitSequence}
      readBlob={readBlob} readBody={control.readBody} onLocateDocument={onLocateDocument} onOpenSavedFile={listedFiles?.has(item.itemId) ? undefined : onOpenSavedFile}
      workflowLink={workflowLink} onOpenHtmlReply={answer ? onOpenHtmlReply : undefined}
      imageDrafts={imageDrafts}
      imageResults={imageResults} workspaceId={workspaceId} expanded={expanded.has(key)} onExpanded={open => toggle(key, open)} snapshotVersion={snapshotVersion}
      delegation={isExecutionDelegationItem(item) ? delegation : undefined} />
  }
  return <><section ref={region} className="execution-timeline" aria-label="任务过程" aria-busy={page.activity.busy || busy || control.busy}>
    {searchEvents && historySearchOpen === undefined && !localSearchOpen && <button type="button" onClick={() => setLocalSearchOpen(true)}>搜索历史</button>}
    {searchEvents && (historySearchOpen ?? localSearchOpen) && <HistorySearch searchEvents={searchEvents} readBlob={readBlob} onClose={historySearchOpen === undefined ? () => setLocalSearchOpen(false) : onHistorySearchClose ?? (() => {})} />}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {page.start > 0 && <button type="button" disabled={busy} onClick={() => {
      const host = scroller.current; if (host) prepend.current = { height: host.scrollHeight, top: host.scrollTop }
      follow.current = false; setFollowing(false); void requestPage({ start: Math.max(0, page.start - PAGE_SIZE), limit: PAGE_SIZE })
    }}>读取更早记录（前面还有 {page.start} 条）</button>}
    {page.total === 0 && !preview && (emptyContent ?? <p className="execution-timeline__empty">当前会话暂无消息</p>)}
    {visibleEntries.map(entry => {
      if (entry.kind === 'message') return <article className="execution-assistant__user-message" aria-label="用户消息" key={entry.message.messageId}
        data-execution-item={`message:${entry.message.messageId}`}>
        <p>{entry.message.text}</p>{messageReferences?.(entry.message.messageId)}<MessageTime time={entry.message.createdAt} /></article>
      if (entry.kind === 'item') return card(entry.item)
      // Tools and saved files page independently. Keep one action per visible receipt.
      const endStatus = entry.runEnd && entry.source === 'builtin' ? entry.itemFacts[0]?.endStatus : undefined
      const listedFiles = expanded.has(entry.key) && entry.files.length ? new Set(entry.files.map(file => file.itemId)) : undefined
      return <article key={entry.key} className="execution-timeline__tool-group" data-execution-item={`${entry.runId}:${entry.firstItemId}`} aria-label="工具组">
        <details open={expanded.has(entry.key)} onToggle={event => { if (event.currentTarget.open !== expanded.has(entry.key)) toggle(entry.key, event.currentTarget.open) }}>
          <summary>{entry.summary}{endStatus && endStatus !== 'completed' && <strong>{statusLabel(endStatus)}</strong>}
            {entry.source === 'external-mcp' && <small>外部 MCP</small>}{entry.runEnd && <RunTime {...entry.runEnd} />}</summary>
          {expanded.has(entry.key) && <div className="execution-timeline__group-details">{entry.items.map(item => card(item, listedFiles))}
            {entry.itemStart > 0 && <button type="button" disabled={busy} onClick={() => void requestGroup(entry, false, true)}>读取组内更早记录</button>}
            {entry.itemEnd < entry.itemCount && <button type="button" disabled={busy} onClick={() => void requestGroup(entry)}>读取组内后续记录（剩余 {entry.itemCount - entry.itemEnd} 条）</button>}
          </div>}
        </details>
        {entry.files.length > 0 && onOpenSavedFile && <div className="execution-timeline__group-files">{entry.files.map(item =>
          <button type="button" className="execution-timeline__file-result" key={item.itemId} title={item.data.targetLabel || item.data.documentName}
            onClick={() => onOpenSavedFile(item.runId, item.itemId)}>
            {entry.fileCount === 1 && <FileText size={15} aria-hidden="true" />}{fileActionLabel(item, fileLabels.get(item.data.targetLabel ?? '') || item.data.documentName || '已保存文件')}
            {entry.fileCount === 1 && <ArrowRight size={14} aria-hidden="true" />}
          </button>)}
          {workflowLink?.(entry.runId)}
          {entry.fileStart > 0 && <button type="button" disabled={busy} onClick={() => void requestGroup(entry, true, true)}>读取更早已保存文件</button>}
          {entry.fileEnd < entry.fileCount && <button type="button" disabled={busy} onClick={() => void requestGroup(entry, true)}>读取后续已保存文件（剩余 {entry.fileCount - entry.fileEnd} 个）</button>}
        </div>}
        {onLocateDocument && liveResults.get(entry.key)?.map(item =>
          <CurrentDocumentResult key={item.data.documentId} item={item} onLocateDocument={onLocateDocument} />)}
      </article>
    })}
    {preview && <ExecutionPreviewFacts key={preview.runId} run={preview} />}
    {activityText && <p className="execution-timeline__activity"><span role="status" aria-live="polite" aria-atomic="true">{activityText}</span>
      {page.activityStartedAt && page.activity.activeRuns + page.activity.waitingRuns <= 1
        ? <LiveRunTime key={page.activityStartedAt} startedAt={page.activityStartedAt} /> : null}</p>}
    {page.end < page.total && <button type="button" disabled={busy} onClick={() => { follow.current = false; setFollowing(false); void requestPage({ start: page.end, limit: PAGE_SIZE }) }}>读取更后记录</button>}
  </section>
    {!following && <div className="execution-timeline__navigation">
      <button type="button" className="execution-timeline__latest" aria-label={latestLabel} title={latestLabel} onClick={latest}>
        <ArrowDown size={16} aria-hidden="true" />
        {newer > 0 && <span aria-hidden="true">{newer > 99 ? '99+' : newer}</span>}
      </button>
    </div>}
  </>
}

/** A read-only view. Pagination, expansion and scrolling never replay a tool or focus the composer. */
export function ExecutionTimeline(props: ExecutionTimelineProps | ExecutionTimelineWindowProps) {
  const latestCopy = useRef<CopyRequest | null>(null)
  const readings = useRef(new Map<string, ReadingState>())
  const readingStates = props.readingStates ?? readings.current
  const searchEvents = useMemo<ExecutionTimelineProps['searchEvents']>(() => props.searchEvents ? async input => {
    const page = await props.searchEvents!(input)
    return { ...page, hits: page.hits.filter(hit => hit.event.type !== 'usage') }
  } : undefined, [props.searchEvents])
  return <CurrentReplyCopy.Provider value={latestCopy}>
    {'window' in props
      ? <ControlledTimeline key={props.window.page.conversationId} {...props} searchEvents={searchEvents} readings={readingStates} />
      : <LocalTimeline key={props.projection.conversationId} {...props} searchEvents={searchEvents} readings={readingStates} />}
  </CurrentReplyCopy.Provider>
}
