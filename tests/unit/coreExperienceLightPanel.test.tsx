// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CourseEditorChromeContext } from '../../src/renderer/documents/CourseEditorChromeContext'
import { EditorPanelLayout } from '../../src/renderer/ui/EditorPanelLayout'
import { proEditorRailController } from '../../src/renderer/ui/proEditorRailController'
import { RightSidebar } from '../../src/renderer/ui/RightSidebar'
import { ExportMenu } from '../../src/renderer/ui/ExportMenu'

vi.mock('../../src/renderer/ui/PropertiesTab', () => ({
  PropertiesTab: () => <input aria-label="专业属性输入" defaultValue="原值" />,
}))

afterEach(() => { cleanup(); proEditorRailController.close(); vi.unstubAllGlobals() })

it('opens properties on demand, retains the draft across Escape and document switch, and offers export settings', () => {
  const quickExport = vi.fn(), settings = vi.fn()
  const scene = (documentId: string) => <CourseEditorChromeContext.Provider value={{ documentId }}>
    <ExportMenu busy={false} hasFlowSurface={false} onExport={quickExport} onExportSettings={settings} />
    <EditorPanelLayout className="app-main"><aside>结构</aside><main>作品</main>
      <RightSidebar onAddImage={vi.fn()} onReplaceImage={vi.fn()} onAddVideo={vi.fn()}
        onImportAudio={vi.fn()} onImportVideo={vi.fn()} />
    </EditorPanelLayout>
  </CourseEditorChromeContext.Provider>
  const ui = render(scene('first'))
  expect(screen.getByRole('tab', { name: '属性' })).toHaveAttribute('aria-expanded', 'false')
  act(() => proEditorRailController.open('properties'))
  const draft = screen.getByLabelText('专业属性输入')
  expect(draft.closest('[hidden]')).toBeNull()
  fireEvent.change(draft, { target: { value: '未提交属性稿' } })
  fireEvent.keyDown(draft, { key: 'Escape' })
  expect(draft.closest('[hidden]')).not.toBeNull()
  act(() => proEditorRailController.open('properties'))
  fireEvent.click(screen.getByTestId('export-menu-trigger'))
  fireEvent.click(screen.getByRole('menuitem', { name: /导出设置/ }))
  expect(settings).toHaveBeenCalledOnce(); expect(quickExport).not.toHaveBeenCalled()
  ui.rerender(scene('second'))
  expect(proEditorRailController.getSnapshot().activePanel).toBeNull()
  expect(screen.getByLabelText('专业属性输入')).toBe(draft)
  expect(draft).toHaveValue('未提交属性稿')
  expect(draft.closest('[hidden]')).not.toBeNull()
})
