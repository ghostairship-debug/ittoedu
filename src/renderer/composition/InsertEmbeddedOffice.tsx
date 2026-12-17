import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText, Layers3, Presentation } from 'lucide-react'
import type { ComponentAsset } from '../../shared/contracts/component-platform/project'
import type { EmbeddedOfficeFormat } from '../../shared/workbench/embeddedOffice'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import type { LessonFileTab } from '../lessonWorkspace/controller/useDocumentTabsController'
import { readWorkspaceOfficeBytes, useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../store/editorStore'
import { SlideChoice } from '../ui/properties/EmbeddedOfficeProperties'
import { focusPathKey, officeFocus } from '../workbench/officeFocus'
import { captureOfficePlacement } from './XlsxCourseTables'
import { insertEmbeddedOffice, inspectEmbeddedOffice, type EmbeddedOfficeInsertOptions } from './embeddedOffice'
import { insertEmbeddedDesign } from './embeddedDesign'

type Placement = ReturnType<typeof captureOfficePlacement>
type SlideOffer = Placement & {
  options: EmbeddedOfficeInsertOptions
  slides: Extract<OfficeContentInspection, { format: 'pptx' }>['slides']
  part: string
}
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

function SelectSlide({ offer, close }: { offer: SlideOffer; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [part, choose] = useState(offer.part)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function insert() {
    setBusy(true)
    try {
      await insertEmbeddedOffice(offer.kernel, offer.target,
        { ...offer.options, range: { format: 'pptx', slidePart: part } })
      close()
    } catch (reason) { setIssue(message(reason)); setBusy(false) }
  }
  return createPortal(<dialog className="modal" ref={dialog} aria-label="选择展示页" style={{ padding: 0, color: 'var(--text-primary)' }}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="modal__body">
      <Presentation size={25} color="var(--accent)" />
      <div>
        <h2 className="modal__title">选择展示页</h2>
        <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>{offer.options.name} · 共 {offer.slides.length} 页</p>
        <SlideChoice slides={offer.slides} part={part} choose={choose} />
        <p className="modal__message">画布和网页静态展示此页，不播放动画和媒体。工程保留整份演示稿，双击可编辑。</p>
        {issue && <p role="alert">{issue}</p>}
      </div>
    </div>
    <div className="modal__actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void insert()}>
        {busy ? '正在插入…' : '插入静态展示页'}
      </button>
    </div>
  </dialog>, document.body)
}

const sourceKinds = {
  docx: { title: 'Word 文档', icon: FileText, create: '新建 Word', file: 'DOCX', accept: '.docx',
    hint: '双击编辑全文，可在属性中指定展示段落。' },
  pptx: { title: 'PPT 幻灯片', icon: Presentation, create: '新建 PPT', file: 'PPTX', accept: '.pptx',
    hint: '静态展示选定的一页，双击编辑整份演示稿。' },
  design: { title: '分层设计', icon: Layers3, create: '新建设计', file: '设计 JSON', accept: '.json',
    hint: '可插入果铃设计文件。双击编辑图层，播放时展示画板。' },
}

export function InsertEmbeddedSource({ format }: { format: EmbeddedOfficeFormat | 'design' }) {
  const { title, icon: Icon, create, file, accept, hint } = sourceKinds[format]
  const { workbookTabs } = useWorkspaceMediaSource()
  const opened = format === 'design' ? [] : workbookTabs?.tabs.filter(tab => tab.kind === (format === 'docx' ? 'word' : 'presentation')) ?? []
  const assets = useEditorStore(state => state.courseView.project?.assets)
  const embedded = Object.values(assets ?? {}).filter(asset => format === 'design'
    ? asset.designVersion : asset.officeVersion && asset.path.endsWith(accept))
  const [choice, setChoice] = useState('')
  const choices = [...opened, ...embedded]
  const current = choices.find(item => item.id === choice) ?? choices[0]
  const [offer, setOffer] = useState<SlideOffer>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const captured = useRef<Placement | null>(null)
  const pick = () => {
    try {
      captured.current = captureOfficePlacement()
      picker.current!.oncancel = () => { captured.current = null }
      picker.current!.click()
    } catch (reason) { setIssue(message(reason)) }
  }
  async function insert(source?: File | LessonFileTab | ComponentAsset, copy = false) {
    setIssue('')
    setBusy(true)
    try {
      const capturedHere = source instanceof File && captured.current ? captured.current : captureOfficePlacement()
      captured.current = null
      const { kernel, target, placement } = capturedHere
      if (format === 'design') {
        const options = !source ? {} : source instanceof File
          ? { name: source.name, bytes: new Uint8Array(await source.arrayBuffer()) }
          : copy ? { copyOf: source.id, name: (('filename' in source && source.filename) || '设计').replace(/(?:\.design)?\.json$/i, '') + ' 副本.design.json' }
            : { assetId: source.id }
        await insertEmbeddedDesign(kernel, target, { ...placement, ...options })
        return
      }
      const options: EmbeddedOfficeInsertOptions = { ...placement, format }
      let bytes: Uint8Array | undefined, preferred: string | undefined
      if (source && 'id' in source && !('lesson' in source)) {
        bytes = target.resources.assets[source.id]
        if (!bytes) throw new Error('原件已移除，请重新选择。')
        options.name = source.filename ?? title + '.' + format
        if (copy) {
          options.copyOf = source.id
          options.name = options.name.replace(/\.(docx|pptx)$/i, '') + ' 副本.' + format
        } else options.assetId = source.id
        const view = target.instanceId && target.project.instances[target.instanceId]?.authoring?.officeView
        if (view && view.assetId === source.id) {
          if (view.format === 'docx') options.range = view
          else preferred = view.slidePart
        }
      } else if (source) {
        options.name = source.name
        const path = 'kind' in source ? source.path : window.desktopAPI?.getPathForFile?.(source)
        if (path && format === 'pptx') preferred = officeFocus.capture().find(item => focusPathKey(item.path) === focusPathKey(path))?.focus?.part
        bytes = await readWorkspaceOfficeBytes(format, 'kind' in source ? source.path : source, workbookTabs)
        options.bytes = bytes
      }
      if (format === 'pptx' && bytes) {
        const prepared = await inspectEmbeddedOffice(format, options.name, bytes)
        const { inspection } = prepared
        options.prepared = prepared
        if (inspection.format !== 'pptx' || !inspection.slides.length) throw new Error('演示稿中没有可展示的幻灯片。')
        const slides = inspection.slides
        setOffer({ ...capturedHere, options, slides, part: slides.find(item => item.part === preferred)?.part ?? slides[0].part })
      } else await insertEmbeddedOffice(kernel, target, options)
    } catch (reason) { setIssue(message(reason)) }
    finally { setBusy(false) }
  }
  return <section className="property-section" aria-label={'插入 ' + title}
    style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}>
    <h3 className="property-title" style={{ marginBottom: 0 }}>
      <Icon size={14} />{title}
    </h3>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void insert()}>
        {create}
      </button>
      <button type="button" className="secondary-button" disabled={busy} onClick={pick}>插入 {file}</button>
      <input hidden type="file" ref={picker} aria-label={'选择 ' + file + ' 文件'} accept={accept}
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void insert(file)
        }} />
    </div>
    {current && <>
      <select className="form-input" aria-label={'已有 ' + title} value={current.id} disabled={busy}
        onChange={event => { setChoice(event.target.value); setIssue('') }}>
        {opened.map(tab => <option key={tab.id} value={tab.id} title={tab.path}>
          已打开 · {opened.some(other => other.id !== tab.id && other.name === tab.name) ? tab.path : tab.name}{tab.dirty ? ' · 未保存' : ''}
        </option>)}
        {embedded.map((asset, index) => <option key={asset.id} value={asset.id}>
          工程内 {index + 1} · {asset.filename}
        </option>)}
      </select>
      {'lesson' in current
        ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void insert(current)}>插入当前稿</button>
        : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button type="button" className="secondary-button" title="多处共用同一原件，修改时一起更新"
            disabled={busy} onClick={() => void insert(current)}>共享原件</button>
          <button type="button" className="secondary-button" title="从当前内容另建一份可独立编辑的副本"
            disabled={busy} onClick={() => void insert(current, true)}>独立副本</button>
        </div>}
    </>}
    {issue ? <p role="alert" className="property-hint">{issue}</p>
      : <p className="property-hint">{busy ? '正在读取原件…' : hint}</p>}
    {offer && <SelectSlide offer={offer} close={() => setOffer(undefined)} />}
  </section>
}
