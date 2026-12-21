import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { GeometryPoint } from '../../../core/components/geometry'
import { createComponentReferenceCapture, lockedAssetReader } from '../../../core/components/library/references'
import { usedOriginalIds } from '../../../core/course/embeddedSourceLink'
import { componentContainerForInstance, embeddedSourceId, type ComponentInstance, type OfficeCellReference, type OfficeView } from '../../../shared/contracts/component-platform/project'
import type { EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import type { PptxPreviewSnapshot } from '../../../shared/workbench/officePreview'
import { commitEmbeddedOffice, editEmbeddedOffice, extractEmbeddedOffice, readEmbeddedOffice,
  type EmbeddedOfficeOwner } from '../../composition/embeddedOffice'
import { useCourseTableSources } from '../../composition/XlsxCourseTables'
import type { OfficeEditorHandle } from '../../documentFiles/office/officeEditorHandle'
import { useEditorStore } from '../../store/editorStore'
import { usePropertyDraftFlush } from '../properties/PropertyControls'
import { EmbeddedOfficeEditorFrame } from './EmbeddedOfficeEditorFrame'
import { EmbeddedOfficeEditorDesign, type DesignTarget } from './EmbeddedOfficeEditorDesign'
import { EmbeddedWorkbookEditor, workbookTarget, type OriginalWorkbookTarget } from './EmbeddedWorkbookEditor'

const Word = lazy(async () => ({ default: (await import('../../documentFiles/office/DocxFileEditor')).DocxFileEditor }))
const Slides = lazy(async () => ({ default: (await import('../../documentFiles/office/PptxFileEditor')).PptxFileEditor }))

type OfficeTarget = { instanceId: string; host: HTMLElement; view: OfficeView }
type OriginalWordTarget = { owner: EmbeddedOfficeOwner; host: null; instanceId?: never; view: Extract<OfficeView, { format: 'docx' }> }
export type OriginalOfficeTarget = OriginalWorkbookTarget | OriginalWordTarget
type Target = { context: string; owner: EmbeddedOfficeOwner } & (OfficeTarget | DesignTarget | ReturnType<typeof workbookTarget>)

/** A shared original has the same edit restrictions whether opened from a placement or from the file list. */
export function embeddedEditorBlockReason(assetId: string) {
  const { activeStateId, snapshot, project, views } = useEditorStore.getState().courseView
  if (activeStateId) return '请回到母版编辑内嵌原件。'
  if (snapshot?.humanEditingBlocked) return '当前工程正在生成，暂时无法编辑。'
  if (!project || !snapshot) return '请先打开工程。'
  const resources = views.find(item => item.documentId === snapshot.documentId)?.model.resources
  const locked = lockedAssetReader(project, assetId, createComponentReferenceCapture(project, resources))
  if (!locked) return
  const surface = componentContainerForInstance(project, locked.id)
  const label = [surface?.title, locked.name || locked.id].filter(Boolean).join(' / ')
  return '“' + label + '”使用这份原件且已锁定。请先解锁该对象或所在分组，再编辑原件。'
}

function originalOwner(assetId: string): EmbeddedOfficeOwner {
  const blocked = embeddedEditorBlockReason(assetId)
  if (blocked) throw new Error(blocked)
  const { documentId, epoch } = useEditorStore.getState().courseView.snapshot!
  return { documentId, epoch, assetId }
}

/** A shared original can be hidden or used only by another document. */
export function originalWordTarget(assetId: string): OriginalWordTarget {
  return { host: null, owner: originalOwner(assetId), view: { assetId, format: 'docx' } }
}

export function originalWorkbookTarget({ assetId, sheet, cell }: OfficeCellReference): OriginalWorkbookTarget {
  return { host: null, owner: originalOwner(assetId), sheet, cell: cell.replaceAll('$', '').toUpperCase() }
}

/** The visible markup is a projection. One click selects the whole placement,
 * and only an explicit edit enters the professional editor for its source. */
export function useEmbeddedOfficeEditor(hostFor: (id: string) => HTMLElement | null | undefined, context: string) {
  const [target, setTarget] = useState<Target | null>(null)
  const reveal = useEditorStore(state => state.workbookReveal)
  useLayoutEffect(() => { setTarget(null) }, [context])
  const open = useCallback((instance: ComponentInstance, point?: GeometryPoint, address?: { sheet: string; cell: string }) => {
    const host = hostFor(instance.id), view = instance.authoring?.officeView, design = instance.authoring?.designView
    if (!host || (!view && !design && !instance.authoring?.workbook)) return
    const { courseView, setStatus } = useEditorStore.getState()
    if (!courseView.snapshot) return
    const { documentId, epoch } = courseView.snapshot
    const assetId = embeddedSourceId(instance.authoring)!
    const blocked = embeddedEditorBlockReason(assetId)
    if (blocked) return setStatus(blocked)
    const placement = view ? { host, instanceId: instance.id, view }
      : design ? { host, instanceId: instance.id, design, point } : { ...workbookTarget(instance, host, point), ...address }
    const next = { context, owner: { documentId, epoch, assetId }, ...placement }
    // A failed flush (e.g. an unapplied slide property) retains the old editor.
    const enter = () => setTarget(previous => previous ?? next)
    if ('direct' in placement && placement.direct) flushSync(enter)
    else enter()
  }, [hostFor, context])
  useEffect(() => {
    if (!reveal || useEditorStore.getState().workbookReveal !== reveal) return
    const { courseView, setStatus } = useEditorStore.getState()
    const { instanceId, sheet, cell, version } = reveal
    const instance = courseView.project?.instances[instanceId], book = instance?.authoring?.workbook
    if (courseView.selectedInstanceId !== instanceId || !instance || !book) return
    useEditorStore.setState({ workbookReveal: undefined })
    if (courseView.project?.assets[book.assetId]?.workbookVersion !== version || !hostFor(instanceId)) {
      setStatus('请在当前稿核对表格的位置与版本，双击表格打开原件。')
      return
    }
    open(instance, undefined, { sheet, cell })
  }, [reveal, open, hostFor])
  const close = (message?: string) => {
    setTarget(current => current === target ? null : current)
    if (message) useEditorStore.getState().setStatus(message)
  }
  return { open, editor: target?.context === context && <OfficeSession key={target.instanceId} target={target} close={close} /> }
}

export function OfficeSession({ target, close }: { target: Target | OriginalOfficeTarget; close(notice?: string): void }) {
  const enterEditor = useCourseTableSources()?.workbooks.enterEditor
  const [workbook, setWorkbook] = useState<OriginalWorkbookTarget>()
  useLayoutEffect(() => {
    const { documentId, epoch, assetId } = target.owner
    return enterEditor?.(documentId, epoch, assetId)
  }, [enterEditor, target])
  if ('design' in target) return <>
    <EmbeddedOfficeEditorDesign target={target} close={close} openWorkbook={ref => setWorkbook(originalWorkbookTarget(ref))} />
    {workbook && <OfficeSession target={workbook} close={() => setWorkbook(undefined)} />}
  </>
  return 'view' in target
    ? <EmbeddedOfficeEditor target={target} close={close} />
    : <EmbeddedWorkbookEditor target={target} close={close} />
}

function slideSnapshot(snapshot: EmbeddedOfficeSnapshot): PptxPreviewSnapshot {
  if (snapshot.inspection.format !== 'pptx') throw new Error('原件类型已变化，请重新选择幻灯片。')
  return { ...snapshot, inspection: snapshot.inspection }
}

function EmbeddedOfficeEditor({ target, close }: { target: (OfficeTarget & { owner: EmbeddedOfficeOwner }) | OriginalWordTarget; close(): void }) {
  const { instanceId, host, owner, view } = target
  const address = instanceId ?? { assetId: owner.assetId }
  const kernel = useEditorStore(state => state.courseKernel)
  const course = useEditorStore(state => state.courseView.snapshot)
  const project = useEditorStore(state => state.courseView.project)
  const source = project?.assets[owner.assetId]
  const instance = instanceId ? project?.instances[instanceId] : undefined
  const active = course?.documentId === owner.documentId && course.epoch === owner.epoch &&
    (instanceId ? instance?.authoring?.officeView?.assetId === owner.assetId
      : !!project && !!source?.officeVersion && usedOriginalIds(project).has(owner.assetId))
  const editor = useRef<OfficeEditorHandle>(null)
  const [snapshot, setSnapshot] = useState<EmbeddedOfficeSnapshot>()
  const [dirty, setDirty] = useState(false)
  const [applying, setApplying] = useState(false)
  const [slideSession, resetSlides] = useState(0)
  const [error, setError] = useState('')
  const report = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))
  const read = () => readEmbeddedOffice(kernel, address, owner)
  useEffect(() => {
    if (!active) { close(); return }
    if (applying || snapshot && source?.officeVersion === snapshot.binding.fileVersion) return
    let cancelled = false
    void read().then(result => {
      if (!cancelled) { setError(''); setSnapshot(result) }
    }, reason => { if (!cancelled) report(reason) })
    return () => { cancelled = true }
  }, [kernel, active, owner, instanceId, applying, source?.officeVersion])

  // A click away and a simultaneous save may both request the same edit.
  // The Office editor owns the live composition and the GLX owns its ACK.
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const flush = () => {
    if (pending.current) return pending.current
    if (!editor.current) return Promise.resolve(!dirty)
    return pending.current = editor.current.flush().catch(reason => { report(reason); return false })
      .finally(() => { pending.current = undefined })
  }
  usePropertyDraftFlush(flush, {
    documentId: owner.documentId, hasDirty: () => dirty || applying, readDraft: () => null, inFlight: () => pending.current,
  })
  if (!active) return null
  const apply = async (update: Promise<EmbeddedOfficeSnapshot>) => {
    setApplying(true)
    try {
      const saved = await update
      setError(''); setSnapshot(saved)
      return saved
    } finally { setApplying(false) }
  }
  const finish = async () => { if (await flush()) close() }
  const extract = async () => {
    try { await extractEmbeddedOffice(kernel, address, owner) }
    catch (reason) { report(reason) }
  }
  const name = source?.filename ?? instance?.name ?? (view.format === 'pptx' ? '演示文稿' : '文档')
  const props = {
    name, ref: editor, onDirtyChange: setDirty,
    onUndo: () => kernel.bridge.undo(owner.documentId),
    onRedo: () => kernel.bridge.redo(owner.documentId),
    onSave: async () => {
      try { return Boolean(await useEditorStore.getState().saveCourseDocument(false, undefined, owner.documentId)) }
      catch (reason) { report(reason); return false }
    },
  }
  const current = snapshot && { ...snapshot, draftDirty: course.dirty,
    history: { ...snapshot.history, undoDepth: course.undoDepth, redoDepth: course.redoDepth } }
  const loading = <p role="status">正在打开内嵌原件…</p>
  return <EmbeddedOfficeEditorFrame host={host} format={view.format} name={name}
    finish={finish} extract={current ? extract : undefined} error={error}>
    <Suspense fallback={loading}>
      {!current ? !error && loading : view.format === 'docx'
        ? <Word {...props} snapshot={current} initialParagraph={(view.start ?? 1) - 1}
          onEdit={(binding, content) => apply(editEmbeddedOffice(kernel, address, binding, content, owner))} />
        : <Slides key={slideSession} {...props} snapshot={slideSnapshot(current)} initialSlidePart={view.slidePart}
          isDisplayedSlide={part => Object.values(kernel.readView().project?.instances ?? {}).some(item => {
            const displayed = item.authoring?.officeView
            return displayed?.format === 'pptx' && displayed.assetId === owner.assetId && displayed.slidePart === part
          })}
          onDiscardLocalChanges={async () => {
            const original = await read()
            setSnapshot(original); setDirty(false); setError('')
            resetSlides(n => n + 1)
          }}
          onCommit={async (binding, bytes) => slideSnapshot(await apply(commitEmbeddedOffice(kernel, address, binding, bytes, owner)))}
          onEdit={async (edits, chartText) => { await apply(editEmbeddedOffice(kernel, address, current.binding, { format: 'pptx', edits, chartText }, owner)) }}
          onReload={() => read().then(setSnapshot, report)} />}
    </Suspense>
  </EmbeddedOfficeEditorFrame>
}
