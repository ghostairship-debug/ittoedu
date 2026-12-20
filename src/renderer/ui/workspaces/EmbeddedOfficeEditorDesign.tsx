import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { invertMatrix, transformPoint, type GeometryPoint } from '../../../core/components/geometry'
import type { OfficeCellReference } from '../../../shared/contracts/component-platform/project'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import { commitEmbeddedDesign, extractEmbeddedDesign, readEmbeddedDesign } from '../../composition/embeddedDesign'
import type { EmbeddedOfficeOwner } from '../../composition/embeddedOffice'
import { designCopyOrigin, officeCopyBase, rememberOfficeCopy } from '../../documents/programCopyHistory'
import { useEditorStore } from '../../store/editorStore'
import { groupedSelection, type DesignBoard } from '../../workbench/studio/designBoard'
import type { EmbeddedDesignHandle } from '../../workbench/studio/StudioDesign'
import { usePropertyDraftFlush } from '../properties/PropertyControls'
import { EmbeddedOfficeEditorFrame } from './EmbeddedOfficeEditorFrame'

const Studio = lazy(async () => ({ default: (await import('../../workbench/studio/StudioDesign')).EmbeddedStudioDesign }))
export type DesignTarget = { instanceId: string; host: HTMLElement; design: { assetId: string }; point?: GeometryPoint }
type DesignChange = { board: DesignBoard; group?: string }

/** Undo the placement transform and the preview's object-fit: contain. The
 * last painted non-hidden layer is the first hit, just as in Studio. */
function initialSelection({ point, host }: DesignTarget, board: DesignBoard) {
  const matrix = point && componentClientMatrix(host)
  if (!matrix || !point) return []
  const local = transformPoint(invertMatrix(matrix), point)
  const scale = Math.min(host.offsetWidth / board.width, host.offsetHeight / board.height)
  if (!scale) return []
  const x = (local.x - host.offsetWidth / 2) / scale + board.width / 2
  const y = (local.y - host.offsetHeight / 2) / scale + board.height / 2
  if (x < 0 || y < 0 || x > board.width || y > board.height) return []
  const hit = board.layers.findLast(layer => {
    if (layer.hidden) return false
    const w = layer.width / 2, h = layer.height / 2, angle = layer.rotation * Math.PI / 180
    const dx = x - layer.x - w, dy = y - layer.y - h
    const u = Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle))
    const v = Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle))
    if (layer.type === 'ellipse') return (u / w) ** 2 + (v / h) ** 2 <= 1
    const r = Math.min(w, h, layer.radius)
    return Math.max(0, u - w + r) ** 2 + Math.max(0, v - h + r) ** 2 <= r ** 2
  })
  return hit ? groupedSelection(board.layers, hit) : []
}

