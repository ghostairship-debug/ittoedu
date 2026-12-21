import { createElement as h } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { placeQuickBar, rotatedBoundingBox, unionBoxes } from '../../src/renderer/editing/quickbar/placeQuickBar'
import { SelectionQuickBar } from '../../src/renderer/editing/quickbar/SelectionQuickBar'

it('keeps the selected object toolbar in the canvas when panning past either vertical edge', () => {
  const bounds = { left: 300, right: 1260, top: 120, bottom: 820 }
  const bar = { width: 320, height: 34 }
  const place = (top: number) => placeQuickBar({ left: 450, top, width: 240, height: 80 }, bounds, bar, 8, 34)
  expect(place(-40)).toEqual({ left: 450, top: bounds.top + 8, placement: 'below' })
  expect(place(950)).toEqual({ left: 450, top: bounds.bottom - 8 - bar.height, placement: 'above' })
})

it('keeps the design toolbar above equivalent layer bounds at the exact fit threshold', () => {
  const landscape = { left: 100, top: 52, width: 400, height: 80 }
  const portrait = { left: 260, top: -108, width: 80, height: 400 }
  const view = { left: 0, top: 0, right: 1040, bottom: 640 }
  for (const rotation of [0, 180, -90, 270]) {
    const layer = rotation % 180 ? portrait : landscape
    const anchor = unionBoxes([rotatedBoundingBox({ ...layer, rotation })])!
    expect(placeQuickBar(anchor, view, { width: 320, height: 36 })).toEqual({ left: 100, top: 8, placement: 'above' })
  }
})

it('repositions the mounted toolbar when a rotation handle moves below the selected object', async () => {
  try {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(34)
    const canvas = (angle: number) => {
      const anchor = { left: 100, top: 10, width: 200, height: 100,
        rotationHandles: [{ left: 196, top: angle === 180 ? 134 : -22, width: 8, height: 8 }] }
      return h(SelectionQuickBar, {
        anchor, bounds: { left: 0, top: 0, right: 800, bottom: 500 },
        label: '选中对象快捷工具', aboveOffset: 34, children: h('button', null, '调整'),
      })
    }
    const ui = render(canvas(0))
    const bar = (await screen.findByRole('toolbar', { name: '选中对象快捷工具' })).parentElement!
    expect(bar.style.top).toBe('118px')
    ui.rerender(canvas(180))
    expect(bar.style.top).toBe('150px')
  } finally { cleanup(); vi.restoreAllMocks() }
})

it('only moves a flipped bar for a handle in its path, falling back inside if needed', () => {
  const anchor = { left: 100, top: 10, width: 600, height: 100, rotationHandles: [{ left: 396, top: 134, width: 8, height: 8 }] }
  const bounds = { left: 0, right: 800, top: 0, bottom: 180 }
  expect(placeQuickBar(anchor, bounds, { width: 200, height: 34 }, 8, 34)).toMatchObject({ top: 118, placement: 'below' })
  expect(placeQuickBar(anchor, bounds, { width: 320, height: 34 }, 8, 34)).toMatchObject({ top: 18, placement: 'inside' })
})
