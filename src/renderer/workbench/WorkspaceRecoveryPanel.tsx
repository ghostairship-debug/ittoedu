import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FitRow } from '../ui/FitRow'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { distinguishTabNames } from '../lessonWorkspace/view/workspaceFileLabels'
import { DismissibleError } from '../ui/DismissibleError'
import { unlockGlx } from '../glx/openGlx'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { DocumentHostAPI, DocumentRecoverySummary } from '../../shared/workbench/desktop'
import { workspaceFormatMatches } from '../../shared/workbench/workspaceLinks'
import './workspaceRecoveryPanel.css'

type RecoveryAPI = Pick<DocumentHostAPI, 'recoverable' | 'recoverySummaries' | 'restore' | 'discardRecovery' | 'subscribe'>
type RecoveryItem = { snapshot: DocumentRecoverySummary; restored: boolean; error: string | null }
type DiscardRequest = { origin: HTMLButtonElement; targets: { id: string; name: string }[] }

export interface WorkspaceRecoveryPanelProps {
  api: RecoveryAPI
  onRestored(documentId: string): Promise<void | boolean>
  captureNavigationIdentity?(): string
}

function nameOf(snapshot: DocumentRecoverySummary): string {
  if (snapshot.binding.kind === 'file') return snapshot.binding.path.split(/[\\/]/).pop() || snapshot.binding.path
  return snapshot.name || snapshot.binding.suggestedName
}

function typeLabel({ kind, binding, glx, locked }: DocumentRecoverySummary): string {
  if (locked) return '口令保护的工程'
  if (glx) return '果铃工程'
  if (kind !== 'text') return 'Markdown 文档'
  const filename = binding.kind === 'file' ? binding.path : binding.suggestedName
  return workspaceFormatMatches(filename, 'html') ? 'HTML 网页' : '纯文本文档'
}

function recoverySummary(snapshot: DocumentSnapshot): DocumentRecoverySummary {
  const name = snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).pop() || snapshot.binding.path
    : snapshot.binding.suggestedName
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, binding: snapshot.binding,
    kind: snapshot.model.kind, name, dirty: snapshot.dirty, recoverable: snapshot.recoverable,
    ...(snapshot.model.resources.glx && { glx: true }),
    ...(snapshot.rawInputOnly ? { rawInputOnly: true } : {}), ...(snapshot.recoveryUnavailable ? { recoveryUnavailable: snapshot.recoveryUnavailable } : {}) }
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

