import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { GlxExerciseDialog, GlxExerciseSettings } from '../../src/renderer/glx/GlxExerciseDialog'
import { artwork } from '../../src/renderer/glx/GlxInsertMenu'
import { exerciseEditor, exerciseHtml, newExercise } from '../../src/shared/html/v2/glxExercise'

afterEach(cleanup)

it('authors an exercise, reopens edited native text and retains a custom judge', () => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { value() { this.open = true }, configurable: true },
      close: { value() { this.open = false }, configurable: true },
    })
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    })
  }
  const apply = vi.fn((_source: string) => {})
  const first = render(<GlxExerciseDialog onApply={apply} onClose={() => {}} />)
  const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  change('题目', '哪个更大？')
  change('项目 1', '1 < 2')
  change('项目 2', '2 > 0')
  fireEvent.click(screen.getByLabelText('正确选项 2'))
  fireEvent.click(screen.getByRole('button', { name: '插入互动题' }))
  const source = apply.mock.calls[0][0].replace('哪个更大？', '哪一个？').replace('event.preventDefault()', 'event.preventDefault() /* 保留判题 */')
  first.unmount()
  render(<GlxExerciseSettings source={source} disabled={false} onApply={apply} />)
  fireEvent.click(screen.getByRole('button', { name: '编辑互动题' }))
  expect(screen.getByLabelText('题目')).toHaveValue('哪一个？')
  expect(screen.getByLabelText('正确选项 2')).toBeChecked()
  change('题目', '选择 & 核对')
  fireEvent.click(screen.getByRole('button', { name: '更新互动题' }))
  expect(apply.mock.calls[1][0]).toContain('选择 &amp; 核对')
  expect(apply.mock.calls[1][0]).toContain('/* 保留判题 */')
})

it('keeps the intended order, catches unreachable slider answers and opens the blank worksheet', () => {
  const value = newExercise()
  value.kind = 'order'
  value.prompt = '升序'
  value.rows.forEach((row, i) => { row.label = String(i) })
  const editor = exerciseEditor(exerciseHtml(value))!
  expect(editor.customized).toBe(false)
  expect(editor.value.rows.map(row => row.label)).toEqual(['0', '1', '2'])
  value.kind = 'range'
  value.range = { min: '0', max: '10', step: '2', lower: '3', upper: '3' }
  expect(() => exerciseHtml(value)).toThrow('步长')
  const template = document.createElement('template')
  template.innerHTML = artwork('读者填表')
  expect(template.content.querySelectorAll('td input')).toHaveLength(4)
})
