import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CourseEditorChromeContext, CourseEditorFrame } from '@/renderer/documents/CourseEditorChromeContext'
import { CourseLightToolbar } from '@/renderer/documents/CourseLightToolbar'
import { TopToolbar } from '@/renderer/ui/TopToolbar'
import { proEditorRailController } from '@/renderer/ui/proEditorRailController'
import { selectCanRedoActiveSurface, selectCanUndoActiveSurface, useEditorStore } from '@/renderer/store/editorStore'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'

vi.mock('@/renderer/ui/properties/PropertiesContextAdapter', () => ({ usePropertiesContext: () => ({ kind: 'none' }) }))

const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); proEditorRailController.close(); store().cancelTextEdit(); store().courseBridge.dispose() })

async function fixture(busy = false) {
  const host = await createCourseDocumentHost()
  await store().connectCourseDocuments(host.api)
  store().setEditingScope('scene'); store().setCanvasMode('edit')
  const documentId = store().courseView.activeDocumentId!
  const calls = { save: vi.fn(), saveAs: vi.fn(), preview: vi.fn(), import: vi.fn(), export: vi.fn(),
    new: vi.fn(), open: vi.fn(), recent: vi.fn(), health: vi.fn(), materials: vi.fn(), properties: vi.fn(), agentUndo: vi.fn() }
  function View() {
    useEditorStore(state => state.courseView.snapshot)
    const tools = <CourseLightToolbar
      projectMenu={<TopToolbar busy={busy} onNewSpatial={calls.new} onOpen={calls.open}
        recentProjects={[{ path: 'lesson.h5lesson', name: '课程', lastOpenedAt: 1 }]}
        onOpenRecent={calls.recent} healthSummary={null} onOpenHealth={calls.health} onOpenMaterials={calls.materials} />}
      documentId={documentId} isCurrentDocument={id => id === store().courseView.activeDocumentId}
      canUndo={selectCanUndoActiveSurface(store())} canRedo={selectCanRedoActiveSurface(store())}
      undo={() => store().undo()} redo={() => store().redo()} save={calls.save} saveAs={calls.saveAs}
      canUndoLatestAgent undoLatestAgent={calls.agentUndo} onReplaceImage={() => {}}
      onAddText={() => { void store().addTextNode() }} onAddImage={() => {}} onAddVideo={() => {}} onAddAudio={() => {}}
      onAddShape={shape => store().addShapeNode(shape)} onAddFormula={() => store().addFormulaNode()}
      onImportPptx={calls.import} onImportFlow={calls.import} onImportHtml={calls.import}
      onPreview={calls.preview} onExport={calls.export} onOpenPageProperties={calls.properties}
      insertSurface="slide" editingScope="scene" spatialScope={null} mode="edit" busy={busy} reportError={() => {}} />
    return <CourseEditorChromeContext.Provider value={{ documentId, workbench: { documentStatus: <span>已保存</span> } }}>
      <CourseEditorFrame toolbar={tools}>
        <input aria-label="正在编辑的内容" defaultValue="未完成文字" />
        <footer>状态</footer>
      </CourseEditorFrame>
    </CourseEditorChromeContext.Provider>
  }
  render(<View />)
  return { host, documentId, calls }
}

