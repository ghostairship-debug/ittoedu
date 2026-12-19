import { CourseEditorChromeContext } from '../../documents/CourseEditorChromeContext'
import { QuickBarHostVisible } from '../../editing/quickbar/SelectionQuickBar'
import { useLayoutEffect, useState } from 'react'
import { officeFocus } from '../../workbench/officeFocus'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import type { LessonWorkspace } from '../../../shared/lessonWorkspace'
import { WorkspaceDocumentStatus } from './WorkspaceDocumentStatus'
import { LessonDocumentEditor } from '../../documentFiles/LessonDocumentEditor'
import { MediaFileEditor } from '../../documentFiles/media/MediaFileEditor'
import { PptxFileEditor } from '../../documentFiles/office/PptxFileEditor'
import { DocxFilePreview } from '../../documentFiles/office/DocxFilePreview'
import { DocxFileEditor } from '../../documentFiles/office/DocxFileEditor'
import { XlsxFileEditor } from '../../documentFiles/office/XlsxFileEditor'
import { OfficeSelectionHost } from '../../documentFiles/office/OfficeSelectionTools'
import { OfficeFieldLinks } from '../../documentFiles/office/OfficeFieldLinks'
import './officeFileView.css'
import { useWorkbenchSurface } from './WorkbenchSurface'
function relativeFile(lesson: LessonWorkspace, filename: string) {
  const root = lesson.identity.normalizedDirectory.replace(/[\\/]$/, "");
  const lower = (value: string) => value.replace(/\\/g, "/").toLowerCase();
  return lower(filename).startsWith(`${lower(root)}/`)
    ? filename.replace(/\\/g, "/").slice(root.length + 1)
    : null;
}

