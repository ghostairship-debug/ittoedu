import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LessonMaterialBrowser, type LessonMaterialBrowserProps } from '../../src/renderer/lessonMaterials/LessonMaterialBrowser'
import type { LessonMaterialList, LessonMaterialRecord } from '../../src/shared/materialExtraction'

vi.mock('../../src/renderer/project/materialExtraction', () => ({ extractMaterial: vi.fn() }))
afterEach(cleanup)

const book = (id: string): LessonMaterialRecord => ({
  id, lessonId: 'lesson', version: 1, title: id, createdAt: 0, format: 'pdf',
  sourceVersion: 'source', sourcePath: `materials/${id}/original.pdf`, extractionVersion: 'v1', extractorVersion: 'current',
  fragments: [{ id: 'intro', kind: 'text', text: '序言', locator: { part: 'original.pdf', page: 1 } }], gaps: [], assets: [],
})

function delayedRefresh() {
  let resolve!: (value: LessonMaterialList) => void
  const pending = new Promise<LessonMaterialList>(done => { resolve = done })
  const props: LessonMaterialBrowserProps = {
    targetKey: 'first', selectSource: vi.fn(), importMaterial: vi.fn(), read: vi.fn(),
    list: vi.fn<LessonMaterialBrowserProps['list']>()
      .mockResolvedValueOnce({ records: [book('已移除'), book('保留')], diagnostics: [] }).mockReturnValue(pending),
  }
  return { props, resolve }
}

it('refreshes the latest choices, keeping newly selected readable material and removing vanished choices', async () => {
  const { props, resolve } = delayedRefresh()
  function Lesson() {
    const [picks, setPicks] = useState<NonNullable<LessonMaterialBrowserProps['selections']>>([])
    return <>
      <output aria-label="当前选择">{picks.map(item => item.id).join(',')}</output>
      <LessonMaterialBrowser {...props} selections={picks} onSelect={({ id, extractionVersion }, fragmentIds) => {
        setPicks(previous => [...previous.filter(item => item.id !== id), ...(fragmentIds.length ? [{ id, extractionVersion, fragmentIds }] : [])])
      }} />
    </>
  }
  render(<Lesson />)
  const controls = await screen.findAllByRole('checkbox', { name: '采用片段 1' })
  fireEvent.click(screen.getByRole('button', { name: '刷新材料' }))
  for (const checkbox of controls) fireEvent.click(checkbox)
  expect(screen.getByLabelText('当前选择').textContent).toBe('已移除,保留')
  await act(async () => resolve({ records: [book('保留')], diagnostics: [] }))
  expect(screen.getByLabelText('当前选择').textContent).toBe('保留')
  expect(screen.getByRole('checkbox', { name: '采用片段 1' })).toBeChecked()
})

it('ignores a refresh from the previous lesson after switching targets', async () => {
  const { props, resolve } = delayedRefresh(), onSelect = vi.fn()
  const selections = [{ id: '保留', extractionVersion: 'v1', fragmentIds: ['intro'] }]
  const view = render(<LessonMaterialBrowser {...props} selections={selections} onSelect={onSelect} />)
  await screen.findByText('已移除')
  fireEvent.click(screen.getByRole('button', { name: '刷新材料' }))
  view.rerender(<LessonMaterialBrowser {...props} targetKey="second" selections={selections} onSelect={onSelect}
    list={async () => ({ records: [book('保留')], diagnostics: [] })} />)
  await screen.findByRole('checkbox', { name: '采用片段 1' })
  await act(async () => resolve({ records: [], diagnostics: [] }))
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.getByRole('checkbox', { name: '采用片段 1' })).toBeChecked()
})
