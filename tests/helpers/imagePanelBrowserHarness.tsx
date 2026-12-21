import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { GlxWorkspace } from '../../src/renderer/glx/GlxWorkspace'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { GlxDesktopAPI } from '../../src/shared/workbench/glxDesktop'
import type { SelectedImageResult } from '../../src/shared/ipcTypes'

/** Only the file picker and Electron transport are substituted. */
export function mountImagePanelBrowserHarness(host: HTMLElement, documentId: string, api: DocumentHostAPI,
  glx: GlxDesktopAPI, replacement: SelectedImageResult) {
  const root = createRoot(host)
  let pickerCalls = 0
  Object.assign(window, { desktopAPI: { glx, selectImage: async () => { pickerCalls++; return replacement } } })
  flushSync(() => root.render(<GlxWorkspace documentId={documentId} active api={api} onDirtyChange={() => {}} />))
  return { get pickerCalls() { return pickerCalls }, dispose: () => root.unmount() }
}
