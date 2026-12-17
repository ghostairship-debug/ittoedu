import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { EmbeddedOfficeEditorFrame } from './EmbeddedOfficeEditorFrame'
import { invertMatrix, transformPoint, type GeometryPoint } from '../../../core/components/geometry'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import type { ComponentInstance } from '../../../shared/contracts/component-platform/project'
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

export function EmbeddedWorkbookEditor({ target, close }: { target: ReturnType<typeof workbookTarget> & { owner: EmbeddedOfficeOwner }; close(): void }) {
  const { instanceId, host, assetId, sheet, cell, owner } = target
  const kernel = useEditorStore(state => state.courseKernel)
  const course = useEditorStore(state => state.courseView.snapshot)
  const source = useEditorStore(state => state.courseView.project?.assets[assetId])
  const instance = useEditorStore(state => state.courseView.project?.instances[instanceId])
  const [snapshot, setSnapshot] = useState<OfficeDocumentSnapshot>()
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const editor = useRef<OfficeEditorHandle>(null)
  const active = course && course.documentId === owner.documentId && course.epoch === owner.epoch
    && instance?.authoring?.workbook?.assetId === assetId
  const requireCurrentView = () => {
    const current = kernel.readView()
    if (current.activeDocumentId !== owner.documentId || current.snapshot?.epoch !== owner.epoch ||
      current.project?.instances[instanceId]?.authoring?.workbook?.assetId !== assetId)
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
    void readEmbeddedWorkbook(kernel, instanceId).then(result => {
      if (!cancelled) { setError(''); setSnapshot(result) }
    }, reason => { if (!cancelled) report(reason) })
    return () => { cancelled = true }
  }, [kernel, active, instanceId, applying, source?.workbookVersion])
  if (!active) return null
  const name = source?.filename ?? instance.name ?? '工作簿'
  const extract = async () => {
    try {
      if (!await editor.current?.flush()) return
      requireCurrentView()
      await extractEmbeddedWorkbook(kernel, instanceId)
    } catch (reason) { report(reason) }
  }
  const save = async () => {
    try { return Boolean(await useEditorStore.getState().saveCourseDocument(false, undefined, course.documentId)) }
    catch (reason) { report(reason); return false }
  }
  const refreshing = !applying && source?.workbookVersion && source.workbookVersion !== snapshot?.binding.fileVersion
  const loading = <p role="status">正在打开内嵌工作簿…</p>
  return <EmbeddedOfficeEditorFrame host={host} format="xlsx" name={name} finish={finish} extract={snapshot ? extract : undefined} error={error}>
    <Suspense fallback={loading}>
      {refreshing && snapshot && !error && loading}
      {snapshot ? <XlsxFileEditor ref={editor} name={name} active={!refreshing} embedded={{ sheet, cell,
        bindingKey: JSON.stringify([course.documentId, course.epoch, 'workbook', instanceId, assetId]) }}
        snapshot={{ ...snapshot, draftDirty: course.dirty, history: { ...snapshot.history, undoDepth: course.undoDepth, redoDepth: course.redoDepth } }}
        onEdit={async (binding, content) => {
          requireCurrentView()
          setApplying(true)
          try {
            const result = await editEmbeddedWorkbook(kernel, instanceId, binding, content)
            setSnapshot(result)
            return result
          } finally { setApplying(false) }
        }}
        onUndo={() => kernel.bridge.undo(course.documentId)} onRedo={() => kernel.bridge.redo(course.documentId)}
        onSave={save} /> : !error && loading}
    </Suspense>
  </EmbeddedOfficeEditorFrame>
}
