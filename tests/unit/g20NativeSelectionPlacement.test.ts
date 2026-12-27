import { expect, it } from 'vitest'
import { placeQuickBar, rotatedBoundingBox, unionBoxes } from '../../src/renderer/editing/quickbar/placeQuickBar'

const canvas = { left: 300, top: 120, right: 1260, bottom: 820 }
const bar = { width: 320, height: 34 }

function expectInsideCanvas(position: ReturnType<typeof placeQuickBar>, size = bar) {
  expect(position.left).toBeGreaterThanOrEqual(canvas.left)
  expect(position.top).toBeGreaterThanOrEqual(canvas.top)
  expect(position.left + size.width).toBeLessThanOrEqual(canvas.right)
  expect(position.top + size.height).toBeLessThanOrEqual(canvas.bottom)
}

it('places the bar beside actual text and clears an adjacent line within its height', () => {
  const current = { left: 360, top: 141, width: 150, height: 17 }
  const next = { left: 360, top: 164, width: 255, height: 17 }
  const anchor = { ...current, width: 820, textRows: [current, next] }
  const position = placeQuickBar(anchor, canvas, bar)
  expect(position).toEqual({ left: 623, top: 132.5, placement: 'beside' })
  expectInsideCanvas(position)
})

it('uses space beside a Word heading when only its top padding has scrolled out of view', () => {
  const bounds = { left: 409, top: 170, right: 1278, bottom: 753 }
  const heading = { left: 537, top: 175, width: 223, height: 29 }
  const firstLine = { left: 537, top: 224, width: 588, height: 21 }
  const anchor = { left: 531, top: 152, width: 614, height: 59, textRows: [heading, firstLine] }
  const position = placeQuickBar(anchor, bounds, { width: 235, height: 34 })
  expect(position).toEqual({ left: 768, top: 178, placement: 'beside' })
})

it('does not use the next paragraph as a side anchor after the heading itself scrolls away', () => {
  const heading = { left: 360, top: 90, width: 190, height: 29 }
  const next = { left: 360, top: 140, width: 130, height: 20 }
  const anchor = { left: 354, top: 67, width: 614, height: 59, textRows: [heading, next] }
  expect(placeQuickBar(anchor, canvas, bar).placement).toBe('below')
})

it('keeps the vertical fallback when there is no room at the end of a text line', () => {
  const text = { left: 320, top: 132, width: 682, height: 20 }
  const anchor = { ...text, width: 75, textRows: [text] }
  const position = placeQuickBar(anchor, canvas, bar)
  expect(position).toEqual({ left: 320, top: 160, placement: 'below' })
  expectInsideCanvas(position)
})

it('M21 puts the quick bar above the selection, left-aligned, like the text editing toolbar', () => {
  const anchor = { left: 500, top: 400, width: 200, height: 100 }
  const position = placeQuickBar(anchor, canvas, bar)
  expect(position).toEqual({ left: 500, top: 400 - 8 - 34, placement: 'above' })
  expect(position.top + bar.height).toBeLessThanOrEqual(anchor.top)
})

it('keeps a second row accessible when only the outer margin is tight', () => {
  const anchor = { left: 500, top: canvas.top + 47, width: 200, height: 60 }
  const position = placeQuickBar(anchor, canvas, bar)
  expectInsideCanvas(position)
  expect(position.top + bar.height).toBe(anchor.top - 8)
})

it('M21 flips below a selection at the top edge without covering it', () => {
  const anchor = { left: 500, top: 130, width: 200, height: 100 }
  const position = placeQuickBar(anchor, canvas, bar)
  expect(position.placement).toBe('below')
  expect(position.top).toBeGreaterThanOrEqual(anchor.top + anchor.height)
  expectInsideCanvas(position)
})

it('M21 pins inside the top of a selection taller than the view, still inside the canvas', () => {
  const position = placeQuickBar({ left: 320, top: 100, width: 600, height: 900 }, canvas, bar)
  expect(position.placement).toBe('inside')
  expectInsideCanvas(position)
})

it('M21 clamps a selection near the right edge so the whole bar stays visible', () => {
  const position = placeQuickBar({ left: 1200, top: 500, width: 50, height: 50 }, canvas, bar)
  expect(position.left + bar.width).toBeLessThanOrEqual(canvas.right - 8)
  expectInsideCanvas(position)
})

it('M21 anchors rotated and multiple objects by their visible union', () => {
  const rotated = rotatedBoundingBox({ left: 0, top: 0, width: 100, height: 20, rotation: 90 })
  expect(rotated.width).toBeCloseTo(20)
  expect(rotated.height).toBeCloseTo(100)
  expect(rotated.left).toBeCloseTo(40)
  expect(rotated.top).toBeCloseTo(-40)
  expect(unionBoxes([{ left: 10, top: 20, width: 30, height: 40 }, { left: 100, top: 5, width: 10, height: 10 }]))
    .toEqual({ left: 10, top: 5, width: 100, height: 55 })
  expect(unionBoxes([])).toBeNull()
})

it('M21 keeps the bar clear of a rotation handle drawn above a canvas selection', () => {
  const anchor = { left: 500, top: 400, width: 200, height: 100 }
  const position = placeQuickBar(anchor, canvas, bar, 8, 34)
  expect(position).toMatchObject({ placement: 'above', top: 400 - 34 - 34 })
  expect(placeQuickBar({ ...anchor, top: 150 }, canvas, bar, 8, 34).placement).toBe('below')
})
