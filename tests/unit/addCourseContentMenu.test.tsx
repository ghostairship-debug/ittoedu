import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AddCourseContentMenu } from '../../src/renderer/ui/AddCourseContentMenu'

afterEach(cleanup)

it.each([false, true])('creates a blank page immediately and keeps layout choices separate (compact %s)', compact => {
  const onAdd = vi.fn()
  render(<AddCourseContentMenu compact={compact} onAdd={onAdd} />)
  fireEvent.click(screen.getByRole('button', { name: '新建页面' }))
  expect(onAdd).toHaveBeenCalledExactlyOnceWith('scene')
  expect(screen.queryByRole('menu')).toBeNull()
  for (const [kind, label] of [['flow-page', '编排长文'], ['spatial-page', '在无限画布上取景']]) {
    fireEvent.click(screen.getByRole('button', { name: '更多排版方式' }))
    fireEvent.click(within(screen.getByRole('menu', { name: '更多排版方式' })).getByRole('menuitem', { name: label }))
    expect(onAdd).toHaveBeenLastCalledWith(kind)
    expect(screen.queryByRole('menu')).toBeNull()
  }
})
