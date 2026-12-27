import { fireEvent, render, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { domTextFormatView } from '../../src/renderer/editing/quickbar/domTextFormatting'
import { TextFormatActions } from '../../src/renderer/editing/quickbar/TextFormatActions'

it('labels the first CSS font once and keeps the original list until a different font is chosen', () => {
  const patch = vi.fn()
  const toolbar = (family: string) => <TextFormatActions patch={patch}
    view={domTextFormatView('标题', { 'font-family': family }, false)} />
  const { getByLabelText, rerender, unmount } = render(toolbar('"Times New Roman", Georgia, serif'))
  const select = getByLabelText('字体')
  expect(select).toHaveDisplayValue('Times New Roman')
  expect(within(select).getAllByText('Times New Roman')).toHaveLength(1)
  rerender(toolbar('"校刊, 标题", serif'))
  expect(select).toHaveDisplayValue('校刊, 标题')
  const original = "'Microsoft YaHei', 'Noto Sans SC', sans-serif"
  rerender(toolbar(original))
  expect(select).toHaveDisplayValue('微软雅黑')
  expect(select).toHaveValue(original)
  expect(select).toHaveAttribute('title', original)
  expect(patch).not.toHaveBeenCalled()
  fireEvent.change(select, { target: { value: 'SimSun' } })
  expect(patch).toHaveBeenCalledWith({ style: { fontFamily: 'SimSun' } })
  unmount()
})
