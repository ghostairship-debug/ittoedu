import { distinguishFileFolders } from '../../lessonWorkspace/view/workspaceFileLabels'
import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { mediaClipSchema, originalMedia, type AttachmentSnapshot, type InputAttachmentReference, type MediaClip } from '../../../shared/workbench/attachments'
import { isOfficeReference, officeAttachmentPreview } from '../../../shared/workbench/officeAttachmentPreview'
import { candidateSummary, regionSummary, type VisualRegion } from '../../../shared/workbench/visualRegion'
import { attachmentDraftChange } from './attachmentDraftChange'
import { AttachmentThumbnail } from './AttachmentThumbnail'
import { readAttachmentFile, type IntakeJob } from './attachmentIntake'
import type { AttachmentIntakeFile, AttachmentsDesktopAPI } from '../../../shared/workbench/attachmentsDesktop'
import type { WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'

export type AddMediaClip = (file: File, clip: MediaClip) => void
export interface AttachmentComposerProps {
  api?: AttachmentsDesktopAPI
  mediaIntakeRef?: Ref<AddMediaClip>
  workspaceDirectory?: string
  value: readonly InputAttachmentReference[]
  onChange(value: InputAttachmentReference[], previous: readonly InputAttachmentReference[]): void
  disabled?: boolean
  onBusyChange?(busy: boolean): void
  onRetainChange?(retained: boolean): void
  renderReferences?(summary: { count: number; first?: string; media?: string; thumbnail?: ReactNode; error: boolean; preparing: boolean }, details: ReactNode): ReactNode
  /** A function child receives the add actions for a "+" menu; plain children keep the inline buttons. */
  children?: ReactNode | ((actions: AttachmentActions) => ReactNode)
}
export interface AttachmentActions {
  addRegion(bytes: Uint8Array, region: VisualRegion): void
  addImageResult(item: WorkspaceImageChoice): void
  /** Insert the accompanying draft text synchronously, or throw if the selection is no longer active. */
  addHtmlResource(name: string, source: string, onReady: (name: string) => void): Promise<void>
  addFiles(): void
  referenceWorkspace(): void
  referenceEntries(workspaceId: string, entryIds: string[]): void
  canAdd: boolean
  canReference: boolean
}
type ComposerJob = IntakeJob & {
  mediaClip?: MediaClip
  retrying?: boolean
  pasteIssueId?: symbol
  batch?: { index: number; completed: Map<string, number> }
  draft?: { onReady(name: string): void; resolve(): void; reject(reason: unknown): void }
}
const references = (snapshot: AttachmentSnapshot): InputAttachmentReference[] => snapshot.representations.map(representation => {
  // A picked UTF-8 file already is the user's material. Leave delivery
  // implicit until the host knows the model window. A linked page remains
  // a resource in its own right, and extracted selections keep their scope.
  const text = !snapshot.derivedFrom && representation.id === 'original-text' && !/\.html?$/i.test(snapshot.name)
  return { attachmentId: snapshot.id, representationId: representation.id, role: 'reference',
    delivery: text ? undefined : !snapshot.derivedFrom && (representation.kind === 'image' || representation === originalMedia(snapshot)) ? 'inline' : 'source' }
})
const htmlImage = /<img\b[^>]*\bsrc\s*=\s*(["'])(data:image\/(png|jpeg|webp|gif);base64,([^"']+))\1/gi

function embeddedImages(html: string, source: 'paste' | 'drop') {
  const files: File[] = []
  let invalid = 0
  for (const match of html.matchAll(htmlImage)) {
    const encoded = match[4].replace(/\s/g, '')
    let bytes: Uint8Array<ArrayBuffer>
    try {
      const binary = atob(encoded)
      bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    }
    catch { invalid++; continue }
    const kind = match[3].toLowerCase()
    files.push(new File([bytes], `${source === 'paste' ? '粘贴' : '拖入'}图片${files.length + 1}.${kind === 'jpeg' ? 'jpg' : kind}`, { type: `image/${kind}` }))
  }
  return { files, invalid }
}

/** The compact composer may render only its summary. Build the rows only when it mounts the details. */
function AttachmentDetails({ value, snapshots, workspaceDirectory, children }: {
  value: readonly InputAttachmentReference[]
  snapshots: Readonly<Record<string, AttachmentSnapshot>>
  workspaceDirectory?: string
  children(groups: ReadonlyMap<string, InputAttachmentReference[]>, folders: ReadonlyMap<string, string>): ReactNode
}) {
  const groups = useMemo(() => {
    const byId = new Map<string, InputAttachmentReference[]>()
    for (const ref of value) {
      const group = byId.get(ref.attachmentId)
      if (group) group.push(ref)
      else byId.set(ref.attachmentId, [ref])
    }
    return byId
  }, [value])
  const folders = useMemo(() => {
    const root = workspaceDirectory?.replace(/\\/g, '/').replace(/\/?$/, '/')
    const files = [...groups.keys()].flatMap(id => {
      const snapshot = snapshots[id]
      if (snapshot?.source.kind !== 'workspace' || !snapshot.source.pathHint) return []
      const path = snapshot.source.pathHint.replace(/\\/g, '/')
      return [{ id, name: snapshot.name, path: root && path.startsWith(root) ? path.slice(root.length) : path }]
    })
    const labels = distinguishFileFolders(files, '工作空间根目录')
    return new Map(files.map((file, index) => [file.id, labels[index] || file.path.split('/').at(-2) || '工作空间根目录']))
  }, [groups, snapshots, workspaceDirectory])
  return children(groups, folders)
}

type Preview = { id: string; name: string; representationId?: string; page?: number; text?: string; url?: string; mediaType?: string }

function AttachmentPreview({ preview, folder, close }: { preview: Preview; folder?: string; close(): void }) {
  const [zoom, setZoom] = useState('fit')
  const video = preview.mediaType?.startsWith('video/'), audio = preview.mediaType?.startsWith('audio/')
  const image = preview.url && !video && !audio
  return <div role="dialog" aria-label={`附件预览：${preview.name}`} className="attachment-composer__preview">
    <div className="attachment-composer__options">
      <strong>{preview.name}{folder && ' · ' + folder}{preview.page && ' · 第 ' + preview.page + ' 页'}</strong>
      {image && <select aria-label="图片预览缩放" value={zoom} onChange={event => setZoom(event.currentTarget.value)}>
        <option value="fit">查看全图</option>
        <option value="width">适合宽度</option>
        <option value="actual">实际大小</option>
      </select>}
      <button type="button" onClick={close}>关闭预览</button>
    </div>
    {preview.url && video ? <video controls src={preview.url} aria-label={preview.name} style={{ maxWidth: '100%', maxHeight: 300 }} />
      : preview.url && audio ? <audio controls src={preview.url} aria-label={preview.name} style={{ maxWidth: '100%' }} />
      : preview.url ? <div key={zoom} className="attachment-composer__image" data-zoom={zoom}>
        <img src={preview.url} alt={preview.name} />
      </div> : <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' }}>{preview.text}</pre>}
    <small>{audio || video ? '本机预览完整原件。分析时段和原声可在附件中设置。'
      : image ? '缩放只用于查看，不改变发送内容。'
      : '预览来自所选快照。文本预览最多显示 10000 字符，不改变实际发送内容。'}</small>
  </div>
}

/** Controlled draft references only. Intake, extraction and preview all use the main snapshot owner. */
export function AttachmentComposer({ api = window.desktopAPI?.attachments, mediaIntakeRef, value, onChange, disabled = false, onBusyChange, onRetainChange, children, workspaceDirectory, renderReferences }: AttachmentComposerProps) {
  const [snapshots, setSnapshots] = useState<Record<string, AttachmentSnapshot>>({})
  const snapshotReads = useMemo(() => new Map<string, Promise<AttachmentSnapshot>>(), [api])
  const ids = useMemo(() => [...new Set(value.map(ref => ref.attachmentId))], [value])
  const [jobs, setJobs] = useState<ComposerJob[]>([])
  const jobsRef = useRef<ComposerJob[]>([]), pending = useRef(new Map<string, { controller: AbortController; requestId: string }>())
  const [referencing, setReferencing] = useState(false), [workspaceEntries, setWorkspaceEntries] = useState<{ id: string; name: string; kind: 'file' | 'directory' }[]>([]), [workspace, setWorkspace] = useState<{ workspaceId: string; directoryId: string; rootId: string }>()
  const [error, setError] = useState(''), [operations, setOperations] = useState(0)
  const [pasteIssue, setPasteIssue] = useState<{ id: symbol; invalid?: number }>()
  const busy = operations > 0
  const [snapshotErrors, setSnapshotErrors] = useState<Record<string, string>>({})
  const [ranges, setRanges] = useState<Record<string, string>>({})
  // While typing e.g. 12 after a start of 8, keep the incomplete end of 1
  // visible locally. Never persist it or allow sending the previous range.
  const [invalidClips, setInvalidClips] = useState<Record<string, MediaClip | undefined>>({})
  const invalidClip = value.some(ref => ref.delivery === 'inline' && invalidClips[ref.attachmentId])
  const [imageModes, setImageModes] = useState<Record<string, 'auto' | 'all'>>({})
  const [extracting, setExtracting] = useState<{ name: string; loaded: number; total: number } | null>(null)
  const [previewSelection, setPreviewSelection] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const current = useRef(value), change = useRef(onChange), live = useRef(true), request = useRef<string | null>(null), composing = useRef(false)
  current.current = value; change.current = onChange
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (request.current) void api?.cancel(request.current).catch(() => undefined)
      for (const job of jobsRef.current) job.draft?.reject(new Error('附件处理已取消'))
      for (const pendingJob of pending.current.values()) {
        pendingJob.controller.abort()
        void api?.cancel(pendingJob.requestId).catch(() => undefined)
      }
      const grants = jobsRef.current.flatMap(job => job.authorizationId ? [job.authorizationId] : [])
      for (let offset = 0; offset < grants.length; offset += 200) void api?.release(grants.slice(offset, offset + 200)).catch(() => undefined)
    }
  }, [api])
  useEffect(() => {
    if (preview && !ids.includes(preview.id)) setPreview(null)
  }, [ids, preview])
  useEffect(() => {
    const url = preview?.url
    if (url) return () => URL.revokeObjectURL(url)
  }, [preview?.url])
  const preparing = jobs.some(job => job.state === 'queued' || job.state === 'reading' || job.state === 'preparing')
  const retained = busy || preparing || jobs.some(job => job.state === 'failed' || job.state === 'cancelled' && Boolean(job.authorizationId))
  // Let the conversation owner retain this composer before a switch can unmount it.
  const reportBusy = useRef(onBusyChange)
  reportBusy.current = onBusyChange
  useLayoutEffect(() => { reportBusy.current?.(busy || preparing || invalidClip) }, [busy, preparing, invalidClip])
  const reportRetain = useRef(onRetainChange)
  reportRetain.current = onRetainChange
  useLayoutEffect(() => { reportRetain.current?.(retained) }, [retained])
  const readSnapshot = (id: string) => {
    let read = snapshotReads.get(id)
    if (!read) {
      read = api!.snapshot(id).finally(() => snapshotReads.delete(id))
      snapshotReads.set(id, read)
    }
    return read
  }
  useEffect(() => {
    if (!api) return
    let active = true
    void Promise.all(ids.filter(id => !snapshots[id]).map(async id => {
      try {
        const snapshot = await readSnapshot(id)
        if (active) setSnapshots(previous => ({ ...previous, [id]: snapshot }))
      }
      catch (failure) { if (active) setSnapshotErrors(previous => ({ ...previous, [id]: failure instanceof Error ? failure.message : '附件快照未能读取' })) }
    }))
    return () => { active = false }
  }, [api, ids, snapshotReads])
  const apply = (next: InputAttachmentReference[]) => { const previous = current.current; current.current = next; change.current(next, previous) }
  const append = (snapshot: AttachmentSnapshot, { region, mediaClip, retrying, batch }: ComposerJob) => {
    // The user may have picked the repaired file again before retrying its earlier failure.
    if (retrying && snapshot.source.kind === 'file' && snapshot.source.pathHint && current.current.some(ref => {
      const existing = snapshots[ref.attachmentId]
      return existing?.source.kind === 'file' && existing.source.pathHint === snapshot.source.pathHint
        && existing.digest === snapshot.digest
    })) return
    if (mediaClip && !originalMedia(snapshot)) throw new Error('无法识别选段的媒体格式，请检查原片。')
    setSnapshots(previous => ({ ...previous, [snapshot.id]: snapshot }))
    const additions = references(snapshot).map(ref => region ? { ...ref, region } : mediaClip ? { ...ref, mediaClip } : ref)
    // Later files may already be visible. Insert before the first such file
    // still in this draft, without waiting for the slowest read.
    const at = batch ? current.current.findIndex(ref => (batch.completed.get(ref.attachmentId) ?? -1) > batch.index) : -1
    batch?.completed.set(snapshot.id, batch.index)
    apply(at < 0 ? [...current.current, ...additions]
      : [...current.current.slice(0, at), ...additions, ...current.current.slice(at)])
  }
  // A drop or paste is already committed by the user. Its file grants can arrive
  // independently, without ending another operation's extraction or busy state.
  const work = async (action: () => Promise<void>, mode?: 'intake') => {
    if (!api || disabled || busy && mode !== 'intake') return
    setOperations(count => count + 1); setError('')
    try { await action() } catch (failure) { if (live.current) setError(failure instanceof Error ? failure.message : '附件操作未完成') }
    finally {
      if (live.current) {
        setOperations(count => count - 1)
        if (mode !== 'intake') { request.current = null; setExtracting(null) }
      }
    }
  }
  const updateJobs = (update: (jobs: ComposerJob[]) => ComposerJob[]) => { jobsRef.current = update(jobsRef.current); if (live.current) setJobs([...jobsRef.current]) }
  useEffect(() => api?.subscribeProgress?.(({ requestId, loaded, total, unit }) => {
    if (unit === 'pages' && request.current === requestId) { setExtracting(value => value ? { ...value, loaded, total } : value); return }
    const active = [...pending.current.entries()].find(([, operation]) => operation.requestId === requestId)
    if (!active || active[1].controller.signal.aborted) return
    updateJobs(jobs => jobs.map(job => job.id === active[0] && (job.state === 'reading' || job.state === 'preparing')
      ? { ...job, state: total > 0 && loaded >= total ? 'preparing' : 'reading', progress: total > 0 ? Math.min(1, loaded / total) : undefined } : job))
  }), [api])
  const pump = () => {
    if (!api || !live.current) return
    while (pending.current.size < 2) {
      const job = jobsRef.current.find(item => item.state === 'queued')
      if (!job) break
      const controller = new AbortController(), requestId = crypto.randomUUID()
      pending.current.set(job.id, { controller, requestId })
      updateJobs(jobs => jobs.map(item => item.id === job.id ? { ...item, state: 'reading', error: undefined } : item))
      const currentJob = () => pending.current.get(job.id)?.requestId === requestId && !controller.signal.aborted
      void job.run(controller.signal, (loaded, total) => {
        if (currentJob()) updateJobs(jobs => jobs.map(item => item.id === job.id && (item.state === 'reading' || item.state === 'preparing')
          ? { ...item, state: total > 0 && loaded >= total ? 'preparing' : 'reading', progress: total > 0 ? Math.min(1, loaded / total) : undefined } : item))
      }, requestId)
        .then(snapshot => {
          if (!currentJob() || !live.current || !jobsRef.current.some(item => item.id === job.id)) return
          // The owner captures text and references together in onChange. Do not
          // yield between applying the summary and appending its resource.
          job.draft?.onReady(snapshot.name)
          append(snapshot, job)
          // A later image can replace a missing paste. A sibling from the same
          // paste or a late completion from an older batch cannot.
          if (job.pasteIssueId && snapshot.representations.some(rep => rep.kind === 'image')) {
            setPasteIssue(issue => {
              if (!issue || issue.id !== job.pasteIssueId) return issue
              return issue.invalid && issue.invalid > 1 ? { ...issue, invalid: issue.invalid - 1 } : undefined
            })
          }
          const completed = jobsRef.current.find(item => item.id === job.id) ?? job
          updateJobs(jobs => jobs.filter(item => item.id !== job.id))
          job.draft?.resolve()
          if (completed.authorizationId) void api.release([completed.authorizationId]).catch(() => undefined)
        })
        .catch(failure => {
          if (!currentJob()) return
          if (job.draft) {
            // Retrying the resource alone would omit its summary.
            updateJobs(jobs => jobs.filter(item => item.id !== job.id))
            job.draft.reject(failure)
            return
          }
          updateJobs(jobs => jobs.map(item => item.id === job.id ? { ...item, state: 'failed', error: failure instanceof Error ? failure.message : '附件处理失败' } : item))
        })
        .finally(() => { if (pending.current.get(job.id)?.requestId === requestId) { pending.current.delete(job.id); updateJobs(jobs => [...jobs]); pump() } })
    }
  }
  const enqueue = (newJobs: ComposerJob[]) => {
    if (disabled || !api || !live.current) {
      for (const job of newJobs) job.draft?.reject(new Error('当前无法添加附件，请重新选择。'))
      return
    }
    if (newJobs.length > 1) {
      const completed = new Map<string, number>()
      newJobs.forEach((job, index) => { job.batch = { index, completed } })
    }
    updateJobs(jobs => [...jobs, ...newJobs])
    pump()
  }
  const addRegion = (bytes: Uint8Array, region: VisualRegion) => {
    const name = `画面选区 ${region.crop.width}×${region.crop.height}.png`
    enqueue([{ id: crypto.randomUUID(), name, region, state: 'queued',
      run: async (signal, _progress, requestId) => {
        signal.throwIfAborted()
        return api!.receive({ requestId, name, bytes, source: 'paste', mediaType: 'image/png' })
      } }])
  }
  const addImageResult = (item: WorkspaceImageChoice) => {
    const name = item.source?.title?.trim() || `图片成果 ${item.width}×${item.height}`
    enqueue([{ id: crypto.randomUUID(), name, state: 'queued',
      run: async (signal, _progress, requestId) => {
        const read = window.desktopAPI?.imageResults?.readChoice
        if (!read) throw new Error('无法读取图片成果，请重新选择。')
        const { bytes, mimeType } = await read(item.ref, false)
        signal.throwIfAborted()
        const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice('image/'.length)
        const filename = name.replace(/\.(png|jpe?g|gif|webp)$/i, '') + '.' + extension
        return api!.receive({ requestId, name: filename, bytes, source: 'file', mediaType: mimeType })
      } }])
  }
  const addHtmlResource = (name: string, source: string, onReady: (name: string) => void) => new Promise<void>((resolve, reject) => {
    const id = crypto.randomUUID()
    enqueue([{ id, name, state: 'queued', draft: { onReady, resolve, reject },
      run: async (signal, _progress, requestId) => {
        const existing = [...new Set(current.current.map(ref => ref.attachmentId))]
        const files = existing.length ? await Promise.all(existing.map(key => snapshots[key] ?? readSnapshot(key))) : []
        signal.throwIfAborted()
        const used = new Set(files.map(file => file.name.toLowerCase()))
        for (const job of jobsRef.current) {
          if (job.id === id) break
          used.add(job.name.toLowerCase())
        }
        const stem = name.replace(/\.html$/i, '')
        let filename = name
        for (let n = 2; used.has(filename.toLowerCase()); n++) filename = stem + '-' + n + '.html'
        if (filename !== name) updateJobs(jobs => jobs.map(job => job.id === id ? { ...job, name: filename } : job))
        return api!.receive({ requestId, name: filename, bytes: new TextEncoder().encode(source), source: 'file', mediaType: 'text/html' })
      } }])
  })
  const receive = (files: File[], source: 'paste' | 'drop' | 'file', mediaClip?: MediaClip) => {
    enqueue(files.map(file => ({ id: crypto.randomUUID(), mediaClip, pasteIssueId: pasteIssue?.id, name: file.name || '粘贴图片.png', state: 'queued', run: async (signal, progress, requestId) => {
      const bytes = await readAttachmentFile(file, signal, progress); signal.throwIfAborted()
      return api!.receive({ requestId, name: file.name || '粘贴图片.png', bytes, source, ...(file.type ? { mediaType: file.type } : {}) })
    } })))
  }
  useImperativeHandle(mediaIntakeRef, () => (file: File, clip: MediaClip) => {
    if (!api || disabled) throw new Error('当前会话暂时无法添加附件。')
    receive([file], 'file', clip)
  })
  const receiveEmbedded = (html: string, source: 'paste' | 'drop') => {
    const embedded = embeddedImages(html, source)
    if (embedded.invalid) setPasteIssue({ id: Symbol(), invalid: embedded.invalid })
    if (embedded.files.length) receive(embedded.files, source)
    return Boolean(embedded.files.length || embedded.invalid)
  }
  const granted = (files: AttachmentIntakeFile[]) => enqueue(files.map(file => {
    const id = crypto.randomUUID()
    return { id, pasteIssueId: pasteIssue?.id, name: file.name, authorizationId: file.authorizationId, state: 'queued', run: async (signal, _progress, requestId) => {
      signal.throwIfAborted()
      let source = file
      if (!source.authorizationId && source.workspace) {
        source = (await api!.workspaceFiles({ workspaceId: source.workspace.workspaceId, entryIds: [source.workspace.entryId] }))[0]
        if (source.authorizationId) {
          if (!live.current || pending.current.get(id)?.requestId !== requestId || signal.aborted || !jobsRef.current.some(item => item.id === id)) {
            void api!.release([source.authorizationId]).catch(() => undefined)
            signal.throwIfAborted()
            throw new Error('附件处理已取消')
          }
          // Record the newly acquired grant on the job so completion, removal and unmount release it.
          updateJobs(jobs => jobs.map(item => item.id === id ? { ...item, authorizationId: source.authorizationId } : item))
        }
      }
      if (!source.authorizationId) throw new Error(source.error ?? '附件文件尚未获得读取授权')
      return api!.receiveGranted({ authorizationId: source.authorizationId, requestId })
    } }
  }))
  const stopJob = (job: ComposerJob, remove = false) => {
    job.draft?.reject(new Error('附件处理已取消'))
    const active = pending.current.get(job.id)
    if (active) { pending.current.delete(job.id); active.controller.abort(); void api?.cancel(active.requestId).catch(() => undefined) }
    updateJobs(jobs => remove || job.draft ? jobs.filter(item => item.id !== job.id) : jobs.map(item => item.id === job.id ? { ...item, state: 'cancelled' } : item))
    if (remove && job.authorizationId) void api?.release([job.authorizationId]).catch(() => undefined)
    pump()
  }
  const listWorkspace = async (workspaceId: string, directoryId: string, rootId: string) => {
    const fileAPI = window.desktopAPI?.workspaceFiles
    if (!fileAPI) throw new Error('资源树文件服务不可用')
    const entries: typeof workspaceEntries = []; let cursor: string | undefined
    do { const page = await fileAPI({ type: 'list', workspaceId, directoryEntryId: directoryId, cursor, limit: 200 }); entries.push(...page.entries.flatMap(entry => entry.status === 'accessible' ? [{ id: entry.entryId, name: entry.name, kind: entry.kind }] : [])); cursor = page.nextCursor } while (cursor)
    if (live.current) { setWorkspace({ workspaceId, directoryId, rootId }); setWorkspaceEntries(entries); setReferencing(true) }
  }
  const startReference = () => work(async () => {
    if (!workspaceDirectory || !window.desktopAPI?.workspaceFiles) throw new Error('请先打开一个工作空间')
    const root = await window.desktopAPI.workspaceFiles({ type: 'root', directory: workspaceDirectory }); await listWorkspace(root.workspaceId, root.rootEntryId, root.rootEntryId)
  })
  const extract = (snapshot: AttachmentSnapshot) => work(async () => {
    const sourceId = snapshot.derivedFrom ?? snapshot.id
    const selectedPages = snapshot.coverage?.selectedPages
    const rawRange = (ranges[sourceId] ?? (selectedPages ? `${selectedPages.from}-${selectedPages.to}` : '')).trim(), match = rawRange.match(/^(\d+)\s*[-–]\s*(\d+)$/)
    if (rawRange && !match) throw new Error('页范围请填写“1-3”，留空提取全文')
    const requestId = crypto.randomUUID(); request.current = requestId
    setExtracting({ name: snapshot.name, loaded: 0, total: 0 })
    const derived = await api!.extract({ attachmentId: sourceId, requestId, images: imageModes[sourceId] ?? snapshot.coverage?.imageMode ?? (snapshot.coverage ? 'all' : 'auto'), ...(match ? { pages: { from: Number(match[1]), to: Number(match[2]) } } : {}) })
    if (!live.current || request.current !== requestId || !current.current.some(ref => ref.attachmentId === snapshot.id)) return
    setSnapshots(previous => ({ ...previous, [derived.id]: derived }))
    if (!derived.representations.length) { setError('所选页面没有可提取的文字或图片；原有材料仍保留，可调整页范围。'); return }
    const selected = current.current.filter(ref => ref.attachmentId === snapshot.id), role = selected[0]?.role
    const delivery: 'source' | 'inline' = selected.every(ref => ref.delivery === 'source') ? 'source' : 'inline'
    const replacement = references(derived).map(ref => ({ ...ref, delivery, ...(role ? { role } : {}) }))
    apply(attachmentDraftChange(current.current, selected, replacement))
  })
  const cancelExtraction = () => {
    const requestId = request.current
    request.current = null
    setExtracting(null)
    if (requestId) void api?.cancel(requestId).catch(() => undefined)
  }
  const showPreview = (snapshot: AttachmentSnapshot, choice = previewSelection[snapshot.id]) => work(async () => {
    const selected = current.current.filter(ref => ref.attachmentId === snapshot.id)
    const owner = { id: snapshot.id, name: snapshot.name }
    if (isOfficeReference(snapshot)) {
      const requestId = crypto.randomUUID(); request.current = requestId
      setExtracting({ name: snapshot.name, loaded: 0, total: 0 })
      const derived = await api!.extract({ attachmentId: snapshot.id, requestId, images: 'auto', preview: true })
      if (!live.current || request.current !== requestId) return
      const excerpt = await officeAttachmentPreview(derived, api!)
      if (live.current && request.current === requestId && current.current.some(ref => ref.attachmentId === snapshot.id))
        setPreview({ ...owner, text: excerpt })
      return
    }
    const image = snapshot.representations.find(rep => rep.kind === 'image' && selected.some(ref => ref.representationId === rep.id))
    const text = snapshot.representations.find(rep => rep.kind === 'text' && selected.some(ref => ref.representationId === rep.id))
    const representation = snapshot.representations.find(rep => rep.id === choice && selected.some(ref => ref.representationId === rep.id)) ?? image ?? text ?? originalMedia(snapshot)
    if (!representation) { setPreview({ ...owner, text: '原件已保存。提取后即可预览要发送的内容。' }); return }
    const read = await api!.readRepresentation(snapshot.id, representation.id)
    if (!live.current || !current.current.some(ref => ref.attachmentId === snapshot.id)) return
    const url = representation.kind !== 'text' ? URL.createObjectURL(new Blob([Uint8Array.from(read.bytes).buffer], { type: representation.mediaType })) : null
    setPreview({ ...owner, representationId: representation.id, page: representation.provenance.locator?.page,
      ...(url ? { url, mediaType: representation.mediaType } : { text: new TextDecoder().decode(read.bytes).slice(0, 10000) }) })
  })
  const mediaRefs = renderReferences && value.filter(ref => snapshots[ref.attachmentId] && originalMedia(snapshots[ref.attachmentId]))
  const details = <AttachmentDetails value={value} snapshots={snapshots} workspaceDirectory={workspaceDirectory}>{(groups, folders) => <>
    {typeof children === 'function' ? busy && <div className="attachment-composer__status"><span role="status">正在处理附件… {request.current && <button type="button" onClick={cancelExtraction}>取消</button>}</span></div>
      : <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <button type="button" disabled={!api || disabled || busy} onClick={() => void work(async () => { granted(await api!.select()) })}>添加附件</button>
      <button type="button" disabled={!api || disabled || busy || !workspaceDirectory} onClick={startReference}>@ 引用空间文件</button>
      <span style={{ fontSize: 12, color: '#64748b' }}>可粘贴或拖入图片、文档和音视频，原件只读保存</span>
      {busy && <span role="status">正在处理附件… {request.current && <button type="button" onClick={cancelExtraction}>取消</button>}</span>}
    </div>}
    {preparing && <p role="status">附件正在准备，完成前不能发送；可以取消单项处理。</p>}
    {jobs.map(job => <div key={job.id} aria-label={`附件准备：${job.name}`} className="attachment-composer__job">
      <div><strong>{job.name}</strong> · {job.state === 'queued' ? '等待准备' : job.state === 'reading' ? '读取中' : job.state === 'preparing' ? '正在创建快照' : job.state === 'cancelled' ? '已取消，此项不会发送'
        : !job.authorizationId ? '失败，此项不会发送'
          : ids.some(id => snapshots[id]?.name === job.name) ? '此前添加失败。若已补上同名附件，可移除失败项。'
          : '添加失败。修正原文件后点“重试”，无需重新选择。'}</div>
      {(job.state === 'reading' || job.state === 'preparing') && <><progress aria-label={`${job.name}读取进度`} max={1} value={job.progress} />{job.progress !== undefined && <span>{Math.round(job.progress * 100)}%</span>}</>}
      <DismissibleError message={job.error} />
      <div className="attachment-composer__options">
        {job.state === 'failed' || job.state === 'cancelled' ? <>
          <button type="button" disabled={disabled || pending.current.has(job.id)} onClick={() => { updateJobs(jobs => jobs.map(item => item.id === job.id ? { ...item, state: 'queued', retrying: true, progress: undefined, error: undefined } : item)); pump() }}>重试</button>
          <button type="button" onClick={() => stopJob(job, true)}>移除失败项</button>
        </> : <button type="button" onClick={() => stopJob(job)}>取消处理</button>}
      </div>
    </div>)}
    {referencing && workspace && <section role="dialog" aria-label="引用空间文件"><button type="button" onClick={() => { void listWorkspace(workspace.workspaceId, workspace.rootId, workspace.rootId).catch(reason => setError(String(reason))) }}>工作空间根目录</button><button type="button" onClick={() => setReferencing(false)}>关闭引用列表</button>
      {workspaceEntries.map(entry => <button type="button" key={entry.id} onClick={() => { void work(async () => { if (entry.kind === 'directory') await listWorkspace(workspace.workspaceId, entry.id, workspace.rootId); else { granted(await api!.workspaceFiles({ workspaceId: workspace.workspaceId, entryIds: [entry.id] })); setReferencing(false) } }) }}>{entry.kind === 'directory' ? '文件夹：' : '引用：'}{entry.name}</button>)}
    </section>}
    <div className="attachment-composer__references">{ids.map(id => {
      const snapshot = snapshots[id]
      if (!snapshot) return <div key={id} aria-label={`附件 ${id}`}>
        {snapshotErrors[id] ? <DismissibleError message={snapshotErrors[id]} /> : <span>正在读取附件快照…</span>}
        <button type="button" disabled={busy || disabled} onClick={() => apply(current.current.filter(ref => ref.attachmentId !== id))}>移除附件</button>
      </div>
      const pending = snapshot.representations.some(rep => rep.kind === 'file')
      const media = originalMedia(snapshot)
      const extractable = (pending && !media) || Boolean(snapshot.derivedFrom && snapshot.coverage)
      const sourceId = snapshot.derivedFrom ?? id
      const selected = groups.get(id)!
      const folder = folders.get(id)
      const suffix = folder ? ' · ' + folder : ''
      const isTarget = selected[0]?.role === 'target'
      const options = !pending && selected.length > 1 ? new Map(snapshot.representations.map(rep => [rep.id, rep])) : null
      const sourceOnly = selected.every(ref => ref.delivery === 'source')
      const analyze = selected[0].delivery === 'inline'
      const clip = invalidClips[id] ?? selected[0].mediaClip
      const editClip = (change: MediaClip) => {
        const next = mediaClipSchema.safeParse({ ...clip, ...change })
        if (invalidClips[id] || !next.success) setInvalidClips(previous => ({ ...previous, [id]: next.success ? undefined : { ...clip, ...change } }))
        if (next.success) apply(current.current.map(ref => ref.attachmentId === id ? { ...ref, mediaClip: next.data } : ref))
      }
      const region = selected[0]?.region
      const officePreview = !region && !isTarget && isOfficeReference(snapshot)
      const automaticText = selected.some(ref => !ref.delivery && ref.representationId === 'original-text')
      const deliveryLabel = media ? !analyze ? '仅作素材，本轮只附文件信息'
        : media.mediaType.startsWith('video/') ? '按模型能力发送视频或采样画面' + (clip?.audio === false ? '，不含原声' : '，支持时附原声')
          : '按模型能力发送音频'
        : officePreview ? '普通助手开场可附文字预览，其余按需读取' : sourceOnly ? '供助手按需读取'
        : automaticText ? '随本轮发送，超出上下文时按需读取' : pending ? '尚未提取内容' : `本轮直接发送 · ${selected.length} 项内容`
      return <details key={sourceId} className="attachment-composer__reference">
        <summary title={`${snapshot.source.pathHint ?? snapshot.name} · ${snapshot.source.kind === 'workspace' ? '工作空间文件' : '附件'} · ${deliveryLabel}`}>
          <AttachmentThumbnail api={api} snapshot={snapshot} />
          <strong>{snapshot.name}{folder && <small>{folder}</small>}</strong>
          <span className="attachment-composer__source" data-target={isTarget}>{media ? analyze ? '按能力分析' : '仅作素材' : isTarget ? '待处理附件' : snapshot.source.kind === 'workspace' ? '工作空间快照' : '附件快照'}</span>
          <button type="button" aria-label={`移除附件 ${snapshot.name}${suffix}`} title="移除引用" disabled={busy || disabled} onClick={event => { event.preventDefault(); apply(current.current.filter(ref => ref.attachmentId !== id)) }}>×</button>
        </summary>
        <div className="attachment-composer__reference-details">
        {snapshot.source.pathHint && <div className="attachment-composer__path" title={snapshot.source.pathHint}>{snapshot.source.pathHint}</div>}
        <span>{Math.ceil(snapshot.byteLength / 1024)} KB · {deliveryLabel} · 尚未发送</span>
        {region && <div style={{ fontSize: 12, overflowWrap: 'anywhere', marginTop: 4 }}>
          {regionSummary(region)}
          {region.candidates.length > 0 && <details><summary>查看定位线索</summary>
            <ul>{region.candidates.map((item, index) => <li key={index}>{candidateSummary(item)}</li>)}</ul>
          </details>}
        </div>}
        <div className="attachment-composer__options">
          {options && <select aria-label={`${snapshot.name}预览表示`} disabled={busy || disabled}
            value={previewSelection[id] ?? snapshot.representations.find(rep => rep.kind === 'image')?.id ?? selected[0].representationId}
            onChange={event => {
              const choice = event.currentTarget.value
              setPreviewSelection(previous => ({ ...previous, [id]: choice }))
              if (preview?.id === id) {
                setPreview(null)
                void showPreview(snapshot, choice)
              }
            }}>
            {selected.map(ref => {
              const rep = options.get(ref.representationId)!, locator = rep.provenance.locator
              return <option key={rep.id} value={rep.id}>
                {locator?.page ? `第 ${locator.page} 页 · ` : ''}{rep.kind === 'image' ? '图片' : '文本'}
                {rep.provenance.producer !== 'pdfjs-v1' && ' · ' + (locator?.paragraph ?? rep.id)}
              </option>
            })}
          </select>}
          <button type="button" disabled={busy || disabled} onClick={() => void showPreview(snapshot)}>预览材料内容</button>
          <select aria-label={`${snapshot.name}用途${suffix}`} disabled={busy || disabled} value={selected[0]?.role ?? 'reference'} onChange={event => apply(current.current.map(ref => ref.attachmentId === id ? { ...ref, role: event.target.value as 'reference' | 'target' } : ref))}>
            <option value="reference">参考资料</option><option value="target">待处理附件</option>
          </select>
          {media && <>
            <label><input type="checkbox" checked={analyze} disabled={busy || disabled}
              onChange={event => apply(current.current.map(ref => ref.attachmentId === id ? { ...ref, delivery: event.target.checked ? 'inline' : 'source' } : ref))} />本轮分析，取消后仅作素材</label>
            {analyze && <>
              {(['start', 'end'] as const).map(point => <label key={point}>{point === 'start' ? '开始（秒）' : '结束（秒）'}
                <input type="number" min={0} step="any" disabled={busy || disabled} value={clip?.[point] ?? ''}
                  placeholder={point === 'start' ? '开头' : '结尾'} onChange={event => editClip({
                    [point]: event.target.value ? event.target.valueAsNumber : undefined,
                  })} /></label>)}
              {media.mediaType.startsWith('video/') && <label><input type="checkbox" checked={clip?.audio !== false}
                disabled={busy || disabled} onChange={event => editClip({ audio: event.target.checked })} />允许附原声</label>}
              {invalidClips[id] && <span role="alert">开始时间不能小于零，结束时间须晚于开始时间。</span>}
            </>}
          </>}
          {!pending && <label><input type="checkbox" checked={!sourceOnly} disabled={busy || disabled}
            onChange={event => apply(current.current.map(ref => ref.attachmentId === id ? { ...ref, delivery: event.target.checked ? 'inline' : 'source' } : ref))} />本轮直接发送所选内容</label>}
          {extractable && <>{/\.xlsx$/i.test(snapshot.name) ? <span>提取可见单元格、公式与重算结果</span>
            : <input aria-label={`${snapshot.name}页范围`} placeholder={/\.docx$/i.test(snapshot.name) ? 'Word 仅支持全文' : '页范围，如 1-3；留空为全部'} disabled={busy || disabled || /\.docx$/i.test(snapshot.name)} value={ranges[sourceId] ?? (snapshot.coverage?.selectedPages ? `${snapshot.coverage.selectedPages.from}-${snapshot.coverage.selectedPages.to}` : '')} onChange={event => setRanges(previous => ({ ...previous, [sourceId]: event.target.value }))} />}
            {/\.pdf$/i.test(snapshot.name) && <select aria-label={`${snapshot.name}图片提取方式`} disabled={busy || disabled} value={imageModes[sourceId] ?? snapshot.coverage?.imageMode ?? (snapshot.coverage ? 'all' : 'auto')} onChange={event => setImageModes(previous => ({ ...previous, [sourceId]: event.target.value as 'auto' | 'all' }))}>
              <option value="auto">优先文本，必要时保留页图</option><option value="all">保留全部所选页图</option>
            </select>}
            <button type="button" disabled={busy || disabled} onClick={() => void extract(snapshot)}>{pending ? '提取内容' : '重新提取'}</button></>}
        </div>
        {snapshot.coverage?.selectedPages && <div style={{ fontSize: 12 }}>已选第 {snapshot.coverage.selectedPages.from}–{snapshot.coverage.selectedPages.to} 页，共 {snapshot.coverage.totalPages} 页</div>}
        {snapshot.gaps.map((gap, index) => <div key={index} style={{ color: 'var(--apricot)' }}>{gap.message}</div>)}
        </div>
      </details>
    })}</div>
    {extracting && <div role="status">正在提取 {extracting.name}：{extracting.total ? `${extracting.loaded}/${extracting.total} 页已保留` : '读取首批页码…'}
      <button type="button" onClick={cancelExtraction}>取消后续提取</button></div>}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {pasteIssue && <DismissibleError onDismiss={() => setPasteIssue(undefined)} message={pasteIssue.invalid
      ? `HTML 中有 ${pasteIssue.invalid} 张图片数据无效，请复制这些图片后重试` : 'HTML 图片不含可读取的本地字节，请复制图片本身或保存后添加附件'} />}
    {preview && groups.has(preview.id) && <AttachmentPreview key={JSON.stringify([preview.id, preview.representationId])}
      preview={preview} folder={folders.get(preview.id)} close={() => setPreview(null)} />}
  </>}</AttachmentDetails>
  return <div className="attachment-composer"
    onCompositionStartCapture={event => { if (event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-attachment-paste-target')) composing.current = true }}
    onCompositionEndCapture={event => { if (event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-attachment-paste-target')) composing.current = false }}
    onPaste={event => {
    // Only the conversation input owns attachment paste. Other controls within
    // this composer, and document editors elsewhere, retain their native paste.
    if (!(event.target instanceof HTMLTextAreaElement) || !event.target.hasAttribute('data-attachment-paste-target')
      || composing.current || !api || disabled || event.defaultPrevented) return
    const html = event.clipboardData.getData('text/html'), plain = event.clipboardData.getData('text/plain')
    // HTML copied with an image can also carry real paragraph text. Keep the
    // textarea's native text insertion while the image enters attachment intake.
    const preserveHtmlText = Boolean(html && plain)
    const files = event.clipboardData.files.length ? [...event.clipboardData.files]
      : [...event.clipboardData.items].filter(item => item.kind === 'file').flatMap(item => { const file = item.getAsFile(); return file ? [file] : [] })
    if (files.length) { if (!preserveHtmlText) event.preventDefault(); event.stopPropagation(); receive(files, 'paste'); return }
    if (/<img\b/i.test(html)) {
      if (receiveEmbedded(html, 'paste')) {
        if (!preserveHtmlText) event.preventDefault()
        event.stopPropagation()
        return
      }
      setPasteIssue({ id: Symbol() })
    }
    // Plain text and HTML text remain native textarea editing. Explorer
    // CF_HDROP normally has neither and uses the controlled clipboard bridge.
    if (plain || html) return
    event.preventDefault(); event.stopPropagation()
    void work(async () => { granted(await api.clipboardFiles({ gestureId: crypto.randomUUID() })) }, 'intake')
  }}
    onDragOver={event => { if ((event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes('application/x-guoling-workspace-entries')) && api && !disabled) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy' } }}
    onDrop={event => {
      if (!api || disabled) return
      const raw = event.dataTransfer.getData('application/x-guoling-workspace-entries')
      if (raw) { event.preventDefault(); event.stopPropagation(); void work(async () => { const data = JSON.parse(raw); if (typeof data.workspaceId !== 'string' || !Array.isArray(data.ids)) throw new Error('资源树引用无效'); granted(await api.workspaceFiles({ workspaceId: data.workspaceId, entryIds: data.ids })) }, 'intake'); return }
      if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); receive([...event.dataTransfer.files], 'drop'); return }
      // Keep native drop positioning and undo for the text accompanying an embedded image.
      if (event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-attachment-paste-target')
        && !composing.current && !event.defaultPrevented && receiveEmbedded(event.dataTransfer.getData('text/html'), 'drop')) {
        event.stopPropagation()
      }
    }}>
    {typeof children === 'function' ? null : children}
    {renderReferences ? renderReferences({
      count: ids.length + jobs.length,
      first: jobs[0]?.name ?? snapshots[ids[0]]?.name ?? (ids.length ? '附件快照' : undefined),
      media: mediaRefs?.length ? mediaRefs.some(ref => ref.delivery === 'inline') ? '按能力分析' : '仅作素材' : undefined,
      thumbnail: !jobs.length && api?.readThumbnail && snapshots[ids[0]]?.representations.some(rep => rep.kind === 'image')
        ? <AttachmentThumbnail api={api} snapshot={snapshots[ids[0]]} /> : undefined,
      error: Boolean(error || pasteIssue || invalidClip || jobs.some(job => job.state === 'failed') || ids.some(id => snapshotErrors[id] && !snapshots[id])),
      preparing: busy || preparing,
    }, details) : details}
    {typeof children === 'function' && children({ addRegion, addImageResult, addHtmlResource, addFiles: () => void work(async () => { granted(await api!.select()) }), referenceWorkspace: () => void startReference(),
      referenceEntries: (workspaceId, entryIds) => void work(async () => { granted(await api!.workspaceFiles({ workspaceId, entryIds })) }),
      canAdd: Boolean(api) && !disabled && !busy, canReference: Boolean(api) && !disabled && !busy && Boolean(workspaceDirectory) })}
  </div>
}
