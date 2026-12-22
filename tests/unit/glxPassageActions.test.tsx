import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxPassageTools } from '../../src/renderer/glx/GlxPassageTools'
import { passageFormula } from '../../src/shared/html/v2/glxPassage'
import { FORMULA_SLOT } from '../../src/shared/formulaLinear'

afterEach(cleanup)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('carries the selected term into a fraction and retains the unfinished draft without writing to the article', async () => {
  const source = '<p><a href="#back">x</a> x</p>'
  const from = source.lastIndexOf('x')
  const onSource = vi.fn<(source: string) => void>()
  render(<GlxPassageTools source={source} from={from} to={from + 1} onSource={onSource}/>)
  click('公式')
  click('分式')
  expect(button('应用公式').disabled).toBe(true)
  click('公式')
  expect(onSource).not.toHaveBeenCalled()
  click('公式')
  expect((screen.getByLabelText('公式 LaTeX') as HTMLTextAreaElement).value).toBe('\\frac{x}{' + FORMULA_SLOT + '}')
  set('公式 LaTeX', '\\frac{x}{2}')
  set('公式排列', 'block')
  set('朗读说明', 'x 的一半')
  click('应用公式')
  await waitFor(() => expect(screen.queryByLabelText('公式 LaTeX')).toBeNull())
  const updated = onSource.mock.calls[0][0]
  expect(updated.slice(0, from)).toBe(source.slice(0, from))
  expect(passageFormula({ source: updated, from, to: from })).toMatchObject({ description: 'x 的一半', display: true, latex: '\\frac{x}{2}' })
})

it('quotes the actual source range and never applies a pending annotation to a new selection', async () => {
  const source = '<p>A &amp; B</p><p>A &amp; B</p>'
  const from = source.lastIndexOf('A')
  const onSource = vi.fn(), onReference = vi.fn()
  const props = { source, from, to: from + 9, onSource, onReference }
  const { rerender } = render(<GlxPassageTools {...props}/>)
  click('引用选段给 AI')
  await screen.findByText('已引用')
  expect(onReference).toHaveBeenCalledWith('A & B', from, from + 9)
  click('批注')
  set('批注内容', '核对第二段')
  rerender(<GlxPassageTools {...props} from={3} to={12}/>)
  click('保存批注')
  expect(screen.getByRole('alert').textContent).toContain('请重新核对位置')
  expect(screen.getByDisplayValue('核对第二段')).toBeTruthy()
  expect(onSource).not.toHaveBeenCalled()
})

