import { DismissibleError } from '../ui/DismissibleError'
import { distinguishTabNames } from '../lessonWorkspace/view/workspaceFileLabels'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { suggestedImageFrame } from '../../core/v2/glxImage'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { blocksForPage } from '../../core/v2/guolingProject'
import { originalImageExtension } from '../../shared/document/fileResourceMime'
import { isHtmlDocument } from '../../shared/workbench/htmlDocumentExport'
import { workspaceFormatMatches } from '../../shared/workbench/workspaceLinks'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { applyDocumentModelUpdate } from '../../shared/workbench/documentModelUpdate'
import { mapHtmlAuthorFieldTarget, targetFootprint } from '../../core/tools/ToolTargets'
import type { ImageApplyCapture, ImageInsertionFrame, ImageResultOwner, ImageResultsDesktopAPI, ImageResultView } from '../../shared/workbench/imageResultsDesktop'
import { workbenchSelection } from './SelectionContextController'
import './imageResultCard.css'

const labels = { preparing: '准备中', running: '图片请求进行中', ready: '图片已生成', unapplied: '已生成，停止后尚未应用', stopped: '已停止', unknown: '结果未知；不会自动重发', failed: '图片请求失败' }
const billingLabels = { metered: '按量付费', 'token-plan': 'Token Plan', subscription: '订阅', prepaid: '预付费', unknown: '未知' }
function parseFrame(values: Record<'x' | 'y' | 'width' | 'height', string>): ImageInsertionFrame | null {
  if (Object.values(values).some(value => !value.trim())) return null
  const frame = { x: Number(values.x), y: Number(values.y), width: Number(values.width), height: Number(values.height) }
  return Object.values(frame).every(Number.isFinite) && frame.width > 0 && frame.height > 0 ? frame : null
}
export type ImageEditDrafts = Map<string, { resourceId: string; prompt: string }>
export function ImageResultCard({ api, owner, refreshVersion, documents = window.desktopAPI?.documents, drafts, onEditingChange }: {
  api: ImageResultsDesktopAPI; owner: ImageResultOwner; refreshVersion?: number; documents?: DocumentHostAPI
  drafts?: ImageEditDrafts
  onEditingChange?(active: boolean): void
}) {
  const [view, setView] = useState<ImageResultView>(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState(''), [reload, setReload] = useState(0)
  const [available, setAvailable] = useState<DocumentSnapshot[]>([])
  const tabs = useWorkspaceMediaSource().workbookTabs?.tabs
  const previousTabs = useRef(tabs)
  const readOpenedTarget = useRef<((id: string) => void) | null>(null)
  const [destination, setDestination] = useState<{ documentId: string; epoch: string }>()
  const [pageId, setPageId] = useState(''), [blockId, setBlockId] = useState('')
  const identity = JSON.stringify(owner)
  const [resourceId, setResourceId] = useState(() => drafts?.get(identity)?.resourceId ?? '')
  const [prompt, setPrompt] = useState(() => drafts?.get(identity)?.prompt ?? ''), [preview, setPreview] = useState<string>()
  const [frameValues, setFrameValues] = useState({ x: '', y: '', width: '', height: '' })
  const retryApply = useRef<Parameters<ImageResultsDesktopAPI['apply']>[0] | null>(null)
  const retryEdit = useRef<{ input: Parameters<ImageResultsDesktopAPI['edit']>[0]; changed: boolean } | null>(null)
  const previewGeneration = useRef(0)
  const [retryKind, setRetryKind] = useState<'apply' | 'edit' | null>(null)
  useSyncExternalStore(workbenchSelection.subscribe, workbenchSelection.readVersion)
  // The conversation can unmount while the user checks another chat. Only keep unsent text.
  useEffect(() => {
    if (!drafts) return
    if (prompt && resourceId && (!retryEdit.current || retryEdit.current.changed)) drafts.set(identity, { resourceId, prompt })
    else drafts.delete(identity)
  }, [identity, drafts, resourceId, prompt, retryKind])
  useEffect(() => {
    let alive = true
    const refresh = () => { void api.read(owner).then(value => { if (alive) { setReadError(''); setView(value); setResourceId(current => value.job.resources.some(item => item.resourceId === current) ? current : value.job.resources[0]?.resourceId ?? '') } }).catch(cause => { if (alive) setReadError(cause instanceof Error && cause.message ? cause.message : '暂时无法读取图片成果。') }) }
    const stop = api.subscribe(event => { if (event.job.jobId === owner.jobId && event.conversationId === owner.conversationId && event.workspaceId === owner.workspaceId) refresh() })
    refresh(); return () => { alive = false; stop() }
  }, [api, identity, refreshVersion, reload])
  // A pending or interrupted request can be viewed without loading any open manuscripts.
  const hasImages = Boolean(view?.job.resources.length)
  useEffect(() => {
    if (!documents || !hasImages) return
    let alive = true
    const available = new Map<string, DocumentSnapshot>(), observed = new Map<string, { epoch: string; sequence: number }>()
    const closed = new Set<string>(), reading = new Set<string>(), readAgain = new Set<string>()
    const epochKey = (id: string, epoch: string) => JSON.stringify([id, epoch])
    const publish = () => { if (alive) setAvailable([...available.values()].filter(item => item.model.resources.glx || isHtmlDocument(item))) }
    const accept = (snapshot: DocumentSnapshot) => {
      if (!alive || snapshot.model.kind !== 'text' || closed.has(epochKey(snapshot.documentId, snapshot.epoch))) return
      const seen = observed.get(snapshot.documentId), previous = available.get(snapshot.documentId)
      if (seen && seen.epoch !== snapshot.epoch && !closed.has(epochKey(snapshot.documentId, seen.epoch))) return
      if (snapshot.sequence !== undefined && previous?.epoch === snapshot.epoch && previous.sequence !== undefined && snapshot.sequence < previous.sequence) return
      if (snapshot.sequence !== undefined && seen?.epoch === snapshot.epoch && snapshot.sequence < seen.sequence) { refresh(snapshot.documentId); return }
      available.set(snapshot.documentId, snapshot)
      if (!seen || seen.epoch !== snapshot.epoch || snapshot.sequence !== undefined && snapshot.sequence > seen.sequence)
        observed.set(snapshot.documentId, { epoch: snapshot.epoch, sequence: snapshot.sequence ?? -1 })
      publish()
    }
    const refresh = (id: string) => {
      if (reading.has(id)) { readAgain.add(id); return }
      reading.add(id)
      void documents.read(id).then(accept).catch(() => {}).finally(() => {
        reading.delete(id)
        if (alive && readAgain.delete(id)) refresh(id)
      })
    }
    readOpenedTarget.current = id => {
      if (!available.has(id) && !reading.has(id)) refresh(id)
    }
    void documents.list().then(values => { for (const value of values) accept(value) }).catch(() => {})
    const stop = documents.subscribe(event => {
      if (!alive) return
      if (event.type === 'closed') {
        closed.add(epochKey(event.documentId, event.epoch)); readAgain.delete(event.documentId)
        if (available.get(event.documentId)?.epoch === event.epoch) { available.delete(event.documentId); publish() }
        return
      }
      if (event.type === 'changed') { accept(event.snapshot); return }
      const head = event.head, previous = available.get(head.documentId), seen = observed.get(head.documentId)
      if (closed.has(epochKey(head.documentId, head.epoch)) || seen?.epoch === head.epoch && head.sequence < seen.sequence
        || previous && previous.epoch !== head.epoch) return
      observed.set(head.documentId, { epoch: head.epoch, sequence: head.sequence })
      if (head.kind !== 'text') { if (previous) { available.delete(head.documentId); publish() }; return }
      if (!previous) { refresh(head.documentId); return }
      const { kind: _kind, projectId: _projectId, ...facts } = head
      if (event.type === 'state') {
        if (previous.revision !== head.revision || previous.sequence === undefined || head.sequence > previous.sequence + 1) { refresh(head.documentId); return }
        accept({ ...previous, ...facts })
      } else {
        if (previous.revision !== event.baseRevision || previous.sequence !== event.baseSequence) {
          if (previous.sequence === undefined || head.sequence > previous.sequence) refresh(head.documentId)
          return
        }
        try { accept({ ...facts, model: applyDocumentModelUpdate(previous.model, event.model) }) }
        catch { refresh(head.documentId) }
      }
    })
    return () => { alive = false; readOpenedTarget.current = null; stop() }
  }, [documents, hasImages])
  // Opening an existing file attaches a session without emitting a document change.
  useEffect(() => {
    const previous = previousTabs.current
    previousTabs.current = tabs
    if (!tabs || tabs === previous) return
    const known = new Set(previous?.map(tab => tab.documentId))
    for (const tab of tabs) {
      if (tab.kind === 'document' && tab.documentId && !known.has(tab.documentId)
        && (tab.glx || workspaceFormatMatches(tab.name, 'html'))) readOpenedTarget.current?.(tab.documentId)
    }
  }, [tabs])
  useEffect(() => { ++previewGeneration.current; setPreview(undefined); return () => { ++previewGeneration.current } }, [resourceId])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const documentNames = useMemo(() => distinguishTabNames(available.map(({ binding }) => binding.kind === 'file'
    ? { name: binding.path.split(/[\\/]/).pop() || binding.path, path: binding.path }
    : { name: binding.suggestedName, path: '' })), [available])
  const selected = available.find(value => value.documentId === destination?.documentId && value.epoch === destination.epoch)
  // Collapsing an active card must preserve its target, draft and pending action ID.
  const editing = Boolean(prompt || selected || retryKind || busy)
  useEffect(() => { onEditingChange?.(editing) }, [editing, onEditingChange])
  const documentId = selected?.documentId ?? ''
  const model = selected?.model
  const project = useMemo(() => {
    if (!model?.resources.glx) return null
    try { return modelToProjectData(model) } catch { return null }
  }, [model])
  const page = project?.deck.pages.find(item => item.id === pageId)
  const pictures = useMemo(() => {
    if (!project || !page) return []
    // Match the layer panel's top-to-bottom numbering, including non-image layers.
    return blocksForPage(project, page.id).reverse().flatMap((block, index) => {
      if (block.pageId !== page.id || !originalImageExtension(block.path)) return []
      const name = block.name || (/^files\/[\da-f-]{36}\./i.test(block.path) ? '' : block.path.split('/').pop())
      const heading = name ? `${index + 1} · ${name}` : `图层 ${index + 1}`
      return [{ block, label: `${heading} · X ${block.frame.x} Y ${block.frame.y}` }]
    })
  }, [project, page])
  const picture = pictures.find(({ block }) => block.id === blockId)?.block
  const resource = view?.job.resources.find(value => value.resourceId === resourceId)
  const frame = parseFrame(frameValues)
  useEffect(() => {
    if (!page || !resource) { setFrameValues({ x: '', y: '', width: '', height: '' }); return }
    const { x, y, width, height } = suggestedImageFrame(page, resource)
    setFrameValues({ x: String(x), y: String(y), width: String(width), height: String(height) })
  }, [documentId, page?.id, page?.width, page?.height, resourceId, resource?.width, resource?.height])
  const selection = selected && !model?.resources.glx ? workbenchSelection.getManual(documentId) : null
  const field = selection?.targets.length === 1 && selection.documentId === documentId
    && selection.epoch === selected?.epoch && selection.revision === selected.revision
    ? selection.targets[0] : null
  const htmlImage = field?.kind === 'html-author-field' && field.field === 'src' && field.record.kind === 'image'
    && !authorInlineGraphic(field.record) ? field : null
  const act = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setError(''); try { await work() } catch (cause) { setError((cause as Error).message) } finally { setBusy(false) } }
  const refresh = async () => { setView(await api.read(owner)); setReadError('') }
  const capture = async (mode: 'insert' | 'replace'): Promise<ImageApplyCapture> => {
    if (!documents || !selected) throw new Error('请选择要应用图片的文档')
    const exact = htmlImage && structuredClone(htmlImage)
    const current = await workbenchSelection.prepare(documentId)
    if (current.documentId !== documentId || current.epoch !== selected.epoch || current.model.kind !== 'text')
      throw new Error('目标文档已改变，请重新选择')
    const identity = { documentId, epoch: current.epoch, revision: current.revision }
    if (mode === 'replace' && exact && selection && !current.model.resources.glx && isHtmlDocument(current)) {
      const mapped = current.revision === selected.revision ? exact
        : mapHtmlAuthorFieldTarget(selected.model.source, current.model.source, exact)
      if (mapped.field !== 'src' || targetFootprint(selected.model, exact) !== targetFootprint(current.model, mapped))
        throw new Error('选中的图片已改变，请重新选择')
      return { ...identity, address: { ...mapped, field: 'src' }, label: selection.label }
    }
    if (!page || !current.model.resources.glx || current.revision !== selected.revision)
      throw new Error('目标页面已改变，请重新选择')
    if (mode === 'insert') return { ...identity, address: { kind: 'glx-page', pageId }, label: page.title }
    if (!picture) throw new Error('请选择一张要替换的图片')
    return { ...identity, address: { kind: 'glx-block', pageId, blockId: picture.id }, label: picture.path }
  }
  const apply = async (mode: 'insert' | 'replace') => {
    if (mode === 'insert' && !frame) throw new Error('请设置有效的图片位置与尺寸')
    const target = await capture(mode), input = { ...owner, resourceId, target, actionId: crypto.randomUUID(), ...(mode === 'insert' ? { frame: frame! } : {}) }
    retryApply.current = input; setRetryKind('apply')
    const result = await api.apply(input)
    if (!('revision' in result)) throw new Error(result.message)
    retryApply.current = null; setRetryKind(null); await refresh()
  }
  const submitEdit = async (pending: NonNullable<typeof retryEdit.current>) => {
    await api.edit(pending.input)
    if (!pending.changed) setPrompt('')
    retryEdit.current = null
    setRetryKind(null)
  }
  const readFailure = readError && <>
    <DismissibleError message={readError} />
    <button type="button" onClick={() => { setReadError(''); setReload(value => value + 1) }}>重新读取图片成果</button>
  </>
  if (!view) return <section className="image-result-card" aria-label="图片成果">{readFailure || <span>读取图片成果…</span>}</section>
  const provenance = view.job.provenance, applied = view.applications.filter(value => 'revision' in value.result)
  return <section className="image-result-card" aria-label="图片成果">
    <header><strong>{view.job.operation === 'edit' ? '图片编辑结果' : '图片生成结果'}</strong><span role="status">{applied.length ? '已有正式应用记录' : labels[view.job.status]}</span></header>
    {view.userRequested ? <small>由你发起继续编辑{view.source === 'external-mcp' ? '；原图来自外部 MCP' : ''}。</small> : view.source === 'external-mcp' && <small>来自外部 MCP 工具调用；不代表外部完整历史。</small>}
    <p>实际图片模型：{provenance.actualImageModels?.join('、') || '供应商未报告'}。</p>
    <small>请求图片模型：{provenance.requestedImageModel}；执行路径：ChatGPT OAuth 图片{view.job.operation === 'edit' ? '编辑' : '生成'}接口；账号：{provenance.accountId}。</small>
    <small>配置计费来源：{billingLabels[provenance.billing.kind]}；单次实际费用未知，以账号账单为准。</small>
    {provenance.outputWarnings?.length ? <p role="status">实际图片的尺寸或格式与请求不同，请预览确认后再应用。</p> : null}
    {view.job.retryAt && <p role="status">当前图片作业等待限流冷却，预计 {new Date(view.job.retryAt).toLocaleTimeString()} 后继续；可停止，不会更换模型或账号。</p>}
    {readFailure}
    {view.job.failure && !view.job.retryAt && <DismissibleError message={view.job.failure.message} />}
    {['preparing', 'running'].includes(view.job.status) && <button type="button" disabled={busy} onClick={() => void act(async () => setView(await api.stop(owner)))}>停止图片请求</button>}
    {applied.length > 0 && <p>已应用 {applied.length} 次；文件保存状态请查看文档头部。撤销后当前内容以文档为准。</p>}
    {view.job.resources.length > 0 && <>
      {view.job.resources.length > 1 && <label>图片<select value={resourceId} onChange={event => setResourceId(event.target.value)}>{view.job.resources.map((resource, index) => <option key={resource.resourceId} value={resource.resourceId}>图片 {index + 1}（{resource.width}×{resource.height}）</option>)}</select></label>}
      <button type="button" disabled={busy} onClick={() => void act(async () => { const ticket = previewGeneration.current, result = await api.preview({ ...owner, resourceId }); if (ticket === previewGeneration.current) setPreview(URL.createObjectURL(new Blob([Uint8Array.from(result.bytes).buffer], { type: result.mimeType }))) })}>预览图片</button>
      {preview && <img className="image-result-card__preview" src={preview} alt="生成的图片预览" />}
      <label>应用到文档<select value={documentId} title={selected?.binding.kind === 'file' ? selected.binding.path : undefined} disabled={busy} onChange={event => {
        const item = available.find(doc => doc.documentId === event.target.value)
        setDestination(item && { documentId: item.documentId, epoch: item.epoch }); setPageId(''); setBlockId('')
      }}>
        <option value="">请选择果铃工程或网页</option>
        {available.map(({ documentId, binding }, index) => <option key={documentId} value={documentId}
          title={binding.kind === 'file' ? binding.path : undefined}>{documentNames[index]}</option>)}
      </select></label>
      {model?.resources.glx && !project && <DismissibleError message="无法读取当前工程的页面，请检查文档后重试。" />}
      {project && <label>目标页面<select value={page?.id ?? ''} disabled={busy} onChange={event => { setPageId(event.target.value); setBlockId('') }}>
        <option value="">请选择页面</option>
        {project.deck.pages.map((item, index) => <option key={item.id} value={item.id}>{index + 1} · {item.title}</option>)}
      </select></label>}
      {page && resource && <details className="image-result-card__placement">
        <summary>画布位置与尺寸：{frame ? `X ${frame.x} · Y ${frame.y} · ${frame.width}×${frame.height}` : '请填写有效数值'}</summary>
        <div className="image-result-card__frame-fields">
          {([['x', 'X'], ['y', 'Y'], ['width', '宽'], ['height', '高']] as const).map(([key, label]) => <label key={key}>{label}<input type="number" step="any" min={key === 'width' || key === 'height' ? '0.01' : undefined} value={frameValues[key]} onChange={event => setFrameValues(current => ({ ...current, [key]: event.target.value }))} /></label>)}
        </div>
        <small>按页面坐标设置；插入后也可选中图片继续移动、缩放。</small>
      </details>}
      {pictures.length > 0 && <label>替换目标<select value={picture?.id ?? ''} title={picture?.path} disabled={busy} onChange={event => setBlockId(event.target.value)}>
        <option value="">请选择图片</option>
        {pictures.map(({ block, label }) => <option key={block.id} value={block.id} title={block.path}>{label}</option>)}
      </select></label>}
      <div>{(!selected || project) && <button type="button" disabled={busy || !page || !frame || Boolean(retryKind)} onClick={() => void act(() => apply('insert'))}>插入图片</button>}
        <button type="button" disabled={busy || (!picture && !htmlImage) || Boolean(retryKind)} onClick={() => void act(() => apply('replace'))}>替换选中图片</button></div>
      {selected && !model?.resources.glx && <small>{htmlImage ? `替换目标：${selection!.label}` : '请在网页编辑模式中选中一张图片。'}</small>}
      <label>继续编辑图片<textarea value={prompt} onChange={event => {
        if (retryEdit.current) retryEdit.current.changed = true
        setPrompt(event.target.value)
      }} placeholder="描述这张图片需要怎样修改" /></label>
      <small>使用当前图片编辑设置发起新请求；保留原图，不自动应用。</small>
      <button type="button" disabled={busy || !prompt.trim() || Boolean(retryKind)} onClick={() => void act(async () => {
        retryEdit.current = { input: { ...owner, resourceId, actionId: crypto.randomUUID(), prompt }, changed: false }
        setRetryKind('edit')
        await submitEdit(retryEdit.current)
      })}>发送图片编辑请求</button>
    </>}
    {retryKind && <button type="button" disabled={busy} onClick={() => void act(async () => {
      if (retryKind === 'apply' && retryApply.current) { const result = await api.apply(retryApply.current); if (!('revision' in result)) throw new Error(result.message); await refresh() }
      else if (retryEdit.current) return submitEdit(retryEdit.current)
      retryApply.current = null; retryEdit.current = null; setRetryKind(null)
    })}>查询上次操作结果</button>}
    {retryKind && <button type="button" disabled={busy} onClick={() => { retryApply.current = null; retryEdit.current = null; setRetryKind(null) }}>已检查当前结果，重新选择操作</button>}
    <button type="button" disabled={busy} onClick={() => void act(refresh)}>刷新状态</button>
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </section>
}
