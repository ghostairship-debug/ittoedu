import { expect, it } from 'vitest'
import { svgPathPoints } from '../../src/shared/html/svgPathPoints'

const coords = (d: string) => svgPathPoints(d).map(({ x, y }) => [x, y])

it('moves a quadratic handle without changing the road, junction or second subpath around it', () => {
  const road = 'M-10 322Q72 345 145 304Q245 295 321 346Q380 381 443 346Q533 295 615 304Q698 344 770 322M380 360V441'
  const points = svgPathPoints(road)
  expect(points).toHaveLength(13)
  expect(points[5]).toMatchObject({
    kind: 'control', x: 380, y: 381, anchors: [{ x: 321, y: 346 }, { x: 443, y: 346 }],
  })
  expect(points[5].move(380, 310)).toBe(road.replace('380 381', '380 310'))
  expect(points[5].move(.1, 3.71)).toBe(road.replace('380 381', '0.1 3.71'))
  expect(points[5].move(380, 381)).toBe(road)
  expect(points[12].move(450, 468)).toBe(road.replace('V441', 'V468'))
})

it('links cubic controls to their own endpoints and preserves shorthand, repeats and compact signs', () => {
  const d = 'm.5.5 c10-2 3,4 5,6 7 8 9 10 11 12 S40 42 44 46 T50 57'
  const points = svgPathPoints(d)
  expect(points[1]).toMatchObject({ x: 10.5, y: -1.5, anchors: [{ x: .5, y: .5 }] })
  expect(points[2].anchors).toEqual([{ x: 5.5, y: 6.5 }])
  expect(points[1].move(10.5, 3.5)).toBe(d.replace('10-2', '10 3'))
  expect(points[5].move(1.5, 8.5)).toBe(d.replace('9 10', '-4 2'))
  expect(points[7].anchors).toEqual([{ x: 44, y: 46 }])
  expect(points[7].move(40, 41)).toBe(d.replace('40 42', '40 41'))
  expect(points[0].move(2, .5)).toBe('m2 .5 c8.5-2 1.5,4 3.5,6 7 8 9 10 11 12 S40 42 44 46 T50 57')
})

it('keeps relative coordinates local through axis segments, close, implicit lines and a new relative move', () => {
  const d = 'M10 20 h5 v9 q2-2 8 9 z m5 5,10 10 H50 V60'
  const points = svgPathPoints(d)
  expect(points[0].move(12, 18)).toBe('M12 18 h3 v11 q2-2 8 9 z m3 7,10 10 H50 V60')
  expect(points[1].move(17, 100)).toBe('M10 20 h7 v9 q0-2 6 9 z m5 5,10 10 H50 V60')
  expect(points[3].move(13, 31)).toBe(d.replace('q2-2', 'q-2 2'))
  expect(coords(d).slice(-4)).toEqual([[15, 25], [25, 35], [50, 35], [50, 60]])
})

it('reads tightly packed arc flags as flags and keeps authored spelling outside the edit', () => {
  const d = 'M+1e1,0.0\na20 20 0 0115-3 Q.4.8 2.0,+2'
  const points = svgPathPoints(d)
  expect(coords(d)).toEqual([[10, 0], [25, -3], [.4, .8], [2, 2]])
  expect(points[2].move(6, .8)).toBe(d.replace('Q.4.8', 'Q6 .8'))
  expect(points[1].move(26, 7)).toBe(d.replace('15-3', '16 7'))
})

it('does not repair malformed paths to create a drag target', () => {
  for (const d of ['', 'L2 3', 'M0 0 Z 1 2', 'M1,,2', 'M1 0Q1 2 3', 'M0 0a1 2 3 2 1 5 3', 'M0 0 X2', 'M1e999 0']) {
    expect(svgPathPoints(d), d).toEqual([])
  }
  expect(svgPathPoints('M1 2')[0].move(NaN, 4)).toBe('M1 2')
})
