import { DismissibleError } from '../../ui/DismissibleError'
import { useLayoutEffect, useRef, useState } from 'react'
import type { WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import { HtmlImageResults } from '../../documentFiles/html/HtmlImageResults'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { createImageAssetImport, type ImportedImageAsset } from '../../project/assetManager'

/** The picker reads originals on demand. The active document/layer owns the one editing command. */
export function WorkspaceImagePicker({ workspaceId, label, source, apply }: {
  workspaceId?: string
  label: string
  source?: unknown
  apply(image: ImportedImageAsset & { meta: { source: NonNullable<WorkspaceImageChoice['source']> } }): void | Promise<void>
}) {
  const { directory } = useWorkspaceMediaSource()
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const current = useRef(apply), revision = useRef(0)
  useLayoutEffect(() => { current.current = apply })
  useLayoutEffect(() => {
    setBusy(false); setError('')
    return () => { revision.current++ }
  }, [workspaceId, directory, source, open])
  const api = window.desktopAPI?.imageResults, read = api?.readChoice
  if (!read || !api?.choices || !workspaceId && !window.desktopAPI?.execution) return null
  const choose = async (item: WorkspaceImageChoice) => {
    const ticket = ++revision.current
    setError(''); setBusy(true)
    try {
      const { bytes, mimeType } = await read(item.ref, false)
      if (revision.current !== ticket) return
      const suffix = mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6)
      const name = (item.source?.title || '图片成果').replace(/\.(jpe?g|png|webp)$/i, '') + '.' + suffix
      const imported = createImageAssetImport({ name, bytes, mimeType }, { dimensions: { width: item.width, height: item.height } })
      await current.current({ ...imported, meta: { ...imported.meta, source: item.source ?? { kind: 'image-model', title: name } } })
      if (revision.current === ticket) setOpen(false)
    } catch (reason) {
      if (revision.current === ticket) setError(reason instanceof Error ? reason.message : '图片读取失败，请重新选择。')
    } finally { if (revision.current === ticket) setBusy(false) }
  }
  return <div>
    <div className="image-edit-panel__buttons design-row">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
    </div>
    {open && <HtmlImageResults {...(workspaceId ? { workspaceId } : { directory })} busy={busy} choose={item => { void choose(item) }} />}
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </div>
}
