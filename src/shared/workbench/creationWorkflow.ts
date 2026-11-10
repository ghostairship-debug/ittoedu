/** A model's explicit creative choice and independent formal pages. This is a
 * reusable input to the existing workflow, not another plan or permission. */
export interface CreationWorkflowIntent {
  project: string
  design: { mode: 'designed' | 'existing' | 'open'; summary: string; shared?: string }
  pages: Array<{ name: string; path: string; task: string; materials?: string[] }>
  depth?: 'draft' | 'final'
}