export function WorkspaceContentHost({ props, layout }: {
 props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController;
}) {
  const { state, actions, tabs } = props;
  const [externalNotice, setExternalNotice] = useState<string | null>(null);
  const [layoutPreview, setLayoutPreview] = useState<string | null>(null);
  const surface = useWorkbenchSurface()
  const visible = !surface || surface.mode === 'document'
  const courseVisible = visible && tabs.isCourseActive
  const activeFileTab =
    tabs.tabs.find((tab) => tab.id === tabs.activeTab) ?? null;
  const target = tabs.officeFieldTarget
  const field = target && 'id' in target ? target : undefined
  useLayoutEffect(() => {
    if (target && target.tabId === tabs.activeTab) setLayoutPreview(null)
  }, [target, tabs.activeTab])
  useLayoutEffect(() => {
    officeFocus.setOpenFiles(tabs.tabs.map(tab => {
      const binding = tab.pptxSnapshot?.binding ?? tab.officeSnapshot?.binding ?? tab.mediaSnapshot?.binding
      return { path: tab.path, name: tab.name, format: tab.name.split('.').pop()?.toLowerCase() ?? tab.kind,
        fileVersion: binding?.fileVersion, bindingVersion: binding?.bindingVersion, documentId: tab.documentId }
    }), visible ? activeFileTab?.path ?? null : null)
  }, [tabs.tabs, tabs.activeTab, visible])
  const fileSession = tabs.activeDocumentTarget()?.getEditor()?.session;
  const showDocumentHeader = activeFileTab?.kind === 'material' || activeFileTab?.kind === 'media';
  const openWordLayout = (tabId: string) => void actions.run(async () => {
    const target = tabs.tabs.find(tab => tab.id === tabId)
    if (!target || !await tabs.prepareOfficeFiles([target.path])) return
    if (await tabs.reloadDocx(tabId)) setLayoutPreview(target.path)
  });
  const openActiveExternal = async () => {
    if (!activeFileTab) return;
    setExternalNotice(null);
    try {
      const result = await props.operation({
        operation: "open-external",
        path: activeFileTab.path,
      });
      if (result.opened === false)
        setExternalNotice(
          `无法用系统应用打开 ${activeFileTab.name}：${result.openError ?? "没有可用的关联程序"}`,
        );
    } catch (error) {
      setExternalNotice(
        `无法用系统应用打开 ${activeFileTab.name}：${(error as Error).message}`,
      );
    }
  };

  return (
    <CourseEditorChromeContext.Provider value={{
      documentId: activeFileTab?.documentId ?? null,
      workbench: {
        documentStatus: <WorkspaceDocumentStatus api={props.documentPort.documents} documentId={activeFileTab?.documentId} session={fileSession} />,
      },
    }}>
    <section
      className="lesson-workspace-workbench"
      aria-label="课例工作台"
    >
      {visible && showDocumentHeader && <div className="workbench-layout-bar">
        <span
          className="workbench-layout-bar__title"
          title={activeFileTab?.path || undefined}
        >
          {activeFileTab?.name ?? "内容区"}
        </span>
        <WorkspaceDocumentStatus api={props.documentPort.documents} documentId={activeFileTab?.documentId} session={fileSession} />
        <button type="button" title="关闭内容区（不关闭文件）" onClick={layout.toggleContentClosed}>关闭内容</button>
        {activeFileTab?.path && <button type="button" className="workbench-open-external"
          title={`在系统应用中打开 ${activeFileTab.path}`} onClick={() => { void openActiveExternal() }}>外部打开 ↗</button>}
      </div>}
      {visible && externalNotice && (
        <p role="alert" className="workbench-external-notice">
          {externalNotice}
        </p>
      )}
      <div className="workspace-studio-host" ref={surface?.mountStudio} hidden={surface?.mode !== 'studio'} />
      {state.lesson && (
        <div
          className="lesson-file-tab"
          hidden={!visible || tabs.activeTab !== "materials"}
        >
          {props.renderMaterials?.(state.lesson) ?? (
            <section className="lesson-workbench-empty">
              <p className="lesson-eyebrow">材料</p>
              <h2>添加本课例需要的材料</h2>
              <p>材料会整理到当前课例，供后续教学策划和生成使用。</p>
            </section>
          )}
        </div>
      )}
      <div className="lesson-course-tab" hidden={!courseVisible}>
        <QuickBarHostVisible.Provider value={courseVisible}>{props.children}</QuickBarHostVisible.Provider>
      </div>
      {tabs.tabs.filter(tab => tab.kind !== "course").map((tab) => (
        <div
          key={tab.id}
          hidden={!visible || tabs.activeTab !== tab.id}
          className={`lesson-file-tab${tab.kind === "document" && /\.html?$/i.test(tab.path || tab.name) ? " lesson-file-tab--html" : tab.kind === "document" && /\.(md|markdown)$/i.test(tab.path || tab.name) ? " lesson-file-tab--markdown" : ""}`}
        >
          {tab.kind === "document" ? (
            tab.lesson && relativeFile(tab.lesson, tab.path) ? (
              <LessonDocumentEditor
                ref={tabs.editorRef(tab.id)}
                sessionKey={tab.id}
                active={visible && tabs.activeTab === tab.id}
                documentId={tab.documentId}
                documentRef={{
                  kind: "lesson",
                  lessonId: tab.lesson.identity.lessonId,
                  lessonDirectory: tab.lesson.identity.normalizedDirectory,
                  relativePath: relativeFile(tab.lesson, tab.path)!,
                }}
                port={props.documentPort}
                onClosed={() => tabs.removeTab(tab.id)}
                onOpenDocument={(path) => tabs.openTab({ kind: 'document', name: path.split(/[\\/]/).at(-1) ?? path, path, lesson: null })}
                onOpenModel={path => tabs.openTab({ kind: 'media', name: path.split(/[\\/]/).at(-1) ?? path, path, lesson: null })}
                onDirtyChange={(dirty) => tabs.updateDirty(tab.id, dirty)}
                onSelectionChange={() => tabs.selectionChanged(tab.id)}
                onContextualCommand={(instruction, target) => tabs.sendContextualCommand(tab.id, instruction, target)}
              />
            ) : (
              <LessonDocumentEditor
                ref={tabs.editorRef(tab.id)}
                sessionKey={tab.id}
                active={visible && tabs.activeTab === tab.id}
                documentId={tab.documentId}
                documentRef={{ kind: "file", path: tab.path || tab.name }}
                port={props.documentPort}
                onClosed={() => tabs.removeTab(tab.id)}
                onOpenDocument={(path) => tabs.openTab({ kind: 'document', name: path.split(/[\\/]/).at(-1) ?? path, path, lesson: null })}
                onOpenModel={path => tabs.openTab({ kind: 'media', name: path.split(/[\\/]/).at(-1) ?? path, path, lesson: null })}
                onDirtyChange={(dirty) => tabs.updateDirty(tab.id, dirty)}
                onSelectionChange={() => tabs.selectionChanged(tab.id)}
                onContextualCommand={(instruction, target) => tabs.sendContextualCommand(tab.id, instruction, target)}
              />
            )
          ) : tab.kind === 'presentation' || tab.kind === 'word' || tab.kind === 'spreadsheet' ? (
            <OfficeFieldLinks tab={tab} capture={() => tabs.captureOfficeForImport(tab.id)}>
            <OfficeSelectionHost.Provider value={{ path: tab.path, prepare: () => tabs.prepareOfficeFiles([tab.path]), inputPending: tab.officeInputDirty, closing: tab.officeClosePending || tab.officeCloseLocked || tab.officeWindowSuspended,
              toolbarTrailing: tab.kind === 'word' && layoutPreview !== tab.path ? <>
                <button type="button" disabled={tab.officePending || !!tab.docxProgress} onClick={() => openWordLayout(tab.id)}>版式预览</button>
                {props.onImportFlow && <button type="button" disabled={tab.officePending || state.busy || tab.officeClosePending || !tab.officeSnapshot}
                  title="将当前文稿（含未保存修改）复制为可编辑的 Flow 工程，保留 Word 原件"
                  onClick={() => void actions.run(async () => {
                    const snapshot = (await tabs.captureOfficeForImport(tab.id))?.officeSnapshot
                    if (snapshot) await props.onImportFlow?.(undefined, undefined, snapshot.binding)
                  })}>转为 Flow</button>}
              </> : undefined }}>
            {tab.officeClosePending && <div className="office-file-view__modes" role="group" aria-label="关闭前处理未保存的修改">
              <span>关闭前保存修改？</span>
              <button type="button" disabled={tab.officePending || tab.officeCloseLocked || tab.officeWindowSuspended} onClick={() => void tabs.resolveOfficeClose(tab.id, 'save')}>保存并关闭</button>
              <button type="button" disabled={tab.officePending || tab.officeCloseLocked || tab.officeWindowSuspended} onClick={() => void tabs.resolveOfficeClose(tab.id, 'discard')}>放弃更改</button>
              <button type="button" disabled={tab.officeCloseLocked || tab.officeWindowSuspended} onClick={() => void tabs.resolveOfficeClose(tab.id, 'cancel')}>取消关闭</button>
            </div>}
            <div className="office-file-view" inert={tab.officeSaveAsPending || tab.officeCloseLocked || tab.officeWindowSuspended || undefined}>
              {tab.docxProgress && <div className="office-file-view__message office-file-view__message--transient">
                <span role="status">{tab.docxProgress}</span>{' '}
                <button type="button" style={{ pointerEvents: 'auto' }} onClick={() => tabs.cancelDocxPreview(tab.id)}>取消预览</button>
              </div>}
              {tab.officePending && <p className={`office-file-view__message${tab.pptxSnapshot || tab.officeSnapshot || tab.docxSnapshot ? ' office-file-view__message--transient' : ''}`} role="status">
                {tab.officeMessage}{tab.officeStale ? ' 当前仍显示上一版本，载入完成后更新。' : ''}
              </p>}
              {tab.officeError && <p className="office-file-view__message" role="alert">{tab.officeError}{!tab.officePending && (tab.officeSnapshot || tab.pptxSnapshot)
                && <button type="button" onClick={() => void actions.run(async () => {
                  if (tab.kind === 'presentation') await tabs.reloadPptx(tab.id)
                  else await tabs.reloadOffice(tab.id)
                })}>重新读取文件状态</button>}</p>}
              {tab.kind === 'word' && layoutPreview === tab.path && <div className="office-file-view__modes">
                <button type="button" onClick={() => { tabs.cancelDocxPreview(tab.id); setLayoutPreview(null) }}>返回正文编辑</button>
              </div>}
              {tab.pptxSnapshot?.editingError && <p className="office-file-view__message" role="alert">{tab.pptxSnapshot.editingError}</p>}
              {tab.kind === 'presentation' && tab.pptxSnapshot ? <PptxFileEditor
                revealField={field?.tabId === tab.id ? field : undefined}
                ref={tabs.officeEditorRef(tab.id)} snapshot={tab.pptxSnapshot} name={tab.name} active={visible && tabs.activeTab === tab.id && !layout.prefs.contentClosed}
                autoSave={Boolean(tab.officeAutoSave)} onAutoSaveChange={enabled => tabs.setOfficeAutoSave(tab.id, enabled)} onSave={() => tabs.saveOffice(tab.id)} onSaveAs={() => tabs.saveOfficeAs(tab.id)}
                onCommit={(binding, bytes) => tabs.commitPptx(tab.id, binding, bytes)}
                onEdit={(edits, chartText) => tabs.editPptx(tab.id, edits, chartText)}
                onFocusChange={focus => officeFocus.updateLocation(tab.path, focus)}
                onUndo={() => tabs.movePptxHistory(tab.id, 'undo')} onRedo={() => tabs.movePptxHistory(tab.id, 'redo')}
                onDirtyChange={dirty => tabs.updateDirty(tab.id, dirty)}
                onReload={async () => { await tabs.reloadPptx(tab.id) }}
                onOpenExternal={async () => {
                  const result = await props.operation({ operation: 'open-external', path: tab.path })
                  if (result.opened === false) throw new Error(result.openError ?? '没有可用的关联程序')
                }}
                onImportToCourse={async () => {
                  const snapshot = (await tabs.captureOfficeForImport(tab.id))?.pptxSnapshot
                  if (!snapshot) return
                  const file = new File([Uint8Array.from(snapshot.bytes)], snapshot.binding.path.split(/[\\/]/).pop() ?? tab.name,
                    { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
                  if (await actions.newCourseFromPptx(file)) { layout.setContentClosed(false); actions.setMobilePane('workbench') }
                }} /> : tab.kind === 'word' && layoutPreview !== tab.path && tab.officeSnapshot ? <DocxFileEditor
                  revealField={target?.tabId === tab.id && !('cell' in target) ? target : undefined}
                  ref={tabs.officeEditorRef(tab.id)} snapshot={tab.officeSnapshot} name={tab.name} active={visible && tabs.activeTab === tab.id && !layout.prefs.contentClosed}
                  autoSave={Boolean(tab.officeAutoSave)} onAutoSaveChange={enabled => tabs.setOfficeAutoSave(tab.id, enabled)} onSave={() => tabs.saveOffice(tab.id)} onSaveAs={() => tabs.saveOfficeAs(tab.id)}
                  onEdit={(binding, content) => tabs.editOffice(tab.id, binding, content)}
                  onFocusChange={({ cell, ...focus }) => officeFocus.updateLocation(tab.path, { ...focus, ...(cell ? { range: cell } : {}) })}
                  onUndo={async () => { await tabs.moveOfficeHistory(tab.id, 'undo') }} onRedo={async () => { await tabs.moveOfficeHistory(tab.id, 'redo') }}
                  onDirtyChange={dirty => tabs.updateDirty(tab.id, dirty)}
                /> : tab.kind === 'spreadsheet' && tab.officeSnapshot ? <XlsxFileEditor
                  revealCell={target?.tabId === tab.id && 'cell' in target ? target : undefined}
                  ref={tabs.officeEditorRef(tab.id)} snapshot={tab.officeSnapshot} name={tab.name} active={visible && tabs.activeTab === tab.id && !layout.prefs.contentClosed}
                  autoSave={Boolean(tab.officeAutoSave)} onAutoSaveChange={enabled => tabs.setOfficeAutoSave(tab.id, enabled)} onSave={() => tabs.saveOffice(tab.id)} onSaveAs={() => tabs.saveOfficeAs(tab.id)}
                  onEdit={(binding, content) => tabs.editOffice(tab.id, binding, content)}
                  onFocusChange={({ cell, ...focus }) => officeFocus.updateLocation(tab.path, { ...focus, ...(cell ? { range: cell } : {}) })}
                  onUndo={async () => { await tabs.moveOfficeHistory(tab.id, 'undo') }} onRedo={async () => { await tabs.moveOfficeHistory(tab.id, 'redo') }}
                  onDirtyChange={dirty => tabs.updateDirty(tab.id, dirty)}
                /> : tab.kind === 'word' && layoutPreview === tab.path && tab.docxSnapshot ? <DocxFilePreview
                  bytes={tab.docxSnapshot.pdfBytes} name={tab.name} pageCount={tab.docxSnapshot.pageCount}
                  dirty={tab.dirty} autoSave={Boolean(tab.officeAutoSave)} onAutoSaveChange={enabled => tabs.setOfficeAutoSave(tab.id, enabled)}
                  onSave={async () => { await tabs.saveOffice(tab.id) }}
                  onSaveAs={async () => { if (await tabs.saveOfficeAs(tab.id)) setLayoutPreview(null) }}
                  sourceSha256={tab.docxSnapshot.sourceSha256} engine={tab.docxSnapshot.engine} notices={tab.docxSnapshot.notices}
                  active={visible && tabs.activeTab === tab.id && !layout.prefs.contentClosed}
                  onReload={async () => { await tabs.reloadDocx(tab.id) }}
                  onOpenExternal={async () => {
                    const result = await props.operation({ operation: 'open-external', path: tab.path })
                    if (result.opened === false) throw new Error(result.openError ?? '没有可用的关联程序')
                  }} /> : <section className="office-file-view__pending" aria-label={`${tab.name} 原件载入`}>
                    <h2>{tab.name}</h2>
                    <p>{tab.kind === 'word' ? 'Word 原件编辑' : tab.kind === 'spreadsheet' ? 'Excel 工作簿编辑' : '演示文稿原件'}</p>
                    <div className="lesson-chat-empty-actions">
                      <button type="button" disabled={tab.officePending} onClick={() => void actions.run(async () => {
                        if (tab.kind === 'presentation') await tabs.reloadPptx(tab.id)
                        else await tabs.reloadOffice(tab.id)
                      })}>重新载入</button>
                      <button type="button" onClick={() => void actions.run(async () => {
                        const result = await props.operation({ operation: 'open-external', path: tab.path })
                        if (result.opened === false) throw new Error(result.openError ?? '没有可用的关联程序')
                      })}>用系统应用打开</button>
                      {tab.officePending && <button type="button" onClick={() => { void tabs.closeTab(tab) }}>取消并关闭</button>}
                    </div>
                  </section>}
            </div></OfficeSelectionHost.Provider>
            </OfficeFieldLinks>
          ) : tab.kind === 'media' && tab.mediaSnapshot ? (
            <MediaFileEditor
              ref={tabs.mediaEditorRef(tab.id)}
              snapshot={tab.mediaSnapshot}
              port={{
                release: binding => window.desktopAPI?.releaseMediaFileDraft?.(binding),
                preview: (binding, operations) => tabs.mediaFiles({ type: 'media-file.preview', binding, operations: [...operations] }),
                save: (binding, operations) => tabs.mediaFiles({ type: 'media-file.save', binding, operations: [...operations] }),
                saveAs: async (binding, operations) => {
                  const result = await window.desktopAPI?.saveFileArtifactAs?.({
                    kind: 'media', binding, operations: [...operations], openPaths: tabs.tabs.map(item => item.path).filter(Boolean),
                  })
                  return result?.kind === 'media' ? result.snapshot : null
                },
                reload: binding => tabs.mediaFiles({ type: 'media-file.reload', binding }),
              }}
              onSaved={snapshot => tabs.updateMediaSnapshot(tab.id, snapshot)}
              onDirtyChange={dirty => tabs.updateDirty(tab.id, dirty)}
            />
          ) : (
            (props.renderMaterial?.(tab.path, tab.lesson) ?? (
              <p>此文件的预览暂不可用：{tab.path}</p>
            ))
          )}
        </div>
      ))}
    </section>
    </CourseEditorChromeContext.Provider>
  );

}
