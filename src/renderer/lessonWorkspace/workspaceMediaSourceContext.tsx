import { createContext, useContext, type ReactNode } from 'react'
import type { WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { EmbeddedWorkbookOrigin } from '../../shared/contracts/component-platform/project'
import type { DocumentTabsController } from './controller/useDocumentTabsController'
import { focusPathKey } from '../workbench/officeFocus'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'

type WorkbookTabs = Pick<DocumentTabsController, 'tabs' | 'prepareOfficeFiles'>

export interface WorkspaceMediaSource {
  directory: string | null
  files: WorkspaceFilesAPI | null
  workbookTabs?: WorkbookTabs
  placeOriginal?(workspaceId: string, entryId: string, drop?: { target: CapturedCourseTarget; placement: CourseInsertionOptions },
    embedded?: EmbeddedWorkbookOrigin): void
}

/** A native file is a direct byte grant. Only match an open draft by its full
 * path. Workspace tree handles have already been resolved by the host. */
export async function readWorkspaceOfficeBytes(format: 'docx' | 'xlsx' | 'pptx', source: File | string, owner?: WorkbookTabs): Promise<Uint8Array> {
  const kind = { docx: 'word', xlsx: 'spreadsheet', pptx: 'presentation' }[format]
  const label = { docx: 'Word', xlsx: 'Excel', pptx: 'PPT' }[format]
  const path = typeof source === 'string' ? source : window.desktopAPI?.getPathForFile?.(source)
  const opened = path && owner?.tabs.find(tab => tab.kind === kind && focusPathKey(tab.path) === focusPathKey(path))
  if (typeof source !== 'string' && !opened) return new Uint8Array(await source.arrayBuffer())
  if (!path) throw new Error('请重新选择 ' + label + ' 文件。')
  if (opened && (opened.officeStale || opened.officeSaveAsPending || opened.officeClosePending))
    throw new Error('文件版本正在变化，请在 ' + label + ' 中确认后重试。')
  if (opened && !await owner!.prepareOfficeFiles([path])) throw new Error('请先确认 ' + label + ' 中的输入。')
  // A flush may have replaced the draft. Read from its owner without opening a
  // second editing session, creating a recovery file, or saving the original.
  const snapshot = format === 'pptx'
    ? await window.desktopAPI?.pptxPreview?.({ type: 'pptx-preview.open', path })
    : await window.desktopAPI?.officeDocument?.({ type: 'office-document.open', path })
  if (!snapshot || snapshot.inspection?.format !== format) throw new Error('当前无法读取 ' + label + ' 文件。')
  return snapshot.bytes
}

export const readWorkbookBytes = (source: File | string, owner?: WorkbookTabs) => readWorkspaceOfficeBytes('xlsx', source, owner)

const WorkspaceMediaSourceContext = createContext<WorkspaceMediaSource>({ directory: null, files: null })

export function WorkspaceMediaSourceProvider({ directory, files, workbookTabs, placeOriginal, children }: {
  directory: string | null
  files?: WorkspaceFilesAPI
  workbookTabs?: WorkbookTabs
  placeOriginal?: WorkspaceMediaSource['placeOriginal']
  children: ReactNode
}) {
  return <WorkspaceMediaSourceContext.Provider value={{ directory, files: files ?? null, workbookTabs, placeOriginal }}>{children}</WorkspaceMediaSourceContext.Provider>
}

export function useWorkspaceMediaSource(): WorkspaceMediaSource {
  return useContext(WorkspaceMediaSourceContext)
}
