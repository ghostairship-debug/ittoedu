import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { GlxExerciseDialog, GlxExerciseSettings } from '../../src/renderer/glx/GlxExerciseDialog'
import { artwork } from '../../src/renderer/glx/GlxInsertMenu'
import { exerciseEditor, exerciseHtml, exercisePreviewScript, newExercise } from '../../src/shared/html/v2/glxExercise'

afterEach(cleanup)

it('runs the existing judge once on a preview click, leaving cancellations, validation and native submit intact', async () => {
  const question = newExercise()
  question.prompt = '哪边更多？'
  question.rows = ['东岸 15 只', '北岸 24 只'].map((label, i) => ({ label, correct: i === 1, answer: '' }))
  const html = exerciseHtml(question).replace('form.dataset.correct :', '"手改反馈" :')
  const preview = exercisePreviewScript(html)
  expect(preview).not.toBe('')
  expect(exercisePreviewScript('<!-- ' + html + ' -->')).toBe('')
  expect(exercisePreviewScript('<form class="exercise" data-kind="other"><button>发出</button></form>')).toBe('')
  const frame = document.createElement('iframe')
  document.body.append(frame)
  onTestFinished(() => frame.remove())
  const win = frame.contentWindow! as Window & typeof globalThis
  win.document.body.innerHTML = html
  win.eval(preview)
  win.eval(win.document.scripts[0].textContent!)
  win.dispatchEvent(new win.Event('DOMContentLoaded'))
  const form = win.document.forms[0]
  const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
  const [wrong, right] = form.querySelectorAll('input')
  const feedback = form.querySelector('.feedback')!
  const answers = vi.fn()
  form.addEventListener('answer', answers)
  button.addEventListener('click', event => event.preventDefault(), { once: true })
  button.click()
  expect(feedback.textContent).toBe('')
  wrong.required = true
  button.click()
  expect(feedback.textContent).toBe('')
  wrong.click()
  const submissions = vi.fn((event: SubmitEvent) => { expect(event.submitter).toBe(button); button.click() })
  form.addEventListener('submit', submissions)
  // The sandbox delivers the click but cannot start a native form submission.
  const check = () => button.dispatchEvent(new win.Event('click', { bubbles: true, cancelable: true }))
  expect(check()).toBe(false)
  expect(submissions).toHaveBeenCalledOnce()
  expect(feedback.textContent).toBe('再试一次。')
  form.querySelector<HTMLButtonElement>('button[type=reset]')!.click()
  await Promise.resolve()
  expect(wrong.checked).toBe(false)
  expect(feedback.textContent).toBe('')
  right.click()
  check()
  expect(feedback.textContent).toBe('手改反馈')
  expect(answers).toHaveBeenCalledTimes(2)
  form.removeEventListener('submit', submissions)
  form.requestSubmit(button)
  expect(answers).toHaveBeenCalledTimes(3)
})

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
