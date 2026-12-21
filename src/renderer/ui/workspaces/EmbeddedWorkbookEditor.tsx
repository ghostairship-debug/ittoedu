import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EmbeddedOfficeEditorFrame } from './EmbeddedOfficeEditorFrame'
import { invertMatrix, transformPoint, type GeometryPoint } from '../../../core/components/geometry'
import { usedOriginalIds } from '../../../core/course/embeddedSourceLink'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import type { ComponentInstance, CourseProjectV10 } from '../../../shared/contracts/component-platform/project'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import { editEmbeddedWorkbook, extractEmbeddedWorkbook, readEmbeddedWorkbook, workbookFieldNotice } from '../../composition/embeddedWorkbook'
import type { EmbeddedOfficeOwner } from '../../composition/embeddedOffice'
import type { OfficeEditorHandle } from '../../documentFiles/office/officeEditorHandle'
import type { XlsxFileEditor } from '../../documentFiles/office/XlsxFileEditor'
import { useEditorStore } from '../../store/editorStore'

/** Read the displayed addresses, including skipped hidden rows/columns. The
 * generated table fills its frame with equal rows and columns. Its DOM may
 * live in another realm, so use the same affine mapping as hit testing. */
function clickedCell(host: HTMLElement, data: ComponentInstance['data'], point?: GeometryPoint) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return
  const matrix = point && componentClientMatrix(host)
  if (point && !matrix) return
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
  const hit = clickedCell(host, instance.data, point)
  const cell = hit ?? view.range.split(':')[0].replaceAll('$', '')
  return { instanceId: instance.id, host, sheet: view.sheet, assetId: view.assetId, cell: position(cell) ? cell : 'A1', direct: !!point && !!hit }
}

export type OriginalWorkbookTarget = { owner: EmbeddedOfficeOwner; instanceId?: never; host: null; sheet: string; cell: string }

type WorkbookTarget = (ReturnType<typeof workbookTarget> & { owner: EmbeddedOfficeOwner }) | OriginalWorkbookTarget
function currentWorkbook(project: CourseProjectV10 | null, { instanceId, owner: { assetId } }: WorkbookTarget) {
  if (!project) return false
  return instanceId ? project.instances[instanceId]?.authoring?.workbook?.assetId === assetId
    : !!project.assets[assetId]?.workbookVersion && usedOriginalIds(project).has(assetId)
}

export function EmbeddedWorkbookEditor({ target, close }: { target: WorkbookTarget; close(notice?: string): void }) {
  const { instanceId, host, sheet, cell, owner } = target
  const { assetId } = owner
  const address = instanceId ?? { assetId }
  const kernel = useEditorStore(state => state.courseKernel)
  const course = useEditorStore(state => state.courseView.snapshot)
  const source = useEditorStore(state => state.courseView.project?.assets[assetId])
  const project = useEditorStore(state => state.courseView.project)
  const [loaded, setLoaded] = useState<{ Editor: typeof XlsxFileEditor; snapshot: OfficeDocumentSnapshot }>()
  const snapshot = loaded?.snapshot
  const [openingVersion] = useState(source?.workbookVersion)
  const [openingInput, setOpeningInput] = useState<{ text: string; submit: boolean }>()
  const [composing, setComposing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const editor = useRef<OfficeEditorHandle>(null)
  const finishOnLoad = useRef(false)
  const lastEdit = useRef<{ version: string; notice?: string } | undefined>(undefined)
  const active = course && course.documentId === owner.documentId && course.epoch === owner.epoch && currentWorkbook(project, target)
  const requireCurrentView = () => {
    const current = kernel.readView()
    if (current.activeDocumentId !== owner.documentId || current.snapshot?.epoch !== owner.epoch ||
      !currentWorkbook(current.project, target))
      throw new Error('编辑的工作簿已切换，请回到原工程后重试。')
  }
  const finish = async () => {
    if (!editor.current && openingInput && !error) {
      finishOnLoad.current = true
      return
    }
    if (editor.current && !await editor.current.flush()) return
    // flush may have just applied the change that closes this editor. The
    // sheet's own diagnostics disappear with it. Don't repeat an undone edit.
    const last = lastEdit.current
    close(last && last.version === kernel.readView().project?.assets[assetId]?.workbookVersion ? last.notice : undefined)
  }
  // A click away can arrive before the source. Let the same cell draft and
  // its normal validation/commit path settle before closing the panel.
  useLayoutEffect(() => {
    if (!finishOnLoad.current || !editor.current) return
    finishOnLoad.current = false
    void finish()
  }, [loaded, composing])
  const report = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))
  useEffect(() => {
    if (!active) { close(); return }
    if (applying || snapshot && source?.workbookVersion === snapshot.binding.fileVersion) return
    let cancelled = false
    void Promise.all([readEmbeddedWorkbook(kernel, address), import('../../documentFiles/office/XlsxFileEditor')]).then(([result, module]) => {
      if (!cancelled) { setError(''); setLoaded({ Editor: module.XlsxFileEditor, snapshot: result }) }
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
  const direct = instanceId && target.direct && source?.workbookVersion === openingVersion
  const opening = direct && (!loaded || composing)
  return <EmbeddedOfficeEditorFrame host={host} format="xlsx" name={name} finish={finish} extract={snapshot ? extract : undefined} error={error}
    save={host ? undefined : save}>
      {opening && <label className="office-sheet-formula">{sheet}!{cell}
        <input autoFocus placeholder="输入新内容" onChange={event => setOpeningInput({ text: event.target.value, submit: false })}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onBlur={event => {
            if (!finishOnLoad.current && !openingInput?.submit && !event.currentTarget.closest('.embedded-workbook')?.contains(event.relatedTarget))
              setOpeningInput(undefined)
            setComposing(false)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && openingInput && !event.nativeEvent.isComposing) {
              event.preventDefault()
              setOpeningInput({ ...openingInput, submit: true })
            }
          }} />
      </label>}
      {refreshing && snapshot && !error && loading}
      {loaded && !opening ? <loaded.Editor ref={editor} name={name} active={!refreshing} embedded={{ sheet, cell,
        openingInput: direct && !refreshing ? openingInput : undefined,
        bindingKey: JSON.stringify([course.documentId, course.epoch, 'workbook', instanceId, assetId]) }}
        snapshot={{ ...loaded.snapshot, draftDirty: course.dirty, history: { ...loaded.snapshot.history, undoDepth: course.undoDepth, redoDepth: course.redoDepth } }}
        onEdit={async (binding, content) => {
          requireCurrentView()
          setApplying(true)
          try {
            const result = await editEmbeddedWorkbook(kernel, address, binding, content)
            lastEdit.current = { version: result.binding.fileVersion, notice: workbookFieldNotice(result) }
            setLoaded({ ...loaded, snapshot: result })
            return result
          } finally { setApplying(false) }
        }}
        onUndo={() => kernel.bridge.undo(course.documentId)} onRedo={() => kernel.bridge.redo(course.documentId)}
        onSave={save} /> : !error && loading}
  </EmbeddedOfficeEditorFrame>
}