it('keeps project tools, page navigation, authoring, history and delivery in one toolbar without replacing the draft', async () => {
  const h = await fixture(), before = h.host.registry.get(h.documentId).read()
  fireEvent.change(screen.getByLabelText('正在编辑的内容'), { target: { value: '仍在输入' } })
  const tools = within(screen.getByTestId('top-toolbar'))
  const pages = tools.getByRole('button', { name: '页面' })
  fireEvent.click(pages)
  expect(pages).toHaveAttribute('aria-expanded', 'true')
  expect(proEditorRailController.getSnapshot().activePanel).toBe('structure')
  expect(screen.getAllByRole('button', { name: '保存' })).toHaveLength(1)
  fireEvent.click(tools.getByRole('button', { name: '保存' }))
  fireEvent.click(tools.getByRole('button', { name: '另存为' }))
  fireEvent.click(tools.getByRole('button', { name: '整课预览' }))
  fireEvent.click(tools.getByLabelText('导入'))
  fireEvent.click(within(tools.getByLabelText('导入').closest('details')!).getByRole('menuitem', { name: /PowerPoint（PPTX）/ }))
  fireEvent.click(tools.getByLabelText('导出'))
  fireEvent.click(tools.getByTestId('export-single-html'))
  fireEvent.click(tools.getByRole('button', { name: '更多工具' }))
  fireEvent.click(tools.getByRole('menuitem', { name: '页面属性' }))
  fireEvent.click(tools.getByRole('button', { name: '更多工具' }))
  fireEvent.click(tools.getByRole('menuitem', { name: '撤销最近 AI 修改' }))
  for (const name of ['save', 'saveAs', 'preview', 'import', 'export', 'properties', 'agentUndo'] as const) expect(h.calls[name]).toHaveBeenCalledOnce()
  expect(h.calls.export).toHaveBeenLastCalledWith('single-html', 'offline-portable')
  expect(screen.queryByRole('button', { name: '在编辑器中打开' })).toBeNull()
  expect(tools.queryByLabelText('果铃')).toBeNull()
  const project = tools.getByLabelText('课件')
  fireEvent.click(project)
  fireEvent.click(tools.getByText('更多创作方式'))
  fireEvent.click(tools.getByRole('button', { name: '在无限画布上取景' }))
  fireEvent.click(project)
  fireEvent.click(tools.getByRole('button', { name: /打开工程/ }))
  fireEvent.click(project)
  fireEvent.click(tools.getByText('最近工程'))
  fireEvent.click(tools.getByRole('button', { name: /课程/ }))
  fireEvent.click(project)
  fireEvent.click(tools.getByRole('button', { name: '工程检查' }))
  fireEvent.click(project)
  fireEvent.click(tools.getByRole('button', { name: '教学材料库' }))
  expect(project.closest('details')).not.toHaveAttribute('open')
  for (const name of ['new', 'open', 'recent', 'health', 'materials'] as const) expect(h.calls[name]).toHaveBeenCalledOnce()
  expect(h.host.registry.get(h.documentId).read()).toEqual(before)

  fireEvent.click(screen.getByRole('button', { name: '插入' }))
  expect(screen.getByRole('button', { name: '插入公式' })).toBeEnabled()
  expect(screen.getByRole('button', { name: '插入椭圆' })).toBeEnabled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加文字' })); await store().courseBridge.drain() })
  expect(h.host.registry.get(h.documentId).read().undoDepth).toBe(before.undoDepth + 1)
  const selection = store().courseView.selectedInstanceIds
  expect(selection).toHaveLength(1)
  fireEvent.click(pages)
  expect(pages).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: '返回工作台' })).toBeNull()
  expect(screen.getByLabelText('正在编辑的内容')).toHaveValue('仍在输入')
  expect(store().courseView.selectedInstanceIds).toEqual(selection)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '撤销' })); await store().courseBridge.drain() })
  expect(h.host.registry.get(h.documentId).read().undoDepth).toBe(before.undoDepth)
})

it('keeps one navigation host and preserves busy restrictions in the unified toolbar', async () => {
  await fixture(true)
  expect(document.querySelectorAll('.course-navigation-toolbar-host')).toHaveLength(1)
  expect(screen.getByRole('button', { name: '插入' })).toHaveAttribute('aria-controls', 'course-insert-menu')
  fireEvent.click(screen.getByLabelText('课件'))
  expect(screen.getByRole('button', { name: '重命名' })).toBeDisabled()
  for (const name of ['保存', '另存为', '撤销', '重做', '插入', '整课预览']) expect(screen.getByRole('button', { name })).toBeDisabled()
  const tools = within(screen.getByRole('button', { name: '保存' }).closest('.course-light-tools') as HTMLElement)
  expect(tools.getByLabelText('导入')).toHaveAttribute('aria-disabled', 'true')
  expect(tools.getByLabelText('导出')).toHaveAttribute('aria-disabled', 'true')
})
