import { createContext, useContext, type RefObject } from 'react'
import type { SlideLightEditingPort } from '../composition/selection/slideLightEditingPort'
import type { ImageTransformOperation } from '../../shared/imageTransformContract'
import type { ProgramMediaSource } from '../media/courseMediaSources'
import type { GeometryPoint } from '../../core/components/geometry'

export type ProgramOffsetTarget = { instanceId: string; recordKey: string }

/** App-owned course actions the floating selection controls reuse instead of opening the editor. */
export interface CourseEditorActions {
  /** The toolbar owns the originals dialog and its registered source drafts. */
  originals?: RefObject<((offsetTarget?: ProgramOffsetTarget) => void) | null>
  setImagePastePoint?(point: GeometryPoint | null): void
  /** Pick an image file and replace the selected image in place. */
  replaceImage(): void
  /** Pick a video file and replace the selected video, keeping its frame. */
  replaceVideo?(): void
  replaceProgramMedia?(source: ProgramMediaSource): void
  /** Apply deterministic pixel operations to the image captured when the user clicks. */
  transformImage?(operations: readonly ImageTransformOperation[]): Promise<void>
  slideLight?: SlideLightEditingPort
}

export const CourseEditorActionsContext = createContext<CourseEditorActions | null>(null)

export function useCourseEditorActions(): CourseEditorActions | null {
  return useContext(CourseEditorActionsContext)
}
