import { expect, it } from 'vitest'
import { sourceExcerpt } from '../../src/main/workbench/execution/sourceExcerpt'

it('samples long exported literals without requiring a missing component or matching props', () => {
  const data = Array.from({ length: 50 }, (_, i) => ({ label: 'example-' + i, change: i === 18 ? -1 : i, active: i !== 21 }))
  const source = 'export const values = ' + JSON.stringify(data) + '\nexport const mode = 2'
  const result = sourceExcerpt('data.ts', source)
  expect(result).toContain('不能据此统计')
  expect(result).toContain('export const mode = 2')
  for (const i of [0, 1, 18, 21, 49]) expect(result).toContain(JSON.stringify(data[i]))
  expect(result).not.toContain(JSON.stringify(data[36]))
  for (const text of [source.replace('example-36"', 'example-36" + suffix'), source + '{'])
    expect(sourceExcerpt('data.ts', text)).toBe(text)
})
