import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PptxObjectPanel } from '../../src/renderer/documentFiles/office/PptxObjectPanel'
import type { PptxObjectInspection } from '../../src/shared/workbench/officeFiles'

afterEach(cleanup)

it('applies only the edited chart value using the source series and point indices, including gaps', async () => {
  const object: PptxObjectInspection = {
    kind: 'unsupported', name: '报名进度', shapeId: '7', text: '', paragraphs: [], runs: [], groupPath: [], editable: ['layer'],
    chart: {
      part: 'ppt/charts/chart2.xml', partVersion: 'chart-revision', embeddedWorkbook: 'ppt/embeddings/book.xlsx',
      series: [{ index: 3, name: '人数', categories: ['周一', '', '周三'], values: [{ index: 0, value: 10 }, { index: 2, value: 12 }] }],
    },
  }
  const submit = vi.fn(async () => {})
  render(<PptxObjectPanel object={object} slide={{ index: 1, part: 'ppt/slides/slide1.xml', partVersion: 'slide-revision' }}
    disabled={false} onDirtyChange={() => {}} onApply={submit} />)
  const field = screen.getByRole('spinbutton', { name: '人数 · 周三' })
  const apply = screen.getByRole('button', { name: '应用修改' })
  fireEvent.change(field, { target: { value: '' } })
  fireEvent.click(apply)
  expect(screen.getByRole('alert')).toHaveTextContent('有效的图表数值')
  expect(submit).not.toHaveBeenCalled()
  fireEvent.change(field, { target: { value: '18' } })
  await act(async () => { fireEvent.click(apply) })
  expect(submit).toHaveBeenCalledExactlyOnceWith([{
    type: 'chartValue', slide: 1, part: 'ppt/slides/slide1.xml', partVersion: 'slide-revision', shapeId: '7',
    chartPart: 'ppt/charts/chart2.xml', chartVersion: 'chart-revision', series: 3, point: 2, value: 18,
  }])
  expect(field).toBeEnabled()
  expect(screen.queryByRole('status')).toBeNull()
})
