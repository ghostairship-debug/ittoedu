import { resolveProgramOriginal } from '../../core/course/embeddedProgram'
import { createContext, createRef, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileCode2, FileLock2, FilePlus2, Redo2, Undo2, X } from 'lucide-react'
import { newProgramMemberIssue, programCanvasEntry, programMemberText } from '../../core/course/embeddedProgramFiles'
import { documentSourceReplacement, type SourceEdit } from '../../shared/document/sourceMerge'
import { PlainTextDocumentEditor, type PlainTextDocumentEditorHandle } from '../documentFiles/PlainTextDocumentEditor'
import { replaceJsxText } from '../documentFiles/html/HtmlJsxTextEditor'
import { canvasCaptions, programJsxCandidates } from '../../core/course/programJsxText'
import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { programSourceFocus } from './programSourceFocus'
import type { CapturedCourseTarget } from './CourseV10DocumentBridge'
import './ProgramFilesDialog.css'

type Range = { from: number; to: number }
type Step = { edit: SourceEdit; selection: Range; next?: Step }
type Action = 'undo' | 'redo' | { source: string }

// Only the desktop Save command may apply a modal draft. Source refreshes and
// background saves must continue to use the last applied copy of the program.
export type ProgramDraftSave = Pick<CapturedCourseTarget, 'documentId' | 'epoch'> & { prepare(): Promise<boolean> }
export const ProgramDraftSaveContext = createContext<((draft: ProgramDraftSave | null) => void) | null>(null)

function openFiles(target: CapturedCourseTarget, instanceId: string) {
  const instance = target.project.instances[instanceId], original = resolveProgramOriginal(target.project, instance).authoring!.programOriginal!
  const changed = instance.authoring?.programView ? undefined : programCanvasEntry(instance, target.resources.assets)?.changed
  return original.files.map(({ path, assetId }) => {
    const bytes = target.resources.assets[assetId]
    const source = bytes && (changed?.get(path) ?? programMemberText(path, bytes))
    return {
      path, added: false, entry: original.entry === path, visited: original.entry === path, missing: !bytes,
      initial: source, source, revision: 0, undo: undefined as Step | undefined, redo: undefined as Step | undefined,
      editor: createRef<PlainTextDocumentEditorHandle>(), selection: createRef<Range>(),
    }
  })
}
type Member = ReturnType<typeof openFiles>[number]
type Transfer = { key: string; text: string; candidates: ReturnType<typeof programJsxCandidates>; index: number }

// Keep only reversible changes while the modal owns the draft. The GLX history receives one application.
function editFile(file: Member, action: Action, selection: Range): Member {
  if (file.source === undefined) return file
  const step = typeof action === 'string' ? file[action] : undefined
  const source = step ? file.source.slice(0, step.edit.from) + step.edit.text + file.source.slice(step.edit.to)
    : typeof action === 'string' ? file.source : action.source
  const edit = documentSourceReplacement(source, file.source)
  if (!edit) return file
  return { ...file, source, revision: file.revision + 1,
    undo: action === 'undo' ? step?.next : { edit, selection, next: file.undo },
    redo: action === 'undo' ? { edit, selection, next: file.redo } : action === 'redo' ? step?.next : undefined }
}

