import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { FlowImageDrop } from '../media/flowImageDrop'
import type { ComponentContainer } from '../../shared/contracts/component-platform'
import { workspaceSourceType } from '../../shared/workbench/workspaceLinks'
import { readWorkbookBytes, type WorkspaceMediaSource } from './workspaceMediaSourceContext'
import { readWorkspaceMediaDrag, type WorkspaceDropFile } from './workspaceMediaDrag'

export type WorkspaceMediaPlacement =
  | { surface: 'slide' | 'program'; x: number; y: number; container?: ComponentContainer; flowImageDrop?: FlowImageDrop }
  | { surface: 'spatial'; x: number; y: number }
  | { surface: 'flow'; destination: 'paper'; x: number; y: number }
  | { surface: 'flow'; destination?: 'document'; afterBlockId: string | null; container?: ComponentContainer; index?: number }

export interface WorkspaceMediaDropTarget {
  captured: CapturedCourseTarget
  documentId: string | null
  projectId: string
  revision: number
  locationId: string
  surfaceId: string | null
  sessionGeneration: number
}

export interface WorkspaceMediaDropRequest {
  items: readonly WorkspaceDropFile[]
  placement: WorkspaceMediaPlacement
  target: WorkspaceMediaDropTarget
}

export type WorkspaceMediaDropHandler = (request: WorkspaceMediaDropRequest) => Promise<{ ok: boolean; reason?: string }>

export async function deliverWorkspaceMediaDrop(
  raw: string,
  source: WorkspaceMediaSource,
  placement: WorkspaceMediaPlacement,
  target: WorkspaceMediaDropTarget,
  commit: WorkspaceMediaDropHandler,
  isCurrentSource?: () => boolean,
): Promise<{ ok: boolean; reason?: string }> {
  if (!source.directory || !source.files) return { ok: false, reason: '请先打开已授权的工作空间' }
  try {
    const items = await readWorkspaceMediaDrag(raw, source.directory, source.files, path => readWorkbookBytes(path, source.workbookTabs))
    if (isCurrentSource && !isCurrentSource()) return { ok: false, reason: '工作空间已切换，请重新拖入媒体' }
    if (items && !Array.isArray(items)) {
      if (!source.placeOriginal || (placement.surface === 'flow' || placement.surface === 'program') && workspaceSourceType(items.resolvedPath) !== 'html')
        return { ok: false, reason: '请在演示页或空间画布中放入此原件。' }
      source.placeOriginal(items.workspaceId, items.entryId, { target: target.captured,
        placement: placement.surface === 'flow' && placement.destination !== 'paper'
          ? { destination: 'document', afterInstanceId: placement.afterBlockId, container: placement.container, index: placement.index }
          : { center: { x: placement.x, y: placement.y }, ...(placement.surface === 'flow' && { destination: 'paper' }),
            ...('container' in placement && { container: placement.container }) } })
      return { ok: true }
    }
    if (!items?.length) return { ok: false, reason: '请从资源管理器拖入媒体文件' }
    return await commit({ items, placement, target })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '媒体拖入失败' }
  }
}
