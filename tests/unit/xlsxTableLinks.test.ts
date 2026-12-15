import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { useTableLinks } from '../../src/renderer/workbench/xlsxTableLinks'

it('keeps comparison values separate across save as, discard, reopen and workspace switch', () => {
  const tab = (id: string, path: string, dirty = false): LessonFileTab => ({
    documentId: id, id, kind: 'document', path, name: '简报.html', lesson: null, dirty,
  })
  const a = 'C:/甲/简报.html', b = 'C:/乙/简报.html'
  const { result, rerender } = renderHook(({ tabs, workspace }) => useTableLinks<string>(tabs, workspace),
    { initialProps: { tabs: [tab('first', '', true)], workspace: 'C:/' } })
  const show = (...tabs: LessonFileTab[]) => rerender({ tabs, workspace: 'C:/' })
  const remember = (value: string) => act(() => result.current.remember('first', 'epoch', 'same-table', value))
  const read = (doc: string) => result.current.get(doc, 'reopened', 'same-table')
  remember('35')
  show(tab('first', a))
  show(tab('first', a, true))
  remember('39')
  show(tab('first', b))
  show(tab('first', b, true))
  remember('discarded')
  show()
  const tabs = [tab('original', a), tab('copy', b)]
  show(...tabs)
  expect(read('original')).toBe('35')
  expect(read('copy')).toBe('39')
  rerender({ tabs, workspace: 'C:/甲' })
  expect(read('original')).toBeUndefined()
})