export function ProgramFilesDialog({ target, instanceId, field, apply, close }: {
  target: CapturedCourseTarget
  instanceId: string
  field?: ComponentAuthorField
  apply(changes: Record<string, string>, newFiles: Record<string, string>, removeText?: readonly string[]): Promise<void>
  close(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const save = useContext(ProgramDraftSaveContext)
  const applying = useRef(false)
  const [files, setFiles] = useState(() => openFiles(target, instanceId))
  const [path, setPath] = useState(() => files.find(file => file.entry)!.path)
  const [filename, setFilename] = useState<string>()
  const [transfer, setTransfer] = useState<Transfer>()
  const instance = target.project.instances[instanceId]
  const captions = instance.authoring?.programView || !files.some(file => /\.[jt]sx$/i.test(file.path)) ? []
    : canvasCaptions(instance.authoring?.records)
  const [issue, setIssue] = useState('')
  const [pending, setPending] = useState(false)
  const [composing, setComposing] = useState(false)
  const reveal = useRef<Range | undefined>(undefined)
  const current = files.find(file => file.path === path)!
  const [focus] = useState(() => programSourceFocus(current.source, field))
  const changes = files.filter(file => file.source !== file.initial)
  const dirty = changes.length > 0 || pending || composing
  const prepare = useRef(submit)
  useLayoutEffect(() => { prepare.current = submit })
  useLayoutEffect(() => {
    if (!save || !dirty) return
    save({ documentId: target.documentId, epoch: target.epoch, prepare: () => prepare.current() })
    return () => save(null)
  }, [save, dirty, target.documentId, target.epoch])
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  // Only jump on opening. Returning to a file must keep its caret and draft.
  useEffect(() => {
    if (focus) current.editor.current?.revealRange({ ...focus.element, revision: current.revision })
  }, [focus])
  useEffect(() => {
    if (!reveal.current) return
    current.editor.current?.revealRange({ ...reveal.current, revision: current.revision })
    reveal.current = undefined
  }, [current])

  function edit(file: Member, action: Action) {
    if (pending) return
    setTransfer(undefined)
    const selection = file.selection.current ?? { from: 0, to: 0 }
    if (typeof action === 'string') {
      if (!file[action] || file.editor.current?.flush().ready === false) return
      reveal.current = file[action].selection
    }
    setIssue('')
    setFiles(all => all.map(item => item.path === file.path ? editFile(item, action, selection) : item))
  }
  function select(file: Member) {
    setTransfer(undefined)
    if (!file.visited) setFiles(all => all.map(item => item.path === file.path ? { ...item, visited: true } : item))
    setPath(file.path)
  }
  function locate(item: Transfer) {
    if (item.index < 0) {
      setIssue('')
      setTransfer(item)
      return
    }
    const hit = item.candidates[item.index]
    if (!hit) {
      setTransfer(undefined)
      return setIssue('未在同名标签中找到这段 JSX 原文。请核对动态计算或其他文件，画布手改仍保留。')
    }
    setIssue('')
    const file = files.find(file => file.path === hit.path)!
    const range = { from: hit.from, to: hit.to }
    if (file === current) file.editor.current?.revealRange({ ...range, revision: file.revision })
    else { reveal.current = range; select(file) }
    setTransfer(item)
  }
  function createFile() {
    const name = filename?.trim().replaceAll('\\', '/') ?? ''
    const problem = newProgramMemberIssue(name, files.map(file => file.path))
    if (problem) return setIssue(problem)
    const member: Member = {
      path: name, added: true, entry: false, visited: true, missing: false, initial: undefined, source: '',
      revision: 0, undo: undefined, redo: undefined, editor: createRef(), selection: createRef(),
    }
    setFiles(all => [...all, member])
    setTransfer(undefined)
    setFilename(undefined)
    setIssue('')
    setPath(name)
  }
  function dismiss() {
    if (applying.current) return
    if (dirty) setIssue('源码还有未应用的修改。要放弃这些修改，请点「取消」。')
    else close()
  }
  async function submit(move?: Transfer): Promise<boolean> {
    if (applying.current) return false
    const updates: Record<string, string> = Object.create(null)
    const newFiles: Record<string, string> = Object.create(null)
    for (const file of files) {
      const draft = file.editor.current?.flush()
      if (!draft) continue
      if (!draft.ready) {
        setPath(file.path)
        setIssue('请先完成「' + file.path + '」中的输入法选字。')
        return false
      }
      if (file.added) newFiles[file.path] = draft.source
      else if (draft.source !== file.initial) updates[file.path] = draft.source
    }
    if (move) {
      const hit = move.candidates[move.index]!
      if (current.path !== hit.path || current.editor.current?.flush().source !== hit.source) {
        setIssue('源码有变化，请重新定位手改文字。')
        return false
      }
      const next = replaceJsxText(hit, move.text)
      if (current.added) newFiles[current.path] = next
      else updates[current.path] = next
    }
    if (!Object.keys(updates).length && !Object.keys(newFiles).length) return true
    applying.current = true
    setPending(true)
    setIssue('')
    try {
      await apply(updates, newFiles, move && [move.key])
      close()
      return true
    } catch (reason) {
      setIssue(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally { applying.current = false; setPending(false) }
  }

  return createPortal(<dialog ref={dialog} className="modal program-files" aria-label="编辑网页源码" aria-modal="true"
    onKeyDown={event => event.stopPropagation()} onCancel={event => {
      event.preventDefault(); event.stopPropagation()
      dismiss()
    }}>
    <header>
      <FileCode2 size={19} aria-hidden="true" /><h2>{target.project.instances[instanceId].authoring?.programView ? '编辑共享源码 · 应用后更新所有展示' : '编辑网页源码'}</h2>
      <button type="button" aria-label="关闭网页源码" disabled={pending} onClick={dismiss}><X size={18} /></button>
    </header>
    <div className="program-files__body" inert={pending}
      onCompositionStartCapture={() => setComposing(true)} onCompositionEndCapture={() => setComposing(false)}>
      <nav aria-label="网页文件">
        {filename === undefined ? <button type="button" onClick={() => setFilename('')}>
          <FilePlus2 size={15} aria-hidden="true" />新建文件</button>
          : <form onSubmit={event => { event.preventDefault(); createFile() }}>
            <input className="form-input" aria-label="新文件相对路径" autoFocus placeholder="lib/rules.js"
              value={filename} onChange={event => setFilename(event.target.value)} />
            <div><button type="submit">创建</button>
              <button type="button" onClick={() => { setFilename(undefined); setIssue('') }}>收起</button></div>
          </form>}
        {files.map(file => {
          const Icon = file.source === undefined ? FileLock2 : FileCode2
          return <button type="button" key={file.path} aria-label={file.path} title={file.path}
            aria-pressed={file === current} onClick={() => select(file)}>
            <Icon size={15} aria-hidden="true" /><span>{file.path}</span>
            {file.entry && <small>入口</small>}
            {file.added && <small>新增</small>}
            {file.source === undefined && <small>只读</small>}
            {file.source !== file.initial && <i aria-label="已修改" />}
          </button>
        })}
      </nav>
      <section className="program-files__work">
        {focus && current.entry && current.source === current.initial && <div className="program-files__captions">
          <button type="button" className="secondary-button" disabled={composing}
            onClick={() => current.editor.current?.revealRange({ ...focus.element, revision: current.revision })}>
            画布选区 · 第 {focus.line} 行</button>
          {focus.clues.length > 0 && <select className="form-input" aria-label="画布选区相关线索" disabled={composing} value=""
            onChange={event => {
              const clue = focus.clues[Number(event.currentTarget.value)]
              current.editor.current?.revealRange({ ...clue.address, revision: current.revision })
            }}>
            <option value="" disabled>跳到相关线索</option>
            {focus.clues.map(({ label, line, preview }, index) => <option value={index} key={index}>
              {label}线索 · 第 {line} 行 · {preview.slice(0, 80)}
            </option>)}
          </select>}
        </div>}
        {captions.length > 0 && <div className="program-files__captions">
          <select className="form-input" aria-label="定位画布手改文字" value={transfer?.key ?? ''} disabled={composing}
            onChange={event => {
              const caption = captions.find(item => item.key === event.target.value)
              if (!caption) return setTransfer(undefined)
              const candidates = programJsxCandidates(files, caption.tag, caption.baseline)
              locate({ ...caption, index: candidates.length > 1 ? -1 : 0, candidates })
            }}>
            <option value="">定位画布手改文字（{captions.length}）</option>
            {captions.map(item => <option value={item.key} key={item.key}>{item.baseline} → {item.text}</option>)}
          </select>
          {transfer && <>
            <select className="form-input" aria-label="原文候选位置" value={transfer.index}
              onChange={event => locate({ ...transfer, index: Number(event.target.value) })}>
              {transfer.index < 0 && <option value={-1}>有 {transfer.candidates.length} 处同文，请选择</option>}
              {transfer.candidates.map((hit, i) => <option key={i} value={i}>
                {i + 1}/{transfer.candidates.length} · {hit.path} 第 {hit.line} 行
                {transfer.candidates.length > 1 && ' · ' + hit.source.slice(Math.max(0, hit.from - 36), hit.to + 24).trim()}
              </option>)}
            </select>
            <button type="button" className="secondary-button" disabled={composing || transfer.index < 0} onClick={() => void submit(transfer)}>写入此处并应用</button>
            <small>请核对选中的原文。写入会影响复用此处的所有实例，同时应用其他修改，移除这条画布文字覆盖，保留样式和位置。</small>
          </>}
        </div>}
        <div className="program-files__tools" role="toolbar" aria-label="当前文件编辑">
          <strong title={current.path}>{current.path}</strong>
          {current.added && <button type="button" onClick={() => {
            select(files.find(file => file.entry)!)
            setFiles(all => all.filter(file => file.path !== current.path))
            setIssue('')
          }}>撤回新建</button>}
          <button type="button" aria-label="撤销" title="撤销（Ctrl+Z）" disabled={!current.undo}
            onClick={() => edit(current, 'undo')}><Undo2 size={16} /></button>
          <button type="button" aria-label="重做" title="重做（Ctrl+Y）" disabled={!current.redo}
            onClick={() => edit(current, 'redo')}><Redo2 size={16} /></button>
        </div>
        {files.map(file => file.visited && file.source !== undefined &&
          <div key={file.path} hidden={file !== current} className="program-files__editor">
            <PlainTextDocumentEditor ref={file.editor} filename={file.path} active={file === current}
              source={file.source} revision={file.revision} onDraft={source => edit(file, { source })}
              onSelectionRange={range => { file.selection.current = range }}
              onUndo={() => edit(file, 'undo')} onRedo={() => edit(file, 'redo')} />
          </div>)}
        {current.source === undefined && <p className="program-files__readonly">{current.missing
          ? '工程中缺少这份原件。' : '此文件无法按 UTF-8 文本编辑。应用其他文件的修改时会保留原件。'}</p>}
      </section>
    </div>
    {issue && <p role="alert">{issue}</p>}
    <footer className="modal__actions">
      <span role="status">{changes.length ? '已修改 ' + changes.length + ' 个文件。' + (save ? 'Ctrl+S 应用并保存工程。' : '应用后请保存工程。') : '仅编辑工程内的网页原件。'}</span>
      <button type="button" className="secondary-button" disabled={pending} onClick={close}>取消</button>
      <button type="button" className="primary-button" disabled={pending || !changes.length}
        onClick={() => void submit()}>{pending ? '正在应用…' : '应用到工程'}</button>
    </footer>
  </dialog>, document.body)
}