export function EmbeddedOfficeEditorDesign({ target, close, openWorkbook }: {
  target: DesignTarget & { owner: EmbeddedOfficeOwner }; close(): void; openWorkbook(ref: OfficeCellReference): void
}) {
  const { owner, host, instanceId } = target
  const kernel = useEditorStore(state => state.courseKernel)
  const course = useEditorStore(state => state.courseView.snapshot)
  const source = useEditorStore(state => state.courseView.project?.assets[owner.assetId])
  const instance = useEditorStore(state => state.courseView.project?.instances[instanceId])
  const active = course?.documentId === owner.documentId && course.epoch === owner.epoch &&
    instance?.authoring?.designView?.assetId === owner.assetId
  const editor = useRef<EmbeddedDesignHandle>(null)
  const version = useRef<string | undefined>(undefined)
  const queue = useRef<DesignChange[]>([])
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const [board, setBoard] = useState<DesignBoard>()
  const [selection, setSelection] = useState<string[]>([])
  const [applying, setApplying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [discardPrompt, setDiscardPrompt] = useState(false)
  const [error, setError] = useState('')
  const report = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))
  const read = () => readEmbeddedDesign(kernel, instanceId, owner)
  const drawingCopy = () => {
    const current = kernel.captureOwnedTarget?.(owner.documentId) ?? kernel.captureTarget(owner.documentId)
    if (current.epoch !== owner.epoch || current.project.instances[instanceId]?.authoring?.designView?.assetId !== owner.assetId)
      throw new Error('工程或画板已切换，请重新选择。')
    const origin = designCopyOrigin(current, owner.assetId, course)
    return { base: () => officeCopyBase(origin), remember: (bytes: Uint8Array) => rememberOfficeCopy(origin, bytes) }
  }
  useEffect(() => {
    if (!active) { close(); return }
    if (applying || queue.current.length || version.current && version.current === source?.designVersion) return
    let cancelled = false
    void read().then(snapshot => {
      if (cancelled || queue.current.length) return
      if (!version.current) setSelection(initialSelection(target, snapshot.board))
      version.current = snapshot.version
      setBoard(snapshot.board); setError('')
    }, reason => { if (!cancelled) report(reason) })
    return () => { cancelled = true }
  }, [kernel, active, owner, instanceId, applying, source?.designVersion])

  // Keep editing the latest board while the project acknowledges earlier
  // changes. Only coalesce a queued edit from the very same typing gesture.
  function drain(): Promise<boolean> {
    if (pending.current) return pending.current
    if (!queue.current.length) return Promise.resolve(true)
    setApplying(true)
    const commit = async () => {
      while (queue.current.length) {
        const next = queue.current[0]
        const saved = await commitEmbeddedDesign(kernel, instanceId, version.current!, next.board, owner, next.group)
        version.current = saved.version
        queue.current.shift()
      }
      setError(''); setDiscardPrompt(false)
      return true
    }
    return pending.current = commit().catch(reason => {
      // Newer complete snapshots already contain any rejected local changes.
      queue.current = queue.current.slice(-1)
      report(reason); return false
    }).finally(() => { pending.current = undefined; setApplying(false) })
  }
  const change = (board: DesignBoard, group?: string) => {
    const edits = queue.current
    if (group && edits.length > (pending.current ? 1 : 0) && edits.at(-1)?.group === group) edits.pop()
    edits.push({ board, group })
    setBoard(board); setDiscardPrompt(false)
    void drain()
  }
  const flush = () => {
    if (busy) return Promise.resolve(false)
    if (editor.current && !editor.current.flush()) {
      setError('请先完成文字输入、拖动或图片导入。')
      return Promise.resolve(false)
    }
    return drain()
  }
  usePropertyDraftFlush(flush, {
    documentId: owner.documentId, hasDirty: () => !!queue.current.length, readDraft: () => null, inFlight: () => pending.current,
  })
  if (!active) return null
  const finish = async () => { if (await flush()) close() }
  const textLayerAction = (layerId: string) => {
    const ref = source?.officeCells?.[layerId]
    if (!ref || !('sheet' in ref) || !window.desktopAPI?.embeddedWorkbook) return
    return <button type="button" className="secondary-button" title="打开工程内的工作簿" onClick={async () => {
      try { if (await flush()) openWorkbook(ref) }
      catch (reason) { report(reason) }
    }}>编辑原表 · {ref.sheet}!{ref.cell}</button>
  }
  const history = async (action: 'undo' | 'redo') => {
    if (busy) return
    try {
      const ready = flush()
      setBusy(true)
      if (!await ready) return
      await kernel.bridge[action](owner.documentId)
    } catch (reason) { report(reason) }
    finally { setBusy(false) }
  }
  const extract = async () => {
    try { await extractEmbeddedDesign(kernel, instanceId, owner) }
    catch (reason) { report(reason) }
  }
  const discard = async () => {
    setBusy(true)
    try {
      const original = await read()
      queue.current = []
      version.current = original.version
      setBoard(original.board); setError(''); setDiscardPrompt(false)
    } catch (reason) { report(reason) }
    finally { setBusy(false) }
  }
  const loading = <p role="status">正在打开设计原件…</p>
  const refreshing = !applying && !queue.current.length && version.current !== source?.designVersion
  return <EmbeddedOfficeEditorFrame host={host} format="design" name={source?.filename ?? instance.name ?? '设计画板'}
    finish={finish} extract={board ? extract : undefined} error={error}>
    {error && !!queue.current.length && !applying && !busy && <div className="embedded-office__recovery">
      <button type="button" onClick={() => void flush()}>重试</button>
      {discardPrompt ? <>
        仅放弃此设计尚未写入工程的修改，其他内容保留。
        <button type="button" onClick={() => void discard()}>确认放弃并重载</button>
        <button type="button" onClick={() => setDiscardPrompt(false)}>继续编辑</button>
      </> : <button type="button" onClick={() => setDiscardPrompt(true)}>放弃本次设计修改…</button>}
    </div>}
    <Suspense fallback={loading}>
      {board ? <Studio ref={editor} board={board} initialSelection={selection} disabled={busy || refreshing} onChange={change} textLayerAction={textLayerAction}
        drawingCopy={drawingCopy} linkedLayer={id => !!source?.officeCells?.[id]}
        canUndo={!!course.undoDepth || !!queue.current.length} canRedo={!!course.redoDepth && !queue.current.length}
        onUndo={() => void history('undo')} onRedo={() => void history('redo')} /> : !error && loading}
    </Suspense>
  </EmbeddedOfficeEditorFrame>
}
