import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { HtmlDevelopmentStatus, HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import { workbenchSelection } from '../../workbench/SelectionContextController'

/** Source and preview keep separate toolbar instances. The tab owns one operation and one status check. */
export function useHtmlDevelopmentService(lease: HtmlPreviewLease | null, tabId: string, active: boolean,
  composing: RefObject<boolean>, onChange: (next: HtmlDevelopmentStatus) => void) {
  const { leaseId, documentId, development } = lease ?? {}
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string>()
  const [models, setModels] = useState<HtmlPreviewLease['localModels']>()
  const request = useRef(0)
  useLayoutEffect(() => {
    setBusy(false)
    setModels(undefined)
    return () => { ++request.current }
  }, [leaseId, tabId])
  useEffect(() => { setIssue(development?.issue) }, [tabId, documentId, lease?.epoch, lease?.bindingVersion, development?.issue])

  const operate = useCallback(async (action: 'start' | 'stop' | 'status') => {
    if (!leaseId || !documentId || !development || busy) return
    const ticket = ++request.current
    const manual = action !== 'status'
    try {
      if (manual) {
        setBusy(true)
        setIssue(undefined)
        if (composing.current) throw new Error('请先完成当前文字输入，再切换开发服务。')
        await workbenchSelection.flushInput(documentId)
        if (ticket !== request.current) return
      }
      const next = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.development', leaseId, tabId, action })
      if (ticket !== request.current) return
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
      if (manual && ticket === request.current) setBusy(false)
    }
  }, [leaseId, documentId, development, tabId, busy, composing, onChange])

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
    '修改并保存项目代码后，在预览中选择“更多 → 重新加载预览”查看。',
  ].join('\n')
  return {
    models,
    button: <button type="button" title={title} disabled={busy} aria-busy={busy}
      onClick={() => void operate(running ? 'stop' : 'start')}>{running ? '停止开发服务' : '启动开发服务'}</button>,
    issue,
  }
}
