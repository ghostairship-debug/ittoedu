// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { analyzeSharedPages } from '../../src/renderer/editing/pageAnalysis'
import { glxSharedPageSource, useGlxPageIndex } from '../../src/renderer/glx/glxSharedPageSource'

vi.mock('../../src/renderer/editing/pageAnalysis', () => ({ analyzeSharedPages: vi.fn() }))
afterEach(() => { vi.unstubAllGlobals() })

it('页栏与缩略图共用一次分析，换稿后丢弃晚到的旧结果', async () => {
  vi.stubGlobal('Worker', class {})
  const jobs: Array<(name: string) => void> = []
  const inspect = vi.mocked(analyzeSharedPages).mockImplementation(() => new Promise(resolve => {
    jobs.push(title => resolve({ kind:'program', pages:[{ id:'a', title }], fixed:[] }))
  }))
  const path = 'main.html'
  const old = { [path]: '旧稿' }, current = { [path]: '现稿' }
  const { result, rerender, unmount } = renderHook(files =>
    [useGlxPageIndex(files, path), useGlxPageIndex(files, path)], { initialProps: old })
  expect(result.current).toEqual([false, false])
  expect(inspect).toHaveBeenCalledTimes(1)
  rerender(current)
  expect(inspect.mock.calls[0][1]?.aborted).toBe(true)
  expect(inspect).toHaveBeenCalledTimes(2)
  await act(async () => { jobs[1]('现稿') })
  expect(result.current).toEqual([true, true])
  await act(async () => { jobs[0]('旧稿') })
  expect(glxSharedPageSource(current, path)?.pages[0].title).toBe('现稿')
  // Layout changes publish a new file table with the same program.
  rerender({ ...current })
  expect(result.current).toEqual([true, true])
  expect(inspect).toHaveBeenCalledTimes(2)
  unmount()
})
