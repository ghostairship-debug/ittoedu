// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useGlxInspectorLayout } from '../../src/renderer/glx/useGlxInspectorLayout'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('responds to workspace width and keeps the dock preference independent of the overlay', () => {
  vi.stubGlobal('innerWidth', 1440)
  const host = document.createElement('div')
  let width = 1100
  Object.defineProperty(host, 'clientWidth', { get: () => width })
  let measure!: () => void
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(update: () => void) { measure = update }
    observe(element: Element) { expect(element).toBe(host) }
    disconnect = disconnect
  })
  const root = { current: host }
  const { result, rerender, unmount } = renderHook(ready => useGlxInspectorLayout(root, ready), { initialProps: false })
  const resize = (next: number) => act(() => { width = next; measure() })
  rerender(true)
  expect(result.current.inspector).toBe(true)
  resize(607)
  expect(result.current.inspector).toBe(false)
  resize(0)
  expect(result.current.compact).toBe(true)
  resize(1100)
  expect(result.current.inspector).toBe(true)
  act(() => result.current.setInspector(false))
  resize(607)
  act(() => result.current.setInspector(true))
  expect(result.current.inspector).toBe(true)
  resize(1100)
  expect(result.current.inspector).toBe(false)
  unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})
