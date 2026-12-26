import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { entryStyleChanges } from '../../../shared/html/developmentEntryStyles'
import type { HtmlDevelopmentStatus, HtmlPreviewStylePatch, HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import { workbenchSelection } from '../../workbench/SelectionContextController'

export async function applyStyles(frame: HTMLIFrameElement, loadId: string, styles: NonNullable<HtmlDevelopmentStatus['styles']>,
  inline: HtmlPreviewStylePatch[], previewKey?: string) {
  const channel = new MessageChannel()
  const applied = await new Promise<boolean>(resolve => {
    const timeout = setTimeout(() => resolve(false), 3000)
    channel.port1.onmessage = event => { clearTimeout(timeout); resolve(event.data === true) }
    frame.contentWindow?.postMessage({ type: 'html-preview.styles', loadId, styles, inline, ...(previewKey && { previewKey }) }, '*', [channel.port2])
  }).finally(() => channel.port1.close())
  if (!applied) throw new Error('未能确认页面中的原样式，当前画面已保留。请刷新当前稿。')
}

/** Source and preview keep separate toolbar instances. The tab owns one operation and one status check. */
export function useHtmlDevelopmentService(lease: HtmlPreviewLease | null, tabId: string, active: boolean,
  composing: RefObject<boolean>, onChange: (next: HtmlDevelopmentStatus) => void, source: string, revision: number, documents: DocumentHostAPI | undefined = window.desktopAPI?.documents) {
  const { leaseId, documentId, development } = lease ?? {}
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string>()
  const [models, setModels] = useState<HtmlPreviewLease['localModels']>()
  const request = useRef(0)
  const latestRevision = useRef(revision)
  latestRevision.current = revision
  const pendingCheck = useRef(false)
  // This baseline belongs to the displayed frame. A failed message must not consume an edit or undo.
  const [displayed, setDisplayed] = useState<string>()
  // Vite has already transformed these files in the temporary copy. Keep them until this frame acknowledges them.
  const pendingStyles = useRef(new Map<string, string>())
  const inline = useMemo(() => !development?.currentDraft ? [] : displayed === undefined ? null
    : entryStyleChanges(displayed, source), [development?.currentDraft, displayed, source])
  useLayoutEffect(() => {
    setBusy(false)
    setModels(undefined)
    pendingStyles.current.clear()
    setDisplayed(development?.currentDraft && lease?.revision === revision ? source : undefined)
    return () => { ++request.current }
  }, [leaseId, lease?.loadId, tabId])
  useEffect(() => { setIssue(development?.issue) }, [tabId, documentId, lease?.epoch, lease?.bindingVersion, development?.issue])

  const operate = useCallback(async (action: 'start' | 'current' | 'stop' | 'status' | 'styles') => {
    if (!leaseId || !documentId || busy || !development && action !== 'status') return
    const ticket = ++request.current
    const manual = action !== 'status'
    let unsubscribe: (() => void) | undefined
    try {
      if (manual) {
        setBusy(true)
        setIssue(undefined)
        if (composing.current) throw new Error('请先完成当前文字输入，再切换开发服务。')
        await workbenchSelection.flushInput(documentId)
        if (ticket !== request.current) return
      }
      const frame = action === 'styles' && workbenchSelection.targetView(documentId)?.root()
      if (action === 'styles' && !(frame instanceof HTMLIFrameElement)) throw new Error('请先切换到网页预览。')
      if (action === 'styles' && !inline) throw new Error('无法单独更新入口样式，请刷新当前稿。')
      // Another tab can undo an imported stylesheet while Vite is transforming it.
      // Compare only inputs the returned transform used, including an empty delta.
      const changed = new Map<string, { epoch: string; revision: number } | null>()
      if (action === 'styles') unsubscribe = documents?.subscribe(event => {
        if (event.type === 'closed') { changed.set(event.documentId, null); return }
        const { documentId, epoch, revision } = event.type === 'changed' ? event.snapshot : event.head
        changed.set(documentId, { epoch, revision })
      })
      const next = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.development', leaseId, tabId, action,
        ...(action === 'styles' && { entryRevision: revision }) })
      if (ticket !== request.current) return
      if (!development) {
        if (next.recognized) onChange(next)
        return
      }
      if (frame instanceof HTMLIFrameElement && inline && next.styles && !next.issue && next.origin === development.origin) {
        for (const { id, css } of next.styles) pendingStyles.current.set(id, css)
        if (latestRevision.current !== revision) throw new Error('网页入口已变化，请按最新稿重新更新样式。')
        if (next.styleInputs?.some(input => {
          const head = changed.get(input.documentId)
          return head === null || head && (input.epoch !== head.epoch || input.revision !== head.revision)
        })) throw new Error('样式文件已变化，请按最新稿重新更新样式。')
        if (inline.length || pendingStyles.current.size) {
          await applyStyles(frame, lease!.loadId, Array.from(pendingStyles.current, ([id, css]) => ({ id, css })), inline)
          if (ticket !== request.current) return
          pendingStyles.current.clear()
          setDisplayed(source)
        }
      }
      if (manual || next.issue || !next.running)
        setIssue(next.issue || (!manual && !next.running ? '开发服务已退出，可点击“启动开发服务”重试。' : undefined))
      if (next.running !== development.running || next.running && next.origin !== development.origin) onChange(next)
      // Newly loaded assets belong to this preview. Updating the toolbar must not restart the running page.
      else if (next.running) setModels(previous => {
        const current = next.localModels
        return previous?.length === current?.length && !current?.some((model, i) =>
          model.path !== previous?.[i]?.path || model.name !== previous?.[i]?.name) ? previous : current
      })
    } catch (error) {
      if (ticket === request.current) setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      unsubscribe?.()
      if (manual && ticket === request.current) setBusy(false)
    }
  }, [lease, leaseId, documentId, development, tabId, busy, composing, onChange, inline, source, revision, documents])

  // Listen during the first open too. A manifest can be written while the entry's assets are being collected.
  useEffect(() => {
    const subscribe = window.desktopAPI?.onWorkspaceFilesChanged ?? window.desktopAPI?.workspaceFiles?.subscribe
    if (!subscribe || development || lease?.bindingVersion === 0) { pendingCheck.current = false; return }
    const check = () => {
      pendingCheck.current = !active || !leaseId
      if (!pendingCheck.current) void operate('status')
    }
    if (pendingCheck.current) check()
    return subscribe(({ changedPaths }) => {
      if (!changedPaths || changedPaths.some(name => /(^|[\\/])(package\.json|node_modules)$/i.test(name))) check()
    })
  }, [active, development, leaseId, lease?.bindingVersion, operate])

  useEffect(() => {
    if (!active || !development?.running || busy) return
    let live = true
    const check = async () => {
      await operate('status')
      if (live) timer = setTimeout(check, 2000)
    }
    let timer = setTimeout(check, 2000)
    return () => { live = false; clearTimeout(timer) }
  }, [active, development?.running, busy, operate])

  if (!development) return null
  const { running, origin } = development
  const title = [
    running && origin ? `当前网页标签页使用 ${origin}。` : '开发服务仅用于当前网页标签页。',
    '关闭标签页、更换入口文件或退出工作台时，服务会停止。',
    development.currentDraft ? '正在预览上次取得的当前稿。继续修改后，请刷新当前稿。'
      : '修改并保存项目代码后，在预览中选择“更多 → 重新加载预览”查看。',
  ].join('\n')
  return {
    models,
    entryUpdate: !inline ? 'reload' as const : inline.length ? 'styles' as const : undefined,
    button: <>
      <button type="button" title={title} disabled={busy} aria-busy={busy}
        onClick={() => void operate(running ? 'stop' : 'start')}>{running ? '停止开发服务' : '启动开发服务'}</button>
      <button type="button" disabled={busy} aria-busy={busy} aria-pressed={!!development.currentDraft}
        title="在临时副本预览项目，包含未保存修改。重新加载会重置页面运行状态。"
        onClick={() => void operate('current')}>{development.currentDraft ? '刷新当前稿' : '预览当前稿'}</button>
      {development.currentDraft && <button type="button" disabled={busy} onMouseDown={event => event.preventDefault()}
        title="更新入口内的样式表和已导入的 CSS 文件，保留当前交互。脚本或页面结构变化请刷新当前稿。"
        onClick={() => void operate('styles')}>更新样式</button>}
    </>,
    issue,
  }
}
