import { DismissibleError } from '../ui/DismissibleError'
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, PanelRightClose, PanelRightOpen } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { bitmapEditSource, glxImageUsage } from '../../core/v2/glxImage'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { FileArtifactBinding, MediaFileEditorPort, MediaFileOperation, MediaFileSnapshot } from '../../shared/workbench/mediaFiles'
import { MediaFileEditor, type EmbeddedImageDraft, type MediaFileEditorHandle } from '../documentFiles/media/MediaFileEditor'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { isEditorTextInputEvent } from '../editing/inputFocus'
import { MediaAssistant } from '../editing/media/MediaAssistant'
import { ImageGeneration } from '../editing/media/ImageGeneration'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { bitmapAssistant } from './glxBitmapAssistant'
import { acceptsImages, imageFile, readImageChoice, readImageTransfer, type ImageInput } from './glxImageTransfer'
import { useGlxSharedEdit } from './GlxSharedEdit'
import './glxBitmapEditor.css'

type Props = {
  documentId: string
  directory?: string | null
  block: ProjectData['canvas']['blocks'][number]
  bytes: Uint8Array
  project: ProjectData
  revision: number
  onChange(change: GlxImageChange, blockId: string, replaceShared?: boolean): Promise<void>
  onClose(): void
  onPlacement(): void
  onDirtyChange(dirty: boolean): void
  onSave(): Promise<unknown>
  canUndo: boolean
  canRedo: boolean
  onUndo(): Promise<void>
  onRedo(): Promise<void>
}

/** Manual swaps keep the selected file intact. Only edits after the last
 * change of original need rendering, but all steps remain undoable. */
function bitmapDraft(operations: readonly MediaFileOperation[]) {
  const start = operations.findLastIndex(op => op.type === 'image.replace-original' || op.type === 'image.restore')
  const source = operations[start]
  if (source?.type === 'image.replace-original') return { source, edits: operations.slice(start + 1) }
  return { edits: operations.slice(Math.max(0, start)) }
}

