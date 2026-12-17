import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FilePlus2 } from 'lucide-react'
import { componentSurface, type EmbeddedWorkbookOrigin, type WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import type { WorkbookStructureEdit } from '../../shared/workbench/workbookStructure'
import type { EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import { workspaceSourceType, type WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'
import { capturedCourseViewIsCurrent } from '../documents/CourseV10DocumentBridge'
import { readWorkspaceOfficeBytes, useWorkspaceMediaSource, type WorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { mediaAuthoringError } from '../media/commitCourseMediaAuthoring'
import { useEditorStore } from '../store/editorStore'
import { PPT_SLIDE_HINT, SlideChoice } from '../ui/properties/EmbeddedOfficeProperties'
import { focusPathKey, officeFocus } from '../workbench/officeFocus'
import { insertEmbeddedDesign } from './embeddedDesign'
import { insertEmbeddedImage } from './embeddedImage'
import { inspectEmbeddedOffice, insertEmbeddedOffice } from './embeddedOffice'
import { insertEmbeddedWorkbook } from './embeddedWorkbook'
import { WorkspaceProgramDialog } from './InsertWorkspaceProgram'
import { workspaceProgramPlacement } from './embeddedProgram'
import { checkLinkTarget, workspaceRelativeName } from './workspaceLinkTarget'
import { captureOfficePlacement } from './XlsxCourseTables'

type Offer = ReturnType<typeof captureOfficePlacement> & {
  directory: string
  files: WorkspaceFilesAPI
  root: RegisteredWorkspaceRoot
  path: string
  workspaceId: string
  filename: string
  format: WorkspaceSourceFormat
  embedded?: EmbeddedWorkbookOrigin
  dropped: boolean
}
type Mode = 'copy' | 'live' | 'manual'
type Original = { bytes: Uint8Array; name: string; workspaceLink?: WorkspaceSourceLink; workbookMoves?: WorkbookStructureEdit[] }
type PPT = { original: Original; prepared: EmbeddedOfficeSnapshot; linked: boolean }
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

/** Keep the document and the position from the gesture, including while a slide is being chosen. */
export function useWorkspaceOriginalPlacement(directory: string | null, files: WorkspaceFilesAPI | undefined, enabled: boolean) {
  const [offer, setOffer] = useState<Offer>()
  const ticket = useRef(0)
  useLayoutEffect(() => {
    setOffer(undefined)
    return () => { ++ticket.current }
  }, [directory, files, enabled])
  const close = () => setOffer(undefined)
  const placeOriginal: WorkspaceMediaSource['placeOriginal'] = async (workspaceId, entryId, drop, embedded) => {
    if (!directory || !files || !enabled) return
    const request = ++ticket.current
    const kernel = useEditorStore.getState().courseKernel
    try {
      const captured = drop ? { kernel, ...drop } : captureOfficePlacement()
      const { target } = captured
      const [root, entry] = await Promise.all([files({ type: 'root', directory }), files({ type: 'resolve', workspaceId, entryId })])
      if (request !== ticket.current || !capturedCourseViewIsCurrent(kernel.readView(), target)) return
      const format = embedded && /\.glx$/i.test(entry.resolvedPath) ? 'xlsx' : workspaceSourceType(entry.resolvedPath)
      if (workspaceId !== root.workspaceId || entry.kind !== 'file' || !format) throw new Error('来源已改变，请重新选择文件。')
      if (target.activeStateId) throw new Error('请切换到画布母版后放入原件。')
      if (format !== 'html' && (!target.surfaceId || componentSurface(target.project, target.surfaceId)?.kind === 'flow'))
        throw new Error('请在演示页或空间画布的母版中放入此原件。')
      setOffer({ ...captured, root, files, directory, workspaceId, format, dropped: !!drop, embedded,
        ...(!drop && format === 'html' && { placement: workspaceProgramPlacement(target) }),
        path: workspaceRelativeName(root, entry.resolvedPath), filename: entry.resolvedPath })
    } catch (reason) { if (request === ticket.current) mediaAuthoringError(kernel, reason) }
  }
  const dialog = !offer || !enabled || offer.directory !== directory ? null
    : offer.format === 'html' ? <WorkspaceProgramDialog kernel={offer.kernel} target={offer.target} selected={offer}
        placement={offer.placement} initialMode={offer.dropped ? 'embed' : 'live'} close={close} />
    : <OriginalDialog offer={offer} close={close} />
  return { placeOriginal: enabled && directory && files ? placeOriginal : undefined, dialog }
}

async function readOriginal(offer: Offer, linked: boolean, tabs: WorkspaceMediaSource['workbookTabs']): Promise<Original> {
  const { files, workspaceId, path, filename, format } = offer
  if (offer.embedded) {
    const embedded = offer.embedded
    const source = await files({ type: 'workspace-links', workspaceId, request: { action: 'read', path, embedded } })
    return { bytes: source.bytes, name: source.name, workbookMoves: source.workbookMoves,
      ...(linked && { workspaceLink: { path, embedded: { ...embedded, name: source.name }, mode: 'live', version: source.version } }) }
  }
  if (!linked && (format === 'docx' || format === 'xlsx' || format === 'pptx'))
    return { name: path.split('/').at(-1)!, bytes: await readWorkspaceOfficeBytes(format, filename, tabs) }
  const source = await files({ type: 'workspace-links', workspaceId, request: { action: 'read', path } })
  return { bytes: source.bytes, name: source.name,
    ...(linked && { workspaceLink: { path, mode: 'live', version: source.version } }) }
}

function OriginalDialog({ offer, close }: { offer: Offer; close(): void }) {
  const node = useRef<HTMLDialogElement>(null)
  const { workbookTabs } = useWorkspaceMediaSource()
  const { format, filename, path, kernel, target, placement } = offer
  const [mode, setMode] = useState<Mode>('copy')
  const [ppt, setPpt] = useState<PPT>()
  const [part, choose] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const linked = mode !== 'copy'
  const binding = offer.embedded && kernel.readView().documents.find(doc => doc.documentId === target.documentId)?.binding
  const self = binding?.kind === 'file' && focusPathKey(binding.path) === focusPathKey(filename)
  const latestTabs = useRef(workbookTabs)
  latestTabs.current = workbookTabs
  const slides = ppt?.linked === linked && ppt.prepared.inspection.format === 'pptx' ? ppt.prepared.inspection.slides : undefined
  const draft = workbookTabs?.tabs.find(tab => tab.path && focusPathKey(tab.path) === focusPathKey(filename))?.dirty
  useLayoutEffect(() => {
    const dialog = node.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (format !== 'pptx') return
    let active = true
    setPpt(undefined)
    void readOriginal(offer, linked, latestTabs.current).then(async original => {
      if (!active) return
      const prepared = await inspectEmbeddedOffice('pptx', original.name, original.bytes)
      if (!active) return
      const inspection = prepared.inspection
      if (inspection.format !== 'pptx' || !inspection.slides.length) throw new Error('演示稿中没有可展示的幻灯片。')
      const preferred = officeFocus.capture().find(item => focusPathKey(item.path) === focusPathKey(filename))?.focus?.part
      choose(previous => inspection.slides.find(item => item.part === (previous || preferred))?.part ?? inspection.slides[0].part)
      setPpt({ linked, original, prepared })
    }).catch(reason => { if (active) setIssue(message(reason)) })
    return () => { active = false }
  }, [format, filename, linked, offer])

  async function insert() {
    if (busy || format === 'html' || (format === 'pptx' && !slides)) return
    setBusy(true)
    setIssue('')
    try {
      if (linked) await checkLinkTarget(kernel, target, offer.files, offer.root, offer.workspaceId)
      const source = ppt?.original ?? await readOriginal(offer, linked, latestTabs.current)
      const options = { ...placement, ...source, workspaceLink: mode !== 'copy' && source.workspaceLink
        ? { ...source.workspaceLink, mode } : undefined }
      if (format === 'design.json') await insertEmbeddedDesign(kernel, target, options)
      else if (format === 'image') await insertEmbeddedImage(kernel, target, options)
      else if (format === 'xlsx') await insertEmbeddedWorkbook(kernel, target, options)
      else await insertEmbeddedOffice(kernel, target, { ...options, format, prepared: ppt?.prepared,
        ...(format === 'pptx' && { range: { format, slidePart: part } }) })
      close()
    } catch (reason) { setIssue(message(reason)); setBusy(false) }
  }

  return createPortal(<dialog ref={node} aria-label="放入当前 GLX" className="modal" style={{ padding: 0, color: 'var(--text-primary)' }}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="modal__body">
      <FilePlus2 aria-hidden="true" size={25} color="var(--accent)" />
      <div style={{ minWidth: 0, display: 'grid', gap: 9 }}>
      <h2 className="modal__title">放入当前 GLX</h2>
      <p className="modal__message" style={{ overflowWrap: 'anywhere' }}>{path}{offer.embedded && ' · ' + offer.embedded.name}</p>
      <label className="form-field">放入方式
        <select className="form-input" value={mode} disabled={busy} onChange={event => {
          setMode(event.target.value as Mode); setIssue('')
        }}>
          <option value="copy">嵌入独立副本</option>
          <option value="live" disabled={self}>实时跟随</option>
          <option value="manual" disabled={self}>手动刷新</option>
        </select>
      </label>
      <p className="modal__message">{offer.embedded
        ? '放入该工程已保存的整本 Excel，包含其他工作表。' + (self ? '同一工程内请使用共享视图或独立副本。'
          : linked ? '来源工程保存后可更新，当前工程的改动不会写回来源。' : '副本可以单独编辑。')
        : linked
        ? (draft ? '这个文件有未保存的修改。关联只采用已保存的内容。' : '采用已保存的内容。可在属性中更换来源、固定版本或断开。')
        : (draft ? '嵌入当前稿，包含未保存的修改。' : '嵌入完整原件，之后可单独编辑。')}</p>
      {format === 'pptx' && (slides ? <>
        <SlideChoice slides={slides} part={part} choose={choose} />
        <p className="modal__message">{PPT_SLIDE_HINT}</p>
      </> : !issue && <p role="status">正在读取演示稿…</p>)}
      {issue && <p role="alert" style={{ overflowWrap: 'anywhere' }}>{issue}</p>}
    </div></div>
    <div className="modal__actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="primary-button" disabled={busy || (format === 'pptx' && !slides)} onClick={() => void insert()}>
        {busy ? '正在插入…' : linked ? '插入并关联' : '插入副本'}
      </button>
    </div>
  </dialog>, document.body)
}
