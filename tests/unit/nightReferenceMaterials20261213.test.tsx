import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LessonMaterialBrowser, type LessonMaterialBrowserProps } from '../../src/renderer/lessonMaterials/LessonMaterialBrowser'
import type { LessonMaterialRecord } from '../../src/shared/materialExtraction'

vi.mock('../../src/renderer/project/materialExtraction', () => ({ extractMaterial: vi.fn() }))
afterEach(cleanup)

const record: LessonMaterialRecord = {
  id: 'book', lessonId: 'lesson', version: 1, title: '教材.pdf', createdAt: 0, format: 'pdf',
  sourceVersion: 'source', sourcePath: 'materials/book/original.pdf', extractionVersion: 'v1', extractorVersion: 'current',
  fragments: [{ id: 'intro', kind: 'text', text: '序言', locator: { part: 'original.pdf', page: 1 } }], gaps: [], assets: [],
}
const props = (): LessonMaterialBrowserProps => ({
  targetKey: 'lesson', list: async () => ({ records: [record], diagnostics: [] }),
  selectSource: async () => ({ sources: [{ title: '新讲义.pdf', bytes: Uint8Array.of(1) }], failures: [] }),
  importMaterial: vi.fn(), read: vi.fn(),
})

it('clears a missing saved selection on explicit refresh after reopening a lesson, preserving readable choices', async () => {
  const onSelect = vi.fn()
  const selections = [{ id: 'old', extractionVersion: 'removed-version', fragmentIds: ['chapter'] },
    { id: record.id, extractionVersion: record.extractionVersion, fragmentIds: ['intro'] }]
  render(<LessonMaterialBrowser {...props()} selections={selections} onSelect={onSelect} />)
  const intro = await screen.findByRole('checkbox', { name: '采用片段 1' })
  expect(onSelect).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新材料' })) })
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ id: 'old', extractionVersion: 'removed-version' }, [])
  expect(intro).toBeChecked()
})

it('keeps an import failure visible when another material also has a directory diagnostic', async () => {
  const list = async () => ({ records: [record], diagnostics: [{ id: 'unavailable', code: 'material-unavailable', message: '旧材料不可读' }] })
  render(<LessonMaterialBrowser {...props()} list={list} importPdf={async () => { throw new Error('缺少第 8 页') }} />)
  await screen.findByText(record.title)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加材料' })) })
  expect(screen.getByRole('alert')).toHaveTextContent('新讲义.pdf：缺少第 8 页')
  expect(screen.getByRole('alert')).toHaveTextContent('旧材料不可读')
})

it('updates page progress without rebuilding existing material excerpts', async () => {
  const excerpt = vi.fn(() => '章节正文')
  const fragments = Array.from({ length: 100 }, (_, index) => ({ ...record.fragments[0]!, id: String(index), get text() { return excerpt() } }))
  const list = async () => ({ records: [{ ...record, fragments }], diagnostics: [] })
  let progress!: (page: number, total: number) => void
  let finish!: (value: LessonMaterialRecord) => void
  render(<LessonMaterialBrowser {...props()} list={list} importPdf={(_input, options) => {
    progress = options.onProgress
    return new Promise(resolve => { finish = resolve })
  }} />)
  await screen.findByText(record.title)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加材料' })) })
  expect(excerpt).toHaveBeenCalled()
  excerpt.mockClear()
  for (let page = 1; page <= 3; page++) act(() => progress(page, 10))
  expect(screen.getByRole('status')).toHaveTextContent('新讲义.pdf：第 3 / 10 页')
  expect(excerpt.mock.calls.length).toBe(0)
  await act(async () => { finish(record) })
})
