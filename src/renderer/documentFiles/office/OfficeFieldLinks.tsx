import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Link2, TriangleAlert } from 'lucide-react'
import { isWordSource, officeWorkbookKey, type OfficeField } from '../../../shared/workbench/officeFields'
import { movedWorkspaceSourcePath, type WorkspaceSourceMove } from '../../../shared/workbench/workspaceFiles'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { LessonFileTab } from '../../lessonWorkspace/controller/useDocumentTabsController'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { useRestoredRoots, useWorkspaceSources } from '../../lessonWorkspace/useWorkspaceSources'
import { OfficeFieldDialog, officeFieldTitle, type FieldTarget, type FieldTableStart } from './OfficeFieldDialog'
import { wordTargetKey, type WorkspaceOfficeLinksRequest, type WorkspaceOfficeLinksResponse } from '../../../shared/workbench/workspaceOfficeLinks'

const FieldHost = createContext<{
  count: number; presentation: boolean; disabled: boolean; issue?: string; status?: string
  open(target?: FieldTarget, table?: FieldTableStart): void
} | null>(null)

export function OfficeFieldButton({ target, table, disabled }: { target?: FieldTarget; table?: FieldTableStart; disabled: boolean }) {
  const host = useContext(FieldHost)
  if (!host) return null
  const label = officeFieldTitle(host.presentation)
  return <button type="button" aria-label={label} aria-haspopup="dialog" disabled={disabled || host.disabled}
    title={host.issue || (table ? '从所选单元格按区域关联 Excel，也可以关联一处文字' : host.presentation ? '用 Excel 单元格、Word 文档主标题或段落更新幻灯片中的文字，管理已有的关联'
      : '用工作簿单元格更新文中的数字或文字，管理已有的关联')}
    onMouseDown={event => event.preventDefault()} onClick={() => host.open(target, table)}>
    {host.issue ? <TriangleAlert size={15} color="var(--apricot)" /> : <Link2 size={15} />}
    {label}{host.status ? ' · ' + host.status : host.count ? ' · ' + host.count : ''}
  </button>
}

function notice(result: WorkspaceOfficeLinksResponse) {
  return [...result.notices, ...(result.conflicts.length ? ['有关联处已手动修改，保留了当前文字。'] : [])].join(' ')
}

type Relocate = Extract<WorkspaceOfficeLinksRequest['request'], { action: 'relocate' }>
function pendingMoves(fields: OfficeField[], proposals: ReadonlyMap<string, WorkspaceSourceMove>) {
  const byPath = new Map<string, Relocate>()
  for (const { id, source } of fields) {
    const move = proposals.get(id)
    if (!move || source.mode === 'pinned' || source.path !== move.from) continue
    const key = JSON.stringify([normalizeWorkspacePath(move.from), normalizeWorkspacePath(move.to)])
    const group = byPath.get(key)
    if (group) group.fieldIds.push(id)
    else byPath.set(key, { action: 'relocate', ...move, fieldIds: [id] })
  }
  return [...byPath.values()]
}

interface Props {
  tab: LessonFileTab
  capture(): Promise<LessonFileTab | null>
  children: ReactNode
}

export function OfficeFieldLinks(props: Props) {
  const { directory, files } = useWorkspaceMediaSource()
  if (!directory || !files || props.tab.kind === 'spreadsheet') return props.children
  return <FieldSession {...props} directory={directory} files={files} />
}

