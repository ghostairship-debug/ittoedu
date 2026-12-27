import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'

export interface OfficeLeafEditorProps {
  snapshot: OfficeDocumentSnapshot
  name: string
  active?: boolean
  retrySaveAs?: boolean
  autoSave?: boolean
  onAutoSaveChange?(enabled: boolean): void
  onSave?(): Promise<boolean>
  onSaveAs?(): Promise<boolean>
  onEdit(binding: FileArtifactBinding, content: OfficeEditContent): Promise<OfficeDocumentSnapshot>
  onUndo(): Promise<void>
  onRedo(): Promise<void>
  onDirtyChange?(dirty: boolean): void
  onFocusChange?(focus: { paragraph?: number; lastParagraph?: number; image?: number; imageName?: string; sheet?: string; cell?: string; ranges?: string[]; part?: string }): void
}
