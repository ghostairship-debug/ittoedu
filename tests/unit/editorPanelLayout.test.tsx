import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { EditorPanelLayout } from '@/renderer/ui/EditorPanelLayout'
import { proEditorRailController } from '@/renderer/ui/proEditorRailController'

afterEach(() => { cleanup(); proEditorRailController.close() })

it('opens the page tree from its toolbar trigger and keeps drafts when switching tools', () => {
  render(<div className="course-editor-frame">
    <button aria-controls="embedded-editor-structure" onClick={() => proEditorRailController.toggle('structure')}>页面</button>
    <EditorPanelLayout className="app-main">
      <aside><input aria-label="结构草稿" defaultValue="保留" /></aside>
      <main>画布</main>
      <aside><button onClick={() => proEditorRailController.toggle('layers')}>图层</button></aside>
    </EditorPanelLayout>
  </div>)
  const draft = screen.getByLabelText('结构草稿')
  const pages = screen.getByRole('button', { name: '页面' })
  const layers = screen.getByRole('button', { name: '图层' })
  expect(draft.closest('[hidden]')).not.toBeNull()
  expect(screen.queryByRole('button', { name: '页面与图层' })).toBeNull()
  fireEvent.click(pages)
  expect(draft.closest('[hidden]')).toBeNull()
  fireEvent.change(draft, { target: { value: '未提交输入' } })
  fireEvent.click(layers)
  expect(draft.closest('[hidden]')).not.toBeNull()
  expect(proEditorRailController.getSnapshot().activePanel).toBe('layers')
  fireEvent.click(pages)
  expect(screen.getByLabelText('结构草稿')).toBe(draft)
  expect(draft).toHaveValue('未提交输入')
  fireEvent.keyDown(draft, { key: 'Escape' })
  expect(pages).toHaveFocus()
  expect(draft.closest('[hidden]')).not.toBeNull()
  act(() => proEditorRailController.open('structure'))
  fireEvent.click(screen.getByRole('button', { name: '收起页面面板' }))
  expect(draft.closest('[hidden]')).not.toBeNull()
  expect(pages).toHaveFocus()
})
