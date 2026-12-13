import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WordDocumentOutline } from '../../src/renderer/documentFiles/office/WordDocumentNavigation'

afterEach(cleanup)

it('matches headings by their visible spacing and navigates to the original paragraph', () => {
  const onNavigate = vi.fn()
  render(<WordDocumentOutline entries={[
    { index: 1, level: 0, text: '第一章 概述' },
    { index: 8, level: 1, text: '第二章    Word 入门' },
  ]} sections={[]} onNavigate={onNavigate} onSection={vi.fn()} onClose={vi.fn()} />)
  const filter = screen.getByLabelText('筛选大纲标题')
  const title = screen.getByText('第二章 Word 入门')
  fireEvent.change(filter, { target: { value: '第二章 word 入门' } })
  expect(screen.queryByText('第一章 概述')).toBeNull()
  expect(title).toBeInTheDocument()
  fireEvent.click(title)
  expect(onNavigate).toHaveBeenCalledWith(8)
})
