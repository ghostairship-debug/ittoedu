import { expect, it } from 'vitest'
import { programOffsets, removeProgramOffset } from '../../src/renderer/documents/programOffsets'
import type { ComponentAuthorRecord } from '../../src/shared/contracts/component-platform/runtime'

it('can return one axis to the web layout without losing other canvas edits', () => {
  const east: ComponentAuthorRecord = {
    kind: 'text', binding: { kind: 'dom', baseline: '东门', path: [{ tag: 'button', index: 0 }] },
    overrides: { text: '东入口', style: { color: 'red' },
      geometry: { textBlock: true, translateX: 2, fractionX: .29, translateY: 16, width: 70 } },
  }
  const west: ComponentAuthorRecord = {
    kind: 'text', binding: { kind: 'dom', baseline: '西门', path: [{ tag: 'button', index: 1 }] },
    overrides: { geometry: { control: true, fractionX: -.12 } },
  }
  const next = removeProgramOffset({ east, west }, 'east', 'X')
  expect(next.east.overrides).toEqual({ text: '东入口', style: { color: 'red' },
    geometry: { textBlock: true, translateY: 16, width: 70 } })
  expect(next.west).toBe(west)
  expect(east.overrides.geometry?.fractionX).toBe(.29)
  expect(programOffsets(next).map(o => [o.label, o.axis])).toEqual([['东入口', 'Y'], ['西门', 'X']])
  expect(removeProgramOffset(next, 'west', 'X')).toEqual({ east: next.east })
})
