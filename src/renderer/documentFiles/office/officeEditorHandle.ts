/** Shared only at the workbench lifecycle boundary; each format owns its edit model. */
export interface OfficeEditorHandle {
  flush(): Promise<boolean>
  /** Save the captured input, allowing later keystrokes to remain dirty. */
  flushForSave?(save: () => Promise<boolean>): Promise<boolean>
}
