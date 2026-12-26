import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, FileDown, FolderOpen, Globe, Info, X } from 'lucide-react'
import { blocksForPage, entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { GlxReachability, type GlxTrailStep } from './GlxReachability'
import { DeliveryFileOptions, GlxDeliveryRange, useDeliveryRange } from './GlxDeliveryRange'
import { GlxDeliveryPrint, GlxPrintPreview, type PrintOptions, type PrintPreview } from './GlxDeliveryPrint'
import { GlxDeliveryChanges } from './GlxDeliveryChanges'
import { isSourcePath } from '../../core/v2/projectPaths'
import { hasReaderExercise } from '../../core/delivery/progress'
import type { GlxDeliveryReceipt, GlxDeliveryRequest, GlxPrintRequest } from '../../shared/workbench/glxDelivery'
import type { IndependentCopyReceipt, PortableOfficePreview } from '../../shared/workbench/portableOffice'
import './GlxDeliveryDialog.css'

type Receipt = GlxDeliveryReceipt & { copy?: IndependentCopyReceipt }
type DeliveryResult = (Receipt & { reader?: { revision?: number } }) | { embedded: number }
interface Props {
  open?: boolean
  offlineOnly?: boolean
  project?: ProjectData
  dirty?: boolean
  onLocate?(pageId: string, blockId?: string): void
  pageId?: string
  selectedPages?: readonly string[]
  sourcePath?: string
  trail?: readonly GlxTrailStep[]
  onRoute?(pageId: string, edgeId?: string, blockId?: string): void
  onTry?(pageId: string): void
  onReaderNavigation?(navigation: 'linear' | 'authored'): Promise<void>
  onBindings?(): void
  files: readonly string[]
  protectedByPassword: boolean
  retryProject?: { locked: boolean }
  onPreparingProject?(active: boolean): void
  documentId?: string
  epoch?: string
  revision?: number
  workspaceDirectory?: string
  onEmbedOffice?(input: { selected: string[]; directory?: string }): Promise<void>
  onClose(): void
  deliver(request: GlxDeliveryRequest): Promise<Receipt | null>
}

const choices = [
  { type: 'reader', title: '读者网页', hint: '网页、PDF、PPTX、DOCX', icon: Globe, action: '导出网页' },
  { type: 'project', title: '可编辑工程', hint: '保留原件和画布', icon: FolderOpen, action: '另存工程' },
  { type: 'original', title: '单个原件', hint: '按原格式取出文件', icon: FileDown, action: '导出原件' },
] as const

export function GlxDeliveryDialog({ open = true, offlineOnly, project: draft, dirty, onLocate, onBindings, files, protectedByPassword, onClose, deliver, onEmbedOffice,
  pageId, selectedPages, sourcePath: activePath, trail, onRoute, onTry, onReaderNavigation, documentId, epoch, revision, workspaceDirectory: directory,
  retryProject, onPreparingProject }: Props) {
  const sources = open ? files.filter(isSourcePath) : []
  const [mode, setMode] = useState<typeof choices[number]['type'] | 'copy' | 'embed'>('reader')
  const links = mode === 'copy' || mode === 'embed'
  const project = mode === 'project' || links
  const documents = window.desktopAPI?.documents
  const canCopy = !!(documents?.saveIndependentCopy && documentId && epoch)
  const canEmbed = !!(documents?.previewOfficeCopy && documentId && epoch && onEmbedOffice)
  const [preview, setPreview] = useState<PortableOfficePreview>()
  const [selected, setSelected] = useState<string[]>([])
  const [refresh, setRefresh] = useState(0)
  const [previewError, setPreviewError] = useState('')
  const [chosen, setSource] = useState<string>()
  const sourcePath = chosen ?? (activePath && sources.includes(activePath) ? activePath : sources[0]) ?? ''
  const [enhanced, setEnhanced] = useState(false)
  const [preloadPages, setPreloadPages] = useState(false)
  const [readerProgress, setReaderProgress] = useState(false)
  const [presentation, setPresentation] = useState(false)
  const [preventCopy, setPreventCopy] = useState(true)
  const [visible, setVisible] = useState('')
  const [invisible, setInvisible] = useState('')
  const [locked, setLocked] = useState(protectedByPassword)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [result, setResult] = useState<DeliveryResult | null>(null)
  const [error, setError] = useState('')
  const [navigationError, setNavigationError] = useState('')
  const [pendingAction, setPendingAction] = useState<'delivery' | 'navigation'>()
  const pending = !!pendingAction
  const navigationFocus = useRef<HTMLInputElement | null>(null)
  const inFlight = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const [paperMode, setPaperMode] = useState<'pdf' | 'pptx' | 'docx'>()
  const [paper, setPaper] = useState<PrintOptions>({ paper: 'A4', landscape: true, fit: 'contain' })
  const [pdfPreview, setPdfPreview] = useState<PrintPreview>()
  const print = mode === 'reader' && !!paperMode
  const flow = paperMode === 'docx'
  const range = useDeliveryRange(open && mode === 'reader' && !result ? draft : undefined, print)
  const multiplePages = (range.projected?.deck.pages.length ?? 0) > 1
  // Shared program views can supply their own turns or be interleaved with
  // other pages. The deck setting alone doesn't describe those readers.
  const showReaderNavigation = multiplePages && range.kind !== 'program' && !draft?.deck.pages.some(p => p.view)
  const readerTurns = draft?.deck.navigation !== 'authored'
  const canResume = multiplePages || !!range.projected && (!!range.projected.canvas.states.length ||
    !!range.projected.canvas.cameras.length || hasReaderExercise(range.projected))
  const routes = range.projected?.canvas.routes?.some(route => route.stops.length)
  const canPresent = multiplePages || routes
  useEffect(() => { setPdfPreview(undefined) }, [revision, open])

  useEffect(() => {
    if (!open) {
      clearPasswords()
      setError('')
      setNavigationError('')
      setResult(null)
      return
    }
    const previous = document.activeElement
    form.current?.querySelector<HTMLInputElement>('input[type=radio]:checked')?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body)
        previous.focus({ preventScroll: true })
    }
  }, [open])

  useEffect(() => { setLocked(protectedByPassword) }, [protectedByPassword])
  useLayoutEffect(() => {
    if (!open || !retryProject) return
    setMode('project')
    setLocked(retryProject.locked)
  }, [open, retryProject])
  useLayoutEffect(() => {
    if (!open || mode !== 'project' || !onPreparingProject) return
    onPreparingProject(true)
    return () => onPreparingProject(false)
  }, [open, mode, onPreparingProject])
  useEffect(() => {
    if (!pending && navigationFocus.current) {
      navigationFocus.current.focus({ preventScroll: true })
      navigationFocus.current = null
    }
  }, [pending])
  useEffect(() => {
    if (!error || pending) return
    form.current?.querySelector<HTMLButtonElement>('button[type=submit]')?.focus()
    form.current?.querySelector('.glx-delivery__failure')?.scrollIntoView?.({ block: 'nearest' })
  }, [error, pending])

  useEffect(() => {
    if (!open) return
    setPreview(undefined); setPreviewError('')
    if (!links || !documents?.previewOfficeCopy || !documentId || !epoch) return
    let active = true
    void documents.previewOfficeCopy(documentId, epoch, directory).then(value => {
      if (active) {
        setPreview(value)
        setSelected(ids => ids.filter(id => value.groups.some(group => group.id === id)))
      }
    }, reason => {
      if (active) {
        setSelected([])
        setPreviewError(reason instanceof Error ? reason.message : '读取关联失败，请重新核对。')
      }
    })
    return () => { active = false }
  }, [open, links, documentId, epoch, directory, refresh, documents])

  if (!open) return null

  const stale = preview && revision !== undefined && preview.revision !== revision
  const mismatch = confirmation.length > 0 && confirmation !== password
  const noProtection = enhanced && !preventCopy && !visible.trim() && !invisible.trim()
  const missingCamera = !flow && !!paper.cameraId && !range.projected?.canvas.cameras.some(camera => camera.id === paper.cameraId)
  const invalid = mode === 'project' ? locked && (!password || password !== confirmation)
    : mode === 'copy' ? !canCopy || !!selected.length && (!preview || stale)
    : mode === 'embed' ? !canEmbed || !selected.length || !preview || stale
    : mode === 'original' ? !sources.includes(sourcePath)
    : !!range.problem || (print ? missingCamera : noProtection)

  const scopeLabel = !draft ? '' : mode === 'original' ? '仅取出所选原件'
    : mode === 'embed' ? '仅更新已选引用'
    : mode === 'reader' && range.kind === 'program' ? range.programPath.split('/').at(-1)
    : mode === 'reader' && range.kind === 'pages' ? '仅交付所选 ' + range.ids.length + ' 页'
    : print ? '全作 ' + draft.deck.pages.length + ' 页'
    : '全作 ' + draft.deck.pages.length + ' 页 · 入口「' + entryPage(draft).title + '」'

  function clearPasswords() {
    setPassword('')
    setConfirmation('')
  }

  const paths = new Set(error.split('\n').filter(line => line.startsWith('相关原件 · ')).map(line => line.slice('相关原件 · '.length)))
  const locations = draft && paths.size ? draft.deck.pages.flatMap((page, index) => [
    ...(paths.has(page.path) ? [{ index, page, block: undefined, path: page.path }] : []),
    ...blocksForPage(draft, page.id).filter(block => paths.has(block.path)).map(block => ({ index, page, block, path: block.path })),
  ]) : []
  const locate = (action: () => void) => { onClose(); action() }

  async function changeReaderNavigation(input: HTMLInputElement) {
    if (!onReaderNavigation || inFlight.current) return
    inFlight.current = true
    navigationFocus.current = input
    setPendingAction('navigation')
    setNavigationError('')
    try {
      await onReaderNavigation(input.checked ? 'linear' : 'authored')
    } catch (reason) {
      setNavigationError(reason instanceof Error ? reason.message : '未能修改读者翻页，请重试。')
    } finally {
      inFlight.current = false
      setPendingAction(undefined)
    }
  }

  async function submit(event: FormEvent, output: GlxPrintRequest['output'] = paperMode ?? 'pdf') {
    event.preventDefault()
    if (inFlight.current || invalid || result) return
    inFlight.current = true
    setPendingAction('delivery')
    setNavigationError('')
    setError('')
    try {
      if (mode === 'embed') {
        if (!onEmbedOffice || !preview) return
        const count = preview.groups.filter(group => selected.includes(group.id))
          .flatMap(group => group.consumers).reduce((sum, item) => sum + item.count, 0)
        await onEmbedOffice({ selected, directory })
        setSelected([])
        setResult({ embedded: count })
        return
      }
      if (mode === 'copy') {
        if (!documents?.saveIndependentCopy || !documentId || !epoch) return
        const copy = preview && selected.length
          ? await documents.saveIndependentCopy(documentId, epoch, { directory, revision: preview.revision, selected })
          : await documents.saveIndependentCopy(documentId, epoch)
        if (copy) { setSelected([]); setResult({ path: copy.path, copy }) }
        return
      }
      const selection = { ...(range.scope && { scope: range.scope }), ...(!print && multiplePages && preloadPages && { preloadPages }),
        ...(!print && canResume && readerProgress && { readerProgress }),
        ...(!print && canPresent && presentation && { presentation }) }
      const request: GlxDeliveryRequest = mode === 'project' ? { type: mode, passphrase: locked ? password : null }
        : mode === 'original' ? { type: mode, sourcePath }
        : print ? { type: 'print', output, ...selection, ...paper, ...(flow && { cameraId: undefined, fit: 'contain' as const }) }
        : enhanced ? { type: mode, profile: 'enhanced', ...selection, protection: { preventCopy,
            ...(visible.trim() && { visibleWatermark: visible.trim() }),
            ...(invisible.trim() && { invisibleWatermark: invisible.trim() }) } }
        : { type: mode, profile: 'safe', ...selection }
      const receipt = await deliver(request)
      if (receipt && print && output === 'preview') {
        if (!receipt.pdf?.length || !receipt.pageCount) throw new Error('未收到可显示的 PDF 分页，请重新预览。')
        setPdfPreview({ pdf: receipt.pdf, pageCount: receipt.pageCount, warnings: receipt.warnings })
        return
      }
      if (receipt) {
        clearPasswords()
        setPdfPreview(undefined)
        setResult(request.type === 'reader' ? { ...receipt, reader: { revision } } : receipt)
      }
    } catch (cause) {
      if (mode === 'project') clearPasswords()
      setPdfPreview(undefined)
      setError(cause instanceof Error ? cause.message : mode === 'embed'
        ? '嵌入未完成，请重新核对所选引用。' : '交付未完成，请检查所选文件和保存位置。')
    } finally {
      inFlight.current = false
      setPendingAction(undefined)
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLFormElement>) {
    event.stopPropagation()
    if (event.key === 'Escape' && !inFlight.current && !event.nativeEvent.isComposing) {
      if (pdfPreview) setPdfPreview(undefined)
      else onClose()
    }
    if (event.key !== 'Tab') return
    const controls = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:enabled, select:enabled, input:enabled:not([type=radio]), input:enabled:checked[type=radio]')
    const first = controls[0], last = controls[controls.length - 1]
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next?.focus()
    }
  }

  return createPortal(<div className="modal-backdrop" role="presentation">
    <form ref={form} className="modal glx-delivery" role="dialog" aria-modal="true" aria-labelledby="glx-delivery-title"
      aria-busy={pending} onSubmit={submit} onKeyDown={handleKeys} onChange={() => setError('')}>
      <header>
        <h2 className="modal__title" id="glx-delivery-title">{offlineOnly ? '导出离线网页 · ' + draft?.manifest.title : '交付中心'}</h2>
        {!offlineOnly && draft && <span title={draft.manifest.title}>{draft.manifest.title}</span>}
        <button className="icon-button" type="button" aria-label="关闭交付中心" disabled={pending} onClick={onClose}><X size={17} /></button>
      </header>
      {result && 'embedded' in result ? <div className="glx-delivery__receipt" role="status">
        <strong><CircleCheck size={17} />当前稿已嵌入 {result.embedded} 处引用</strong>
        <div>未选引用保持不变。可在编辑区一次撤销，或保存工程以保留这次修改。</div>
      </div> : result ? <div className="glx-delivery__receipt" role="status">
        <strong><CircleCheck size={17} />{result.printed ? '已发送至打印机' : result.reader
          ? result.path?.toLowerCase().endsWith('.zip') ? '已导出读者网页包' : '已导出读者网页副本'
          : '已保存到'}</strong>
        {result.path && <div>{result.path}</div>}
        {result.reader && dirty && <p>工程仍有未保存的修改。</p>}
        {result.reader && result.reader.revision !== revision && <p>导出后工程有改动。如需更新读者版，请重新导出。</p>}
        {result.pageCount != null && <div>共 {result.pageCount} 张</div>}
        {result.copy && <div>原稿保持打开。副本已转换 {result.copy.converted ?? 0} 处引用，仍有 {result.copy.remaining ?? 0} 处外部引用。</div>}
        {result.warnings?.map((message, i) => <p key={i}>{message}</p>)}
      </div> : <fieldset disabled={pending} aria-label="交付设置">
        {pdfPreview ? <GlxPrintPreview preview={pdfPreview} onBack={() => setPdfPreview(undefined)} /> : <>
        {!offlineOnly && <div className="glx-delivery__types" role="radiogroup" aria-label="交付内容">
          {choices.map(({ type, title, hint, icon: Icon }) => <label key={type}>
            <input type="radio" name="deliveryType" checked={type === 'project' ? project : mode === type}
              aria-label={title} aria-describedby={'delivery-' + type} onChange={() => { clearPasswords(); setMode(type) }} />
            <span><Icon size={17} aria-hidden />{title}</span>
            <small id={'delivery-' + type}>{!draft && type === 'reader' ? '用浏览器打开' : hint}</small>
          </label>)}
        </div>}
        {mode === 'reader' && <>
          {draft && !offlineOnly && <>
            <div className="glx-delivery__options" role="radiogroup" aria-label="交付格式">
              <strong>交付格式</strong>
              <label><input type="radio" name="format" checked={!print} onChange={() => setPaperMode(undefined)} />离线网页</label>
              <label><input type="radio" name="format" checked={paperMode === 'pdf'} onChange={() => setPaperMode('pdf')} />打印 / PDF</label>
              <label><input type="radio" name="format" checked={paperMode === 'pptx'} onChange={() => setPaperMode('pptx')} />演示文稿 PPTX</label>
              <label><input type="radio" name="format" checked={flow} onChange={() => setPaperMode('docx')} />讲义 DOCX</label>
            </div>
            <GlxDeliveryRange range={range} project={draft} pageId={pageId} activePath={activePath} selectedPages={selectedPages}
              print={print} onLocate={onLocate && ((id, block) => locate(() => onLocate(id, block)))} />
          </>}
          {range.projected && <GlxDeliveryChanges project={range.projected} format={paperMode ?? 'reader'}
            cameraId={print && !flow ? paper.cameraId : undefined}
            onLocate={onLocate && range.kind !== 'program' ? (id, block) => locate(() => onLocate(id, block)) : undefined} />}
          {print ? <GlxDeliveryPrint project={range.projected} format={paperMode} options={paper} change={setPaper} /> : <>
          {range.projected && <GlxReachability delivery project={range.projected} pageId={pageId} trail={range.scope ? undefined : trail}
            onLocate={onRoute && range.kind !== 'program' ? (id, edge, block) => locate(() => onRoute(id, range.scope ? undefined : edge, block)) : undefined}
            onTry={onTry && !range.scope ? id => locate(() => onTry(id)) : undefined} />}
          <p>可在保存窗口将文件类型改为“网页与媒体压缩包”（ZIP）。如有配套媒体文件夹，请与 HTML 一起发送。网页保留交互和已开放的试算，可用浏览器打开。外部资源可能需要联网。</p>
          {(canResume || canPresent) && <div className="glx-delivery__reading">
            <strong>阅读设置</strong>
            {showReaderNavigation && <div className="glx-delivery__navigation">
              <label>
                <input type="checkbox" aria-label="显示读者翻页（全工程）" aria-describedby="glx-reader-navigation-note"
                  checked={readerTurns} disabled={!onReaderNavigation} onChange={event => void changeReaderNavigation(event.currentTarget)} />
                显示读者翻页（全工程）
                <small>{readerTurns ? '显示“上一页”和“下一页”' : '由作品控制页面跳转'}</small>
              </label>
              <small id="glx-reader-navigation-note">{onReaderNavigation
                ? '切换会立即修改当前稿。取消交付后仍保留，可在工程中撤销。' : '当前无法修改工程设置。'}</small>
              <DismissibleError message={navigationError} onDismiss={() => setNavigationError('')} />
            </div>}
            {multiplePages && <label><input type="checkbox" checked={preloadPages} onChange={event => setPreloadPages(event.target.checked)} />
              打开时加载所有页面<small>支持跨页后台脚本，启动会变慢</small></label>}
            {canResume && <label><input type="checkbox" checked={readerProgress} onChange={event => setReaderProgress(event.target.checked)} />
              允许读者在本机保存进度<small>页面、状态、镜头和互动题选择</small></label>}
            {canPresent && <label><input type="checkbox" checked={presentation} onChange={event => setPresentation(event.target.checked)} />
              {routes ? '提供讲解路线与翻页笔设置' : '提供翻页笔设置'}<small>{routes ? '可逐步展开' : '可自定义翻页键'}</small></label>}
          </div>}
          <div className="glx-delivery__options" role="radiogroup" aria-label="网页保护">
            <strong>网页保护</strong>
            <label><input type="radio" name="profile" checked={!enhanced} onChange={() => setEnhanced(false)} />安全档</label>
            <label><input type="radio" name="profile" checked={enhanced} onChange={() => setEnhanced(true)} />增强档</label>
          </div>
          {enhanced && <>
            <label><input type="checkbox" checked={preventCopy} onChange={event => setPreventCopy(event.target.checked)} />限制文本选择和复制</label>
            <div className="glx-delivery__fields">
              <label>可见水印<input value={visible} placeholder="可选，如作者名称" onChange={event => setVisible(event.target.value)} /></label>
              <label>隐形水印<input value={invisible} placeholder="可选，如交付编号" onChange={event => setInvisible(event.target.value)} /></label>
            </div>
            <p>隐形水印可从源码中读取，请勿填写机密信息。自检失败时会自动回退到安全档并提示。</p>
          </>}
          <aside><Info size={15} />移除工程配置和原始表格公式。网页代码和媒体仍可能被提取。</aside>
          </>}
        </>}
        {project && (canCopy || canEmbed) && <div className="glx-delivery__options" role="radiogroup" aria-label="工程保存方式">
          <strong>保存方式</strong>
          <label><input type="radio" name="projectMode" checked={mode === 'project'} onChange={() => setMode('project')} />另存并继续编辑</label>
          {canCopy && <label><input type="radio" name="projectMode" checked={mode === 'copy'} onChange={() => { clearPasswords(); setMode('copy') }} />独立副本</label>}
          {canEmbed && <label><input type="radio" name="projectMode" checked={mode === 'embed'} onChange={() => { clearPasswords(); setMode('embed') }} />嵌入当前稿</label>}
        </div>}
        {mode === 'project' && <>
          <p>将完整原件、画布和联动关系另存为 .glx 文件，在新位置继续编辑，保留撤销记录。</p>
          <div className="glx-delivery__options" role="radiogroup" aria-label="工程保护">
            <strong>工程保护</strong>
            <label><input type="radio" name="lock" checked={!locked} onChange={() => { clearPasswords(); setLocked(false) }} />普通工程</label>
            <label><input type="radio" name="lock" checked={locked} onChange={() => setLocked(true)} />口令保护</label>
          </div>
          {locked && <>
            <div className="glx-delivery__fields">
              <label>设置口令<input type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
              <label>确认口令<input type="password" autoComplete="new-password" value={confirmation} aria-invalid={mismatch}
                onChange={event => setConfirmation(event.target.value)} /></label>
            </div>
            {mismatch && <p role="alert">两次输入的口令不一致。</p>}
          </>}
          <aside><Info size={15} />{locked ? '打开这份工程需要口令。口令遗忘后无法找回，请另行妥善保管。'
            : (protectedByPassword ? '这份新工程将取消口令保护。' : '') + '普通工程不能直接解压，但任何拿到文件的人都可以在果铃中免密查看和编辑。'}</aside>
        </>}
        {links && <>
          {mode === 'embed'
            ? <p>将所选外链改为工程内联动。修改写入当前稿，可一次撤销，不另存副本。</p>
            : <p>副本使用新的工程标识，单独记录编辑历史。原稿的保存位置和撤销记录不变。
              {protectedByPassword && '打开副本仍需原口令。'}</p>}
          {documents?.previewOfficeCopy && <div className="glx-delivery__copy">
            <div><strong>外部 Office 引用</strong>
              <button type="button" className="secondary-button" onClick={() => { setError(''); if (stale) setSelected([]); setRefresh(n => n + 1) }}>重新核对</button>
            </div>
            {previewError ? <DismissibleError message={previewError}>{mode === 'embed' ? '请重新核对来源。' : '可重新核对，或保留外部引用直接另存。'}</DismissibleError>
              : stale ? <p role="alert">当前稿已变化，请重新核对要带入的引用。</p>
              : !preview ? <p role="status">正在读取引用…</p>
              : !preview.groups.length ? <p>没有可转换的外部引用。</p>
              : <p>按来源勾选。未勾选的内容保留现有读数和外部引用。</p>}
            {preview?.groups.map(group => <section key={group.id}>
              <label>
                <input type="checkbox" checked={selected.includes(group.id)}
                  onChange={event => setSelected(event.target.checked ? [...selected, group.id] : selected.filter(id => id !== group.id))} />
                {group.refresh && '按来源更新下列文字并嵌入 · '}
                {group.kind === 'embedded' ? '复用已有原件' : '收录完整原件'} · {group.source}
                {group.embedded && ' · ' + group.embedded.assetId}
              </label>
              {group.consumers.map((item, i) => <p key={i}>
                {item.document} · {item.count} 处 {item.locations.join('、')}
              </p>)}
            </section>)}
            {preview?.groups.some(group => group.kind === 'include') && <aside><Info size={15} />
              收录会带入整份 Word 文稿或 Excel 工作簿，包括未显示的工作表和单元格。</aside>}
            {!!preview?.skipped.length && <details open>
              <summary>暂不能转换的引用</summary>
              {preview.skipped.map((item, i) => <p key={i}>{item.document} · {item.source} · {item.count} 处 · {item.reason}</p>)}
            </details>}
          </div>}
        </>}
        {mode === 'original' && <>
          {sources.length ? <label className="glx-delivery__source">选择原件
            <select value={sourcePath} title={sourcePath} onChange={event => setSource(event.target.value)}>
              {!sources.includes(sourcePath) && <option disabled value={sourcePath}>原件已移除，请重新选择 · {sourcePath}</option>}
              <DeliveryFileOptions paths={sources} />
            </select>
          </label> : <p role="status">当前工程没有可导出的原件。</p>}
          <p>仅导出当前版本的文件，不含画布、工程配置和其他依赖。若要分享可运行的网页，请选择“读者网页”。</p>
          {/\.(?:docx|pptx|xlsx)$/i.test(sourcePath) && <p>按 Office 原格式交接，可在对应应用中继续编辑。画布上的取景和互动不会写入原件。</p>}
          <aside><Info size={15} />原件不受工程口令保护，可能包含源码、公式或隐藏数据。请确认后再分享。</aside>
        </>}
        {error && <div className="glx-delivery__failure">
          <DismissibleError message={error} onDismiss={() => setError('')} />
          {onBindings && locations.some(item => /\.xlsx$/i.test(item.path)) &&
            <button type="button" className="secondary-button" onClick={() => locate(onBindings)}>检查公开单元格</button>}
          {onLocate && locations.map(({ page, index, block, path }) =>
            <button type="button" key={JSON.stringify([page.id, block?.id])} className="secondary-button"
              title={path} onClick={() => locate(() => onLocate(page.id, block?.id))}>
              定位到第 {index + 1} 页 · {page.title}{block && ' / ' + (block.name || block.id)}
            </button>)}
        </div>}
        </>}
      </fieldset>}
      <footer className="modal__actions">
        {result ? <button type="button" className="primary-button" autoFocus onClick={onClose}>完成</button> : <>
          {mode === 'reader' && invalid ? <p className="glx-delivery__problem" role="status">{range.problem
            || (print ? '请重新选择取景。' : '请开启复制限制或填写一种水印。')}</p>
            : draft && <div className="glx-delivery__scope">
              <strong data-dirty={!!dirty}>当前稿{dirty ? ' · 含未保存修改' : ''}</strong>
              <span title={scopeLabel}>{scopeLabel}</span>
            </div>}
          <button type="button" className="secondary-button" disabled={pending} onClick={onClose}>取消</button>
          {print && paperMode === 'pdf' && <>
            {!pdfPreview && <button type="button" className="secondary-button" disabled={pending || invalid}
              onClick={event => void submit(event, 'preview')}>分页预览</button>}
            <button type="button" className="secondary-button" disabled={pending || invalid}
              onClick={event => void submit(event, 'print')}>系统打印</button>
          </>}
          <button type="submit" className="primary-button" disabled={pending || invalid}>
            {pendingAction === 'navigation' ? '正在更新工程…' : mode === 'embed' ? pending ? '正在嵌入…' : '将所选外链嵌入当前稿'
              : pending ? '正在交付…' : print ? '导出 ' + paperMode.toUpperCase() : error ? '重新交付' : mode === 'copy' ? '另存独立副本' : choices.find(choice => choice.type === mode)!.action}
          </button>
        </>}
      </footer>
    </form>
  </div>, document.body)
}