export const GlxBitmapEditor = forwardRef<{ flush(): Promise<boolean> }, Props>(function GlxBitmapEditor(props, ref) {
  const { block, project, bytes, revision, onDirtyChange } = props
  const view = useRef<MediaFileEditorHandle>(null)
  const [original, setOriginal] = useState<MediaFileSnapshot>()
  const [dirty, setDirty] = useState(false)
  const [message, setMessage] = useState('')
  const [full, setFull] = useState(false)
  const [draft, setDraft] = useState<EmbeddedImageDraft>()
  const [panel, setPanel] = useState<'AI 助手' | '生成改图' | '替换图片'>('AI 助手')
  const [open, setOpen] = useState(true)
  const [prompt, setPrompt] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [replaceError, setReplaceError] = useState('')
  const media = useWorkspaceMediaSource()
  const choice = useRef<'one' | 'all' | undefined>(undefined)
  const { count, locked, indirect } = useMemo(() => glxImageUsage(project, block.path), [project, block.path])
  const scope = useGlxSharedEdit(block.path, count, block.id, locked)
  const replacement = draft && bitmapDraft(draft.operations).source
  const label = replacement?.filename ?? block.name ?? block.path.split('/').pop()!
  const savedOriginal = !!project.canvas.bitmapOriginals?.[block.path]
  const stale = original && (original.binding.path !== block.path || original.binding.fileVersion !== String(revision))
  const description = '工程：' + project.manifest.title + '，页面：' +
    (project.deck.pages.find(page => page.id === block.pageId)?.title ?? block.pageId) + '，图片：' + label
  const assistant = useMemo(() => draft && bitmapAssistant(draft,
    'glx-picture:' + props.documentId + '/' + block.id, revision, label, description,
    text => { setPrompt(text); setPanel('生成改图') }),
  [draft, props.documentId, block.id, revision, label, description])
  const supported = original?.content.kind === 'image' && original.content.editable
  const sources = useMemo(() => Object.keys(project.files).filter(path =>
    path !== block.path && /\.(?:png|jpe?g|webp|gif)$/i.test(path)), [project.files, block.path])
  const replace = async (source?: Promise<ImageInput> | ImageInput) => {
    setReplaceError(''); setReplacing(true)
    try {
      let input = await source
      if (!input) {
        const file = await window.desktopAPI.selectImage()
        if (!file) return
        input = { kind: 'replace', filename: file.name, mimeType: file.mimeType, bytes: Uint8Array.from(file.bytes) }
      }
      if (!draft?.current()) throw new Error('图片已变化，请重新选择。')
      const asset = 'sourcePath' in input ? { bytes: project.files[input.sourcePath],
        filename: input.sourcePath.split('/').pop()!, mimeType: fileResourceMime(input.sourcePath) } : input
      if (!(asset.bytes instanceof Uint8Array)) throw new Error('请重新选择一张图片。')
      await draft.apply({ type: 'image.replace-original', bytes: asset.bytes.slice(), filename: asset.filename, mimeType: asset.mimeType })
    } catch (cause) {
      setReplaceError(cause instanceof Error ? cause.message : '图片读取失败。')
    } finally { setReplacing(false) }
  }
  const saving = useRef(false)
  const confirmedPng = useRef(new WeakSet<object>())
  const changeDirty = useCallback((next: boolean) => { setDirty(next); onDirtyChange(next) }, [onDirtyChange])
  useLayoutEffect(() => {
    if (dirty || original && !stale) return
    let live = true
    const binding = { path: block.path, fileVersion: String(revision), bindingVersion: revision + 1 }
    setMessage('')
    void window.desktopAPI.mediaFiles!({ type: 'media-file.preview-image', binding, operations: [], bytes })
      .then(next => { if (live) setOriginal(next) })
      .catch(() => { if (live) setMessage('此图片暂不支持像素编辑。可以返回画布调整显示或更换原图。') })
    return () => { live = false }
  }, [dirty, block.path, bytes, revision, original, stale])
  const flush = async () => {
    if (saving.current) return false
    saving.current = true
    try {
      const ok = view.current ? await view.current.flush() : !dirty
      if (ok && dirty) changeDirty(false)
      return ok
    }
    finally { saving.current = false }
  }
  useImperativeHandle(ref, () => ({ flush }))
  const leave = async (next: () => void) => { if (await flush()) next() }
  const check = (binding: FileArtifactBinding) => {
    if (binding.path !== block.path || binding.fileVersion !== String(revision))
      throw new Error('原件已变化，当前编辑已保留。请核对后再修改。')
  }
  const port: MediaFileEditorPort = {
    async preview(binding, operations) {
      check(binding)
      const { source, edits } = bitmapDraft(operations)
      const preview = await window.desktopAPI.mediaFiles!({ type: 'media-file.preview-image', binding,
        bytes: source?.bytes ?? bitmapEditSource(project, block.path, edits), operations: edits })
      if ((source?.mimeType ?? original?.content.mimeType) === 'image/jpeg' && preview.content.mimeType === 'image/png') {
        const replacement = edits.findLast(op => op.type === 'image.replace-pixels')
        if (replacement && !confirmedPng.current.has(replacement)) {
          if (!window.confirm('JPEG 无法保存透明区域。保留原件并将所选图片替换为透明 PNG？')) throw new Error('已取消透明图片替换。')
          confirmedPng.current.add(replacement)
        }
      }
      return preview
    },
    async save(binding, operations) {
      check(binding)
      // Returning to the unmodified draft should not split a shared file.
      if (!savedOriginal && operations.at(-1)?.type === 'image.restore') return original!
      const { source, edits } = bitmapDraft(operations)
      if (source) {
        const result = edits.length ? (await port.preview(binding, operations)).content : source
        await props.onChange({ kind: 'replace', filename: source.filename, mimeType: result.mimeType,
          bytes: result.bytes.slice() }, block.id, choice.current === 'all')
      } else await props.onChange({ kind: 'pixels', operations: edits }, block.id, choice.current === 'all')
      if (choice.current) scope.confirm(choice.current)
      return original!
    },
    async reload() { return original! },
  }
  return <div className="glx-bitmap-editor" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      if (isEditorTextInputEvent(event.nativeEvent)) return
      event.preventDefault(); void leave(props.onClose)
    }
  }} onPaste={event => {
    if (!assistant || stale || replacing || !imageFile(event.clipboardData) || isEditorTextInputEvent(event.nativeEvent)) return
    event.preventDefault(); event.stopPropagation()
    void replace(readImageTransfer(event.clipboardData, media))
  }} onDragOver={event => {
    if (assistant && !stale && !replacing && acceptsImages(event.dataTransfer)) {
      event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'
    }
  }} onDrop={event => {
    if (!assistant || stale || replacing || !acceptsImages(event.dataTransfer)) return
    event.preventDefault(); event.stopPropagation()
    void replace(readImageTransfer(event.dataTransfer, media))
  }}>
    <div className="glx-bitmap-header">
      <button type="button" onClick={() => void leave(props.onClose)}><ChevronLeft size={15} />返回画布</button>
      <strong title={replacement?.filename ?? block.path}>{label}</strong>
      {draft && dirty && <span>{draft.content.width} × {draft.content.height}</span>}
      {count > 1 && <span>{dirty && choice.current === 'one' ? '仅此处' : indirect ? '其他内容也可能引用原件' : '共享图片 · ' + count + ' 处'}</span>}
      {original && <button type="button" aria-pressed={full} onClick={() => setFull(!full)}>{full ? '查看放置效果' : '查看完整图片'}</button>}
      <button type="button" onClick={() => void leave(props.onPlacement)}>图片外观</button>
      {supported && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
        {open ? '收起侧栏' : 'AI 与换图'}
      </button>}
      {dirty && stale && !saving.current && <>
        <DismissibleError message="工程已更新，图片草稿尚未写入。" />
        <button type="button" onClick={() => {
          if (!window.confirm('放弃当前图片草稿，读取工程里的最新原件？')) return
          setOriginal(undefined)
          changeDirty(false)
        }}>放弃草稿并重读</button>
      </>}
    </div>
    <DismissibleError message={replaceError} onDismiss={() => setReplaceError('')} />
    <div className="glx-bitmap-body">
    {message ? <DismissibleError message={message} /> : original && (!stale || dirty)
      ? <MediaFileEditor key={original.binding.fileVersion} ref={view} snapshot={original} port={port}
        onDirtyChange={changeDirty} embedded={{
          block: full ? undefined : block, savedOriginal, canUndo: props.canUndo, canRedo: props.canRedo,
          onImageDraft: stale ? undefined : setDraft,
          onUndo: props.onUndo, onRedo: props.onRedo, onSave: props.onSave,
          beforeEdit: async () => {
            const answer = await scope.choose()
            choice.current = answer
            return !!answer
          },
        }} />
      : <p role="status">正在读取图片…</p>}
    {assistant && supported && <aside className="glx-bitmap-sidebar" hidden={!open} aria-label="图片助手与素材">
      <div className="glx-bitmap-tabs" role="group" aria-label="图片侧栏">
        {(['AI 助手', '生成改图', '替换图片'] as const).map(name => <button key={name} type="button"
          aria-pressed={name === panel} onClick={() => setPanel(name)}>{name}</button>)}
      </div>
      <div hidden={panel !== 'AI 助手'} className="glx-bitmap-tab">
        <MediaAssistant context={assistant.context} suggestions={['提亮暗部，保留原有色调', '给选区打马赛克', '把画面改成水彩插画']} />
      </div>
      <div hidden={panel !== '生成改图'} className="glx-bitmap-tab">
        <ImageGeneration documentId={props.documentId} context={description} initialPrompt={prompt}
          label={assistant.context.label} version={assistant.context.version} snapshot={assistant.snapshot}
          onApply={assistant.replace} disabled={!!stale || replacing} />
      </div>
      {panel === '替换图片' && open && <div className="glx-bitmap-tab glx-bitmap-sources">
        <button type="button" disabled={!!stale || replacing} onClick={() => void replace()}>选择本地图片</button>
        <p>也可拖入或粘贴图片。保留新图原始分辨率和画布上的位置、互动。换图后请检查答题位置。</p>
        {!!sources.length && <select aria-label="选择工程图片" value="" disabled={!!stale || replacing}
          onChange={event => { if (event.target.value) void replace({ sourcePath: event.target.value }) }}>
          <option value="">选择工程图片</option>
          {sources.map(path => <option key={path} value={path}>{path}</option>)}
        </select>}
        {window.desktopAPI.imageResults?.choices && <><strong>图片成果</strong>
          <HtmlImageResults directory={props.directory ?? null} busy={!!stale || replacing}
            choose={choice => void replace(readImageChoice(choice.ref))} /></>}
      </div>}
    </aside>}
    </div>
    {scope.prompt}
  </div>
})
