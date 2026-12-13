import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/globals.css'
import './styles/workbench.css'
import './styles/editorChrome.css'
import './styles/dialogs.css'
import './lessonWorkspace/view/workbenchSurface.css'
import { applyAppearance, readAppearance } from './ui/workbenchAppearance'
import { selectHasUnsavedCourseDocuments, useEditorStore } from './store/editorStore'
import { AppErrorBoundary } from './ui/AppErrorBoundary'
import { installRendererDiagnostics } from './diagnostics/installRendererDiagnostics'
import { BUNDLED_FONT_MANIFEST } from '../shared/fonts/bundledFontAssets'
import { installBundledFontFaces } from '../shared/fonts/installBundledFontFaces'
import { installFetchBundledFontEmbedSource } from './export/bundledFontEmbedSourceFetch'

applyAppearance(readAppearance())
installRendererDiagnostics()

window.__COURSEWARE_EDITOR_DIRTY__ = selectHasUnsavedCourseDocuments(useEditorStore.getState())
useEditorStore.subscribe((state) => {
  window.__COURSEWARE_EDITOR_DIRTY__ = selectHasUnsavedCourseDocuments(state)
})

const root = document.getElementById('root')
if (!root) throw new Error('应用根节点不存在')

// Keep every face declared. CSS and precision measurements request the slices
// their actual text needs, rather than loading the complete family at startup.
installBundledFontFaces()

// Teach the export path where the editor's font bytes are. This is a
// registration, not a read: nothing is fetched until an export asks for it, so
// a session that only authors pays nothing. Without it the properties panel's
// "导出时嵌入" label would be a promise the export button does not keep.
installFetchBundledFontEmbedSource({ manifest: BUNDLED_FONT_MANIFEST })

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)