function FieldSession({ tab, capture, directory, files, children }: Props & {
  directory: string; files: NonNullable<ReturnType<typeof useWorkspaceMediaSource>['files']>
}) {
  const snapshot = tab.pptxSnapshot ?? tab.officeSnapshot
  const info = snapshot?.inspection
  const fields = info && info.format !== 'xlsx' ? info.workspaceFields ?? [] : []
  const outside = !tab.path || !normalizeWorkspacePath(tab.path).startsWith(normalizeWorkspacePath(directory).replace(/\/$/, '') + '/')
  const [issue, setIssue] = useState('')
  const [loading, setLoading] = useState(false)
  const [panel, setPanel] = useState<{ result: WorkspaceOfficeLinksResponse; target?: FieldTarget; table?: FieldTableStart }>()
  const [pending, setPending] = useState<{
    paths?: string[]
    interrupted?: { path: string; bindingVersion: number; fields: Set<string> }
  }>()
  const currentFields = panel?.result.inspection.fields ?? fields
  // A confirmed workspace move belongs to the fields that existed at that time.
  // Never infer a new location from a similarly named file after reopening.
  const [proposals, setProposals] = useState(new Map<string, WorkspaceSourceMove>())
  useEffect(() => { setProposals(previous => previous.size ? new Map() : previous) }, [directory])
  const moves = pendingMoves(currentFields, proposals)
  const waiting = new Set(moves.flatMap(move => move.fieldIds))
  const live = outside ? [] : fields.filter(item => item.source.mode === 'live' && !waiting.has(item.id))
  const root = useWorkspaceSources(directory, live.map(item => item.source.path), paths => {
    if (restored !== null) return
    setPending(previous => ({ ...previous, paths: [...new Set([...previous?.paths ?? [], ...paths])] }))
  }, setIssue, changes => {
    if (restored !== null) return
    setProposals(previous => {
      const next = new Map(previous)
      for (const { id, source } of currentFields) {
        if (source.mode === 'pinned') continue
        const from = source.path, prior = previous.get(id)
        const to = movedWorkspaceSourcePath(prior?.from === from ? prior.to : from, changes)
        if (to === from) next.delete(id)
        else if (to) next.set(id, { from, to })
      }
      return next
    })
  })
  const restored = useRestoredRoots(outside ? undefined : root, [tab.path]).get(tab.path)
  const workspaceId = root?.workspaceId
  const paused = !!(outside || restored === undefined || tab.officePending || tab.officeSaveAsPending || tab.officeStale || tab.officeClosePending ||
    tab.officeCloseLocked || tab.officeWindowSuspended || panel || loading)
  // Watcher state belongs to the open document, not its undo stack. Repeated
  // notifications for a version the author just undid must leave redo intact.
  // A saved row/column operation moves an Excel field within the same workbook.
  // Its old and new addresses must remember the same observed revision.
  const [seen, setSeen] = useState<Record<string, { version?: string; review: boolean }>>({})
  const key = ({ id, source }: OfficeField) => JSON.stringify([workspaceId, id,
    isWordSource(source) ? [source.path, wordTargetKey(source.target)] : officeWorkbookKey(source)])
  const reading = ({ id, source, lastValue, adoptedVersion }: OfficeField) =>
    JSON.stringify([workspaceId, tab.id, id, source, lastValue, adoptedVersion])
  function record(result: WorkspaceOfficeLinksResponse, checked: OfficeField[] = [], request?: WorkspaceOfficeLinksRequest['request']) {
    setIssue(notice(result))
    if (request?.action === 'unlinkMany' || request?.action === 'unlink' || request?.action === 'relink' && !result.conflicts.includes(request.id)) {
      setProposals(previous => {
        const next = new Map(previous)
        if (request.action === 'unlinkMany') request.fieldIds.forEach(id => next.delete(id))
        else next.delete(request.id)
        return next
      })
    }
    setSeen(previous => {
      const next = { ...previous }
      for (const field of result.inspection.fields) {
        if (request?.action === 'relocate' && request.fieldIds.includes(field.id)) {
          // Even moving back to a previously observed path needs a fresh comparison.
          delete next[key(field)]
          continue
        }
        const version = result.observed?.[field.id], review = !!result.review?.includes(field.id)
        if (!version && !review && !checked.some(item => item.id === field.id)) continue
        next[key(field)] = { version: version ?? previous[key(field)]?.version, review }
      }
      return next
    })
  }
  useEffect(() => {
    if (!workspaceId || !snapshot || paused || restored || tab.officeInputDirty) return
    const unchecked = live.filter(field => !seen[key(field)])
    const checkOnly = unchecked.length > 0
    // A user edit can commit while the watcher is reading a source. Wait for
    // the tab's pending input to settle, then carry only untouched fields to
    // the newer draft. A failure on the same binding never schedules a retry.
    const failed = pending?.interrupted
    const retry = failed && failed.path === snapshot.binding.path && failed.bindingVersion < snapshot.binding.bindingVersion
      ? failed.fields : undefined
    const batch = checkOnly ? unchecked : live.filter(field => pending?.paths?.includes(field.source.path) ||
      !field.conflict && retry?.has(reading(field)))
    if (pending && !checkOnly) setPending(undefined)
    if (!batch.length) return
    setLoading(true)
    void files({ type: 'workspace-office-links', workspaceId, binding: snapshot.binding,
      request: { action: 'refresh', liveOnly: true, fieldIds: batch.map(field => field.id),
        changedPaths: [...new Set(batch.map(field => field.source.path))],
        ...(checkOnly ? { checkOnly: true } : {
          observed: Object.fromEntries(batch.flatMap(field => {
            const version = seen[key(field)].version
            return version ? [[field.id, version]] : []
          })),
          review: batch.filter(field => seen[key(field)].review).map(field => field.id),
        }) } })
      .then(result => record(result, unchecked), reason => {
        setIssue(reason instanceof Error ? reason.message : String(reason))
        if (checkOnly) setSeen(previous => ({ ...previous, ...Object.fromEntries(unchecked.map(field => [key(field), { review: true }])) }))
        else {
          const { path, bindingVersion } = snapshot.binding
          const interrupted = { path, bindingVersion, fields: new Set(batch.map(reading)) }
          setPending(previous => ({ ...previous, interrupted }))
        }
      })
      .finally(() => setLoading(false))
  }, [workspaceId, snapshot, paused, restored, tab.officeInputDirty, pending, files, seen, proposals])

  async function open(target?: FieldTarget, table?: FieldTableStart) {
    if (!workspaceId || paused) return
    setLoading(true)
    try {
      // Draining a just-edited paragraph may advance the binding.
      const current = await capture()
      const binding = current?.pptxSnapshot?.binding ?? current?.officeSnapshot?.binding
      if (!binding) return
      const result = await files({ type: 'workspace-office-links', workspaceId, binding, request: { action: 'inspect' } })
      setPanel({ result, target, table })
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { setLoading(false) }
  }
  const review = currentFields.filter(field =>
    field.source.mode === 'live' && !waiting.has(field.id) && seen[key(field)]?.review).map(field => field.id)
  const warning = outside ? '文稿在当前工作空间外，已暂停关联。请打开文稿和来源文件所在的工作空间。'
    : restored ? '历史副本已暂停关联。请将副本文件夹作为工作空间打开。'
    : issue || (fields.some(field => field.conflict) ? '有关联处已手动修改，保留了当前文字。' : '')
      || (review.length ? '已保留文稿中的文字。请核对来源后点击刷新，继续跟随。' : '')
  const status = outside ? '工作空间外' : restored ? '历史副本' : moves.length ? '新位置待确认' : review.length ? '待核对' : undefined
  const hint = moves.length && !outside && restored === null ? '来源已移动，请确认新位置。已暂停跟随原路径。' : warning
  return <FieldHost.Provider value={{ count: fields.length, presentation: tab.kind === 'presentation', disabled: paused || !workspaceId, issue: hint, open, status }}>
    {children}
    {panel && workspaceId && restored !== undefined && <OfficeFieldDialog {...panel} files={files} workspaceId={workspaceId}
      restored={restored} moves={moves}
      disabled={!!(tab.officePending || tab.officeStale || tab.officeClosePending || tab.officeWindowSuspended)}
      notice={restored ? issue : warning} review={review} onChange={(result, request) => { record(result, [], request); setPanel({ result }) }} onClose={() => setPanel(undefined)} />}
  </FieldHost.Provider>
}
