import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import 'katex/dist/katex.min.css'
import './styles/globals.css'
import './styles/workbench.css'
import './styles/editorChrome.css'
import './styles/dialogs.css'
import './lessonWorkspace/view/workbenchSurface.css'
import { applyAppearance, readAppearance } from './ui/workbenchAppearance'
import { AppErrorBoundary } from './ui/AppErrorBoundary'
import { installRendererDiagnostics } from './diagnostics/installRendererDiagnostics'
import { installBundledFontFaces } from '../shared/fonts/installBundledFontFaces'

applyAppearance(readAppearance())
installRendererDiagnostics()

const root = document.getElementById('root')
if (!root) throw new Error('应用根节点不存在')

// Keep every face declared. CSS and precision measurements request the slices
// their actual text needs, rather than loading the complete family at startup.
installBundledFontFaces()

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)
