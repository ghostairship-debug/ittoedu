import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComponentAsset } from '../../shared/contracts/component-platform/project'
import { insertStoryboard, storyboardOriginal, updateStoryboard, type StoryboardOwner } from '../composition/embeddedStoryboard'
import type { StoryProject } from '../workbench/studio/storyboard'
import './CourseStoryboardOriginals.css'

const Editor = lazy(() => import('../workbench/studio/StudioStoryboard').then(module => ({ default: module.StudioStoryboard })))
type Editing = { owner: StoryboardOwner; id: string; initial: StoryProject }

function StoryboardEditor({ editing, close, changed }: {
  editing: Editing; close(): void; changed(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(<dialog ref={dialog} aria-label="编辑工程内分镜" className="embedded-story-editor"
    onCancel={event => event.preventDefault()} onKeyDown={event => event.stopPropagation()}>
    <div className="studio">
      <Suspense fallback={<span>正在打开分镜…</span>}>
        <Editor workspaceId="" embedded={{ initial: editing.initial, close, async update(project) {
          const { archiveStory } = await import('../workbench/studio/storyboard')
          await updateStoryboard(editing.owner, editing.id, await archiveStory(project))
          close()
          changed()
        } }} />
      </Suspense>
    </div>
  </dialog>, document.body)
}

export function CourseStoryboardOriginals({ originals, capture, directory, disabled, onChange }: {
  originals: readonly ComponentAsset[]
  capture(): StoryboardOwner; directory: string | null; disabled: boolean; onChange(): void
}) {
  const execution = window.desktopAPI?.execution
  const picker = useRef<HTMLInputElement>(null)
  const selected = useRef<StoryboardOwner | null>(null)
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState('')
  const [editing, setEditing] = useState<Editing>()

  async function run(action: () => Promise<void> | void) {
    setIssue('')
    setPending(true)
    try { await action() }
    catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending(false) }
  }

  async function addFile(file: File) {
    const owner = selected.current
    selected.current = null
    if (!owner) throw new Error('请在目标工程中重新选择分镜。')
    const { maxSources, openStoryArchive } = await import('../workbench/studio/storyboard')
    if (file.size > maxSources + 1024 * 1024) throw new Error('分镜工程文件过大。')
    const bytes = new Uint8Array(await file.arrayBuffer())
    openStoryArchive(bytes)
    await insertStoryboard(owner, file.name, bytes)
    onChange()
  }

  async function addLocal() {
    if (!directory || !execution) return
    const owner = capture()
    // Studio stores drafts under the persistent workspace ID, not the file tree's per-session ID.
    const { workspace: { workspaceId } } = await execution.workspace(directory)
    const { readStoryDraft } = await import('../workbench/studio/storyboardStorage')
    const draft = await readStoryDraft(workspaceId)
    if (!draft.story.shots.length) throw new Error('本工作区没有已保存的分镜，请先在分镜剪辑中添加镜头。')
    const { archiveStory } = await import('../workbench/studio/storyboard')
    await insertStoryboard(owner, draft.story.title, await archiveStory(draft))
    onChange()
  }

  async function open(id: string, extract: boolean) {
    const owner = capture()
    const { asset, bytes } = storyboardOriginal(owner, id)
    if (extract) {
      await window.desktopAPI!.exportBinary({ extension: 'zip', suggestedName: asset.filename ?? '分镜.zip', bytes })
      return
    }
    const { openStoryArchive } = await import('../workbench/studio/storyboard')
    setEditing({ owner, id, initial: openStoryArchive(bytes) })
  }

  return <section className="course-storyboards" aria-label="分镜原件">
    <div>
      <strong>分镜原件{originals.length > 0 && ' · ' + originals.length}</strong>
      <input ref={picker} hidden type="file" accept=".zip" aria-label="选择工程内分镜 ZIP"
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void run(() => addFile(file))
        }} />
      <button type="button" disabled={disabled || pending} onClick={() => void run(() => {
        selected.current = capture()
        picker.current?.click()
      })}>放入分镜 ZIP</button>
      {directory && execution && <button type="button" disabled={disabled || pending} title="将本工作区已保存在本机的分镜和素材复制到当前工程"
        onClick={() => void run(addLocal)}>放入本机分镜副本</button>}
    </div>
    {originals.map(asset => <div key={asset.id}>
      <span>{asset.filename ?? '分镜.zip'}</span>
      <button type="button" disabled={disabled || pending} onClick={() => void run(() => open(asset.id, false))}>编辑分镜</button>
      <button type="button" disabled={disabled || pending} onClick={() => void run(() => open(asset.id, true))}>取出分镜和素材</button>
    </div>)}
    {issue && <span role="alert">{issue}</span>}
    {editing && <StoryboardEditor editing={editing} close={() => setEditing(undefined)} changed={onChange} />}
  </section>
}