/** Main's recovery journals are the only source of draft discovery and mutation. */
export function WorkspaceRecoveryPanel({ api, onRestored, captureNavigationIdentity }: WorkspaceRecoveryPanelProps) {
  const [items, setItems] = useState<RecoveryItem[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState<DiscardRequest>()
  const cancelDiscard = useCallback(() => {
    setConfirmation(undefined)
    confirmation?.origin.focus({ preventScroll: true })
  }, [confirmation])
  const container = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const unlocking = useRef(false)
  const inFlight = useRef<string | null>(null)
  const request = useRef(0)
  const operationGeneration = useRef(0)
  const navigationReader = useRef(captureNavigationIdentity); navigationReader.current = captureNavigationIdentity

  const refresh = useCallback(async () => {
    const ticket = ++request.current
    const generation = operationGeneration.current
    try {
      const recoverable = api.recoverySummaries ? await api.recoverySummaries() : (await api.recoverable()).map(recoverySummary)
      if (ticket !== request.current || generation !== operationGeneration.current) return
      setItems(current => {
        // React may apply this updater after a restore/discard has completed.
        if (ticket !== request.current || generation !== operationGeneration.current) return current
        const retained = current.filter(item => item.restored || item.snapshot.documentId === inFlight.current)
        const byId = new Map(retained.map(item => [item.snapshot.documentId, item]))
        return [...recoverable.map(snapshot => byId.get(snapshot.documentId) ?? { snapshot, restored: false, error: null }),
          ...retained.filter(item => !recoverable.some(snapshot => snapshot.documentId === item.snapshot.documentId))]
      })
      setLoadError(null)
    } catch (error) {
      if (ticket === request.current && generation === operationGeneration.current) setLoadError(message(error, '恢复稿列表暂时无法读取'))
    }
  }, [api])

  useEffect(() => {
    void refresh()
    const unsubscribe = api.subscribe(event => {
      if (event.type === 'closed') void refresh()
    })
    return () => { request.current++; unsubscribe() }
  }, [api, refresh])

  useEffect(() => {
    if (!items.length && !loadError) { setOpen(false); setConfirmation(undefined) }
  }, [items.length, loadError])
  useEffect(() => {
    if (!open || confirmation) return
    const dismiss = (event: PointerEvent) => {
      if (unlocking.current) return
      if (event.target instanceof Node && !container.current?.contains(event.target) && !panel.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (!unlocking.current && event.key === 'Escape') { setOpen(false); container.current?.querySelector('button')?.focus() }
    }
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus()
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', escape)
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', escape) }
  }, [open, confirmation])

  const navigationIsCurrent = (identity: string | undefined) => identity === undefined || navigationReader.current?.() === identity
  const navigate = async (documentId: string, identity: string | undefined) => {
    if (!navigationIsCurrent(identity)) return
    try {
      const navigation = onRestored(documentId)
      // The existing focus owner claims its tab ticket as it starts. A later
      // user navigation must not consume this row's manual-open opportunity.
      const requested = navigationReader.current?.()
      const focused = await navigation
      if (focused === false || !navigationIsCurrent(requested)) return
      setOpen(false)
      setItems(current => current.filter(item => item.snapshot.documentId !== documentId))
    } catch (error) {
      setItems(current => current.map(item => item.snapshot.documentId === documentId
        ? { ...item, restored: true, error: `恢复稿已打开，但暂时无法定位：${message(error, '请重试打开')}` } : item))
    }
  }

  const restore = async (documentId: string, alreadyRestored: boolean, mode?: 'unbound' | 'saved') => {
    if (inFlight.current) return
    const navigation = navigationReader.current?.()
    inFlight.current = documentId; operationGeneration.current++; setBusy(documentId)
    try {
      if (!alreadyRestored) {
        const item = items.find(value => value.snapshot.documentId === documentId)
        // The native dialog is mounted outside the recovery panel. Its own
        // pointer and Escape gestures must not dismiss the draft list.
        unlocking.current = !!item?.snapshot.locked && mode !== 'saved'
        const snapshot = item?.snapshot.locked && mode !== 'saved'
          ? await unlockGlx(nameOf(item.snapshot), async passphrase => {
            if (!window.desktopAPI?.glx) throw new Error('工程恢复服务尚未就绪。')
            return window.desktopAPI.glx({ type: 'restore', documentId, passphrase, unbound: mode === 'unbound' })
          })
          : mode ? await api.restore(documentId, mode) : await api.restore(documentId)
        if (!snapshot) return
        if (mode === 'saved' || snapshot.documentId !== documentId) {
          operationGeneration.current++
          setItems(current => current.filter(item => item.snapshot.documentId !== snapshot.documentId || item.snapshot.documentId === documentId)
            .map(item => item.snapshot.documentId === documentId ? { snapshot: recoverySummary(snapshot), restored: true, error: null } : item))
          await navigate(snapshot.documentId, navigation)
          return
        }
        operationGeneration.current++
        setItems(current => current.map(item => item.snapshot.documentId === documentId ? { ...item, restored: true, error: null } : item))
      }
      await navigate(documentId, navigation)
    } catch (error) {
      setItems(current => current.map(item => item.snapshot.documentId === documentId
        ? { ...item, error: `恢复失败：${message(error, '请稍后重试')}` } : item))
    } finally { unlocking.current = false; operationGeneration.current++; inFlight.current = null; setBusy(null) }
  }

  const discard = async (documentIds: string[]) => {
    if (inFlight.current) return
    if (!documentIds.length) return
    inFlight.current = documentIds[0]; operationGeneration.current++; setBusy(documentIds.length === 1 ? documentIds[0] : 'all')
    try {
      for (const documentId of documentIds) {
        inFlight.current = documentId
        try {
          await api.discardRecovery(documentId)
          operationGeneration.current++
          setItems(current => current.filter(item => item.snapshot.documentId !== documentId))
        } catch (error) {
          setItems(current => current.map(item => item.snapshot.documentId === documentId
            ? { ...item, error: `丢弃失败：${message(error, '请稍后重试')}` } : item))
        }
      }
    } finally { operationGeneration.current++; inFlight.current = null; setBusy(null) }
  }

  if (!items.length && !loadError) return null
  const names = distinguishTabNames(items.map(({ snapshot }) => ({
    name: nameOf(snapshot), path: snapshot.binding.kind === 'file' ? snapshot.binding.path : '',
  })))
  const discardable = items.flatMap((item, index) => item.restored || item.snapshot.recoveryUnavailable
    ? [] : [{ id: item.snapshot.documentId, name: names[index] }])
  return <div ref={container} className="workspace-recovery">
    <button type="button" aria-expanded={open} aria-controls="workspace-recovery-panel-details" onClick={() => setOpen(value => !value)}>
      {items.length ? `恢复稿（${items.length}）` : '恢复稿'}{loadError ? ' · 列表读取失败' : ''}
    </button>
    {open && createPortal(<aside ref={panel} tabIndex={-1} id="workspace-recovery-panel-details" className="workspace-recovery-panel" aria-label="未保存文档的恢复稿">
    <div className="workspace-recovery-panel__header">
      <div><h2>发现未保存的恢复稿</h2><p>恢复稿保存在本机；恢复后仍需保存到文件。原文件若已移动或删除，可将恢复内容另存。</p></div>
      <FitRow className="workspace-recovery-panel__header-actions">
        <button type="button" disabled={busy !== null} onClick={() => void refresh()}>刷新列表</button>
        <button type="button" className="recovery-discard" disabled={busy !== null || !discardable.length}
          title="丢弃全部尚未恢复的恢复稿，保留用户文件"
          onClick={event => setConfirmation({ origin: event.currentTarget, targets: discardable })}>丢弃全部恢复稿</button>
        <button type="button" onClick={() => { setOpen(false); container.current?.querySelector('button')?.focus() }}>关闭</button>
      </FitRow>
    </div>
    <DismissibleError message={loadError ? loadError + '。请重试读取。' : null} />
    <ul>{items.map((item, index) => {
      const id = item.snapshot.documentId, name = names[index]
      return <li key={id}>
        <div><strong>{name}</strong><span>{typeLabel(item.snapshot)} · {item.restored ? '已恢复，等待打开' : '尚未恢复'}</span>
          {item.snapshot.binding.kind === 'file' && <small title={item.snapshot.binding.path}>{item.snapshot.binding.path}</small>}</div>
        <DismissibleError message={item.snapshot.recoveryUnavailable} />
        <DismissibleError message={item.error} />
        <FitRow className="workspace-recovery-panel__actions">
          {item.snapshot.recoveryUnavailable ? <button type="button" disabled={busy !== null} onClick={() => void restore(id, false, 'saved')}>保留损坏记录后打开已保存稿</button> : <>
          <button type="button" disabled={busy !== null} onClick={() => void restore(id, item.restored)}>{item.restored ? '打开已恢复稿' : item.snapshot.rawInputOnly ? '打开文件并接续原始输入' : '恢复并打开'}</button>
          {!item.restored && !item.snapshot.rawInputOnly && item.snapshot.binding.kind === 'file' && <button type="button" disabled={busy !== null}
            title="保留内容与撤销历史，重新选择保存位置；不改动原文件" onClick={() => void restore(id, false, 'unbound')}>恢复为未命名稿</button>}
          {!item.restored && <button type="button" className="recovery-discard" disabled={busy !== null} title="只丢弃这份恢复稿，保留用户文件"
            onClick={event => setConfirmation({ origin: event.currentTarget, targets: [{ id, name }] })}>丢弃恢复稿</button>}
          </>}
        </FitRow>
      </li>
    })}</ul>
    </aside>, document.body)}
    {open && confirmation && createPortal(<div className="workspace-recovery-confirm">
      <ConfirmDialog open danger title={confirmation.targets.length === 1
        ? '丢弃“' + confirmation.targets[0].name + '”的恢复稿？'
        : '丢弃这 ' + confirmation.targets.length + ' 份恢复稿？'}
        message="未保存的修改将永久删除，无法撤销。已保存的文件不受影响。"
        details={confirmation.targets.length > 1 && <ul>{confirmation.targets.map(({ id, name }) => <li key={id}>{name}</li>)}</ul>}
        cancelLabel="保留恢复稿" confirmLabel="确认丢弃" onCancel={cancelDiscard}
        onConfirm={() => {
          setConfirmation(undefined)
          void discard(confirmation.targets.map(target => target.id))
        }} />
    </div>, document.body)}
  </div>
}
