import { DismissibleError } from '../ui/DismissibleError'
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { bitmapEditSource, glxImageUsage } from '../../core/v2/glxImage'
import type { GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { FileArtifactBinding, MediaFileEditorPort, MediaFileSnapshot } from '../../shared/workbench/mediaFiles'
import { MediaFileEditor, type MediaFileEditorHandle } from '../documentFiles/media/MediaFileEditor'
import { useGlxSharedEdit } from './GlxSharedEdit'
import './glxBitmapEditor.css'

type Props = {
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

export const GlxBitmapEditor = forwardRef<{ flush(): Promise<boolean> }, Props>(function GlxBitmapEditor(props, ref) {
  const { block, project, bytes, revision, onDirtyChange } = props
  const view = useRef<MediaFileEditorHandle>(null)
  const [original, setOriginal] = useState<MediaFileSnapshot>()
  const [dirty, setDirty] = useState(false)
  const [message, setMessage] = useState('')
  const [full, setFull] = useState(false)
  const choice = useRef<'one' | 'all' | undefined>(undefined)
  const { count, locked, indirect } = useMemo(() => glxImageUsage(project, block.path), [project, block.path])
  const scope = useGlxSharedEdit(block.path, count, block.id, locked)
  const label = block.path.split('/').pop()!
  const savedOriginal = !!project.canvas.bitmapOriginals?.[block.path]
  const stale = original && (original.binding.path !== block.path || original.binding.fileVersion !== String(revision))
  const saving = useRef(false)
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
      return window.desktopAPI.mediaFiles!({ type: 'media-file.preview-image', binding,
        bytes: bitmapEditSource(project, block.path, operations), operations: [...operations] })
    },
    async save(binding, operations) {
      check(binding)
      // Returning to the unmodified draft should not split a shared file.
      if (!savedOriginal && operations.at(-1)?.type === 'image.restore') return original!
      await props.onChange({ kind: 'pixels', operations: [...operations] }, block.id, choice.current === 'all')
      if (choice.current) scope.confirm(choice.current)
      return original!
    },
    async reload() { return original! },
  }
  return <div className="glx-bitmap-editor" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); void leave(props.onClose)
    }
  }}>
    <div className="glx-bitmap-header">
      <button type="button" onClick={() => void leave(props.onClose)}>返回画布</button>
      <strong title={block.path}>{label}</strong>
      {count > 1 && <span>{dirty && choice.current === 'one' ? '仅此处' : indirect ? '其他内容也可能引用原件' : '共享图片 · ' + count + ' 处'}</span>}
      {original && <button type="button" aria-pressed={full} onClick={() => setFull(!full)}>{full ? '查看放置效果' : '查看完整图片'}</button>}
      <button type="button" onClick={() => void leave(props.onPlacement)}>图片外观</button>
      {dirty && stale && !saving.current && <>
        <DismissibleError message="工程已更新，图片草稿尚未写入。" />
        <button type="button" onClick={() => {
          if (!window.confirm('放弃当前图片草稿，读取工程里的最新原件？')) return
          setOriginal(undefined)
          changeDirty(false)
        }}>放弃草稿并重读</button>
      </>}
    </div>
    {message ? <DismissibleError message={message} /> : original && (!stale || dirty)
      ? <MediaFileEditor key={original.binding.fileVersion} ref={view} snapshot={original} port={port}
        onDirtyChange={changeDirty} embedded={{
          block: full ? undefined : block, savedOriginal, canUndo: props.canUndo, canRedo: props.canRedo,
          onUndo: props.onUndo, onRedo: props.onRedo, onSave: props.onSave,
          beforeEdit: async () => {
            const answer = await scope.choose()
            choice.current = answer
            return !!answer
          },
        }} />
      : <p role="status">正在读取图片…</p>}
    {scope.prompt}
  </div>
})
