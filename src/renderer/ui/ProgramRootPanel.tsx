import { Code2, Files } from 'lucide-react'
import { useCourseEditorActions } from '../documents/CourseEditorActionsContext'
import { useEditorStore } from '../store/editorStore'

/** A standalone program has no page runtime. Keep the originals and save path shared with the toolbar. */
export function ProgramRootPanel({ rootInstanceId }: { rootInstanceId: string }) {
  const project = useEditorStore(state => state.courseView.project)
  const editing = useEditorStore(state => state.canvasMode === 'edit' && !state.courseView.snapshot?.humanEditingBlocked)
  const originals = useCourseEditorActions()?.originals
  const root = project?.instances[rootInstanceId]
  if (!root || !project) return null
  const folder = root.authoring?.programOriginal
  const binding = root.authoring?.workbookProgram
  const book = binding && project.assets[binding.assetId]
  return <section className="property-section">
    <h3 className="property-title"><Code2 size={14} />当前程序</h3>
    <strong>{root.name || project.title || project.definitions[root.definitionId]?.title}</strong>
    {folder && <p className="property-hint">源码入口 {folder.entry}，共 {folder.files.length} 个文件</p>}
    {book && <p className="property-hint">网页正在读取 {book.filename ?? book.path}</p>}
    {originals && window.desktopAPI?.documents?.inspectCourseSources &&
      <button type="button" className="secondary-button" disabled={!editing} onClick={() => originals.current?.()}>
        <Files size={14} />工程原件与关联
      </button>}
    <p className="property-hint">在画布上点选内容可查看属性，双击文字可直接修改。</p>
  </section>
}
