// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { readGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('edits one embedded trial from the selected field or program, preserving other content and history', async () => {
  const source = insertTableFigure(new HtmlSourceAnalysis('<!doctype html><body></body>'), {
    label: '报名.xlsx · 原表!H1:I4', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
  }, { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', {
    input: 'C3', minimum: 23, maximum: 24, original: 23, cells: [
      { cell: 'I1', values: ['暂缓', '成行'] }, { cell: 'I2', values: ['90.0%', '90.0%'] },
      { cell: 'I3', values: ['57.5%', '60.0%'] }, { cell: 'I4', values: ['68.3%', '70.0%'] },
    ],
  })
  const outer = '<h1>手改标题</h1><iframe srcdoc="其他说明"></iframe>'
  const html = outer + '<iframe srcdoc="' + source.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'
  const project = createBlankCourseProjectV10('图表试算')
  project.definitions = { program: { id: 'program', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' } } }
  project.instances = { program: { id: 'program', definitionId: 'program', data: { html } } }
  project.rootIds = ['program']; project.entry = { rootInstanceId: 'program' }
  const host = await createV10StoreHost(project, undefined, false)
  const current = () => (host.model().project.instances.program!.data as { html: string }).html
  await state().connectCourseDocuments(host.api)
  const bridge = state().courseBridge
  const select = (path: string) => bridge.selectAuthorSpot(host.first.documentId, {
    id: 'live', authorKey: 'title', kind: 'text', instanceId: 'program', mountGeneration: 1,
    initialValue: '乙班', scope: { 'document:path': path },
    binding: { kind: 'dom', path: [{ tag: 'td', index: 0 }], baseline: '乙班', textIndex: 0 },
    localBounds: { width: 48, height: 20, transform: [1, 0, 0, 1, 0, 0] },
  })
  select('pending:0:note')
  render(<Inspector />)
  expect(screen.queryByTestId('glx-trial-properties')).toBeNull()
  act(() => select('pending:1:report'))
  expect(screen.getByTestId('glx-trial-source')).toHaveTextContent('H1:I4')
  await act(async () => {
    fireEvent.change(screen.getByRole('combobox', { name: '试算输入 C3' }), { target: { value: '24' } })
    await state().drainCourseDocument()
  })
  const moved = current()
  expect(moved.startsWith(outer)).toBe(true)
  expect(readGlxTrialFigure(moved, 'key:report')).toMatchObject({ value: 24, original: 23 })
  act(() => bridge.selectInstance(host.first.documentId, 'program'))
  const color = screen.getByLabelText('强调颜色')
  fireEvent.change(color, { target: { value: '#305eaf' } })
  await act(async () => { fireEvent.blur(color); await state().drainCourseDocument() })
  expect(readGlxTrialFigure(current(), '')).toMatchObject({ value: 24, accent: '#305eaf' })
  expect(host.first.read().undoDepth).toBe(2)
  await act(async () => { await state().undo(); await state().drainCourseDocument() })
  expect(current()).toBe(moved)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '恢复原值 23' }))
    await state().drainCourseDocument()
  })
  expect(readGlxTrialFigure(current(), '')?.value).toBe(23)
})
