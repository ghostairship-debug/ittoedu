import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { EmbeddedOfficeEditorFrame } from './EmbeddedOfficeEditorFrame'
import { invertMatrix, transformPoint, type GeometryPoint } from '../../../core/components/geometry'
import { usedOriginalIds } from '../../../core/course/embeddedSourceLink'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import type { ComponentInstance, CourseProjectV10 } from '../../../shared/contracts/component-platform/project'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import { editEmbeddedWorkbook, extractEmbeddedWorkbook, readEmbeddedWorkbook } from '../../composition/embeddedWorkbook'
import type { EmbeddedOfficeOwner } from '../../composition/embeddedOffice'
import type { OfficeEditorHandle } from '../../documentFiles/office/officeEditorHandle'
import { useEditorStore } from '../../store/editorStore'

const XlsxFileEditor = lazy(async () => ({ default: (await import('../../documentFiles/office/XlsxFileEditor')).XlsxFileEditor }))

/** Read the displayed addresses, including skipped hidden rows/columns. The
 * generated table fills its frame with equal rows and columns. Its DOM may
 * live in another realm, so use the same affine mapping as hit testing. */
function clickedCell(host: HTMLElement, data: ComponentInstance['data'], point?: GeometryPoint) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return
  const matrix = point && componentClientMatrix(host)
  const local = point && matrix ? transformPoint(invertMatrix(matrix), point) : { x: 0, y: 0 }
  const rows: string[][] = []
  for (const token of scanHtmlSource(data.html).tokens) {
    if (token.kind !== 'start-tag') continue
    if (token.name === 'tr') rows.push([])
    const cell = token.attributes?.find(a => a.name === 'data-cell')?.decodedValue
    if (cell && position(cell)) rows.at(-1)?.push(cell)
  }
  const at = (n: number, size: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(n * count / size)))
  const row = rows[at(local.y, host.offsetHeight, rows.length)]
  return row?.[at(local.x, host.offsetWidth, row.length)]
}

export function workbookTarget(instance: ComponentInstance, host: HTMLElement, point?: GeometryPoint) {
  const view = instance.authoring!.workbook!
  const cell = clickedCell(host, instance.data, point) ?? view.range.split(':')[0].replaceAll('$', '')
  return { instanceId: instance.id, host, sheet: view.sheet, assetId: view.assetId, cell: position(cell) ? cell : 'A1' }
}

export type OriginalWorkbookTarget = { owner: EmbeddedOfficeOwner; instanceId?: never; host: null; sheet: string; cell: string }

type WorkbookTarget = (ReturnType<typeof workbookTarget> & { owner: EmbeddedOfficeOwner }) | OriginalWorkbookTarget
function currentWorkbook(project: CourseProjectV10 | null, { instanceId, owner: { assetId } }: WorkbookTarget) {
  if (!project) return false
  return instanceId ? project.instances[instanceId]?.authoring?.workbook?.assetId === assetId
    : !!project.assets[assetId]?.workbookVersion && usedOriginalIds(project).has(assetId)
}

export function EmbeddedWorkbookEditor({ target, close }: { target: WorkbookTarget; close(): void }) {
  const { instanceId, host, sheet, cell, owner } = target
  const { assetId } = owner
  const address = instanceId ?? { assetId }
  const kernel = useEditorStore(state => state.courseKernel)
  const course = useEditorStore(state => state.courseView.snapshot)
  const source = useEditorStore(state => state.courseView.project?.assets[assetId])
  const project = useEditorStore(state => state.courseView.project)
  const [snapshot, setSnapshot] = useState<OfficeDocumentSnapshot>()
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const editor = useRef<OfficeEditorHandle>(null)
  const active = course && course.documentId === owner.documentId && course.epoch === owner.epoch && currentWorkbook(project, target)
  const requireCurrentView = () => {
    const current = kernel.readView()
    if (current.activeDocumentId !== owner.documentId || current.snapshot?.epoch !== owner.epoch ||
      !currentWorkbook(current.project, target))
      throw new Error('编辑的工作簿已切换，请回到原工程后重试。')
  }
  const finish = async () => {
    if (!editor.current || await editor.current.flush()) close()
  }
  const report = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))
  useEffect(() => {
    if (!active) { close(); return }
    if (applying || snapshot && source?.workbookVersion === snapshot.binding.fileVersion) return
    let cancelled = false
    void readEmbeddedWorkbook(kernel, address).then(result => {
      if (!cancelled) { setError(''); setSnapshot(result) }
    }, reason => { if (!cancelled) report(reason) })
    return () => { cancelled = true }
  }, [kernel, active, instanceId, assetId, applying, source?.workbookVersion])
  if (!active) return null
  const name = source?.filename ?? (instanceId && project?.instances[instanceId]?.name) ?? '工作簿'
  const extract = async () => {
    try {
      if (!await editor.current?.flush()) return
      requireCurrentView()
      await extractEmbeddedWorkbook(kernel, address)
    } catch (reason) { report(reason) }
  }
  const save = async () => {
    try { return Boolean(await useEditorStore.getState().saveCourseDocument(false, undefined, course.documentId)) }
    catch (reason) { report(reason); return false }
  }
  const refreshing = !applying && source?.workbookVersion && source.workbookVersion !== snapshot?.binding.fileVersion
  const loading = <p role="status">正在打开内嵌工作簿…</p>
  return <EmbeddedOfficeEditorFrame host={host} format="xlsx" name={name} finish={finish} extract={snapshot ? extract : undefined} error={error}
    save={host ? undefined : save}>
    <Suspense fallback={loading}>
      {refreshing && snapshot && !error && loading}
      {snapshot ? <XlsxFileEditor ref={editor} name={name} active={!refreshing} embedded={{ sheet, cell,
        bindingKey: JSON.stringify([course.documentId, course.epoch, 'workbook', instanceId, assetId]) }}
        snapshot={{ ...snapshot, draftDirty: course.dirty, history: { ...snapshot.history, undoDepth: course.undoDepth, redoDepth: course.redoDepth } }}
        onEdit={async (binding, content) => {
          requireCurrentView()
          setApplying(true)
          try {
            const result = await editEmbeddedWorkbook(kernel, address, binding, content)
            setSnapshot(result)
            return result
          } finally { setApplying(false) }
        }}
        onUndo={() => kernel.bridge.undo(course.documentId)} onRedo={() => kernel.bridge.redo(course.documentId)}
        onSave={save} /> : !error && loading}
    </Suspense>
  </EmbeddedOfficeEditorFrame>
}
