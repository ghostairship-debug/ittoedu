import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FitRow } from '@/renderer/ui/FitRow'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('fits the toolbar to its local host and enables scrolling only below the readable scale', () => {
  let available = 900, intrinsic = 1000, resize = () => {}
  const observe = vi.fn()
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => available)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => intrinsic)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe = observe
    disconnect() {}
  })
  vi.useFakeTimers()
  try {
    render(<FitRow outerClassName="shell" className="tools" role="toolbar"><button>插入</button></FitRow>)
    const row = screen.getByRole('toolbar'), host = row.parentElement!
    expect(row).toHaveClass('tools')
    expect(host).toHaveClass('shell')
    expect(observe).toHaveBeenCalledWith(host)
    expect(observe).toHaveBeenCalledWith(row, { box: 'border-box' })
    expect(row.style.zoom).toBe('0.9')
    expect(host).not.toHaveAttribute('data-scroll')

    available = 700
    resize(); vi.advanceTimersToNextFrame()
    expect(row.style.zoom).toBe('0.78')
    expect(host).toHaveAttribute('data-scroll')

    intrinsic = 600
    resize(); vi.advanceTimersToNextFrame()
    expect(row.style.zoom).toBe('1')
    expect(row.style.minWidth).toBe('100%')
    expect(host).not.toHaveAttribute('data-scroll')
  } finally { vi.useRealTimers() }
})

it('keeps controls accessible without layout measurements or ResizeObserver', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  render(<FitRow role="toolbar" aria-label="绘图"><button>插入图片</button></FitRow>)
  expect(screen.getByRole('toolbar', { name: '绘图' })).toContainElement(screen.getByRole('button'))
})
