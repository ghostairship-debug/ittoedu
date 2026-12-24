// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { styleDifferences } from '../../src/renderer/glx/GlxDemonstration'

it('quotes just the selected style even if a new span shifts subsequent declarations and siblings', () => {
  const before = '<h1 style="font-size:63px">示例<span style="color:red">说明</span></h1><p style="font-size:37px">下文</p>'
  const example = { before, path: 'intro.html', pageId: 'p1' }
  expect(styleDifferences({ ...example, after: before.replace('示例', '<span style="font-size: 61px">示例</span>') }))
    .toEqual([expect.stringMatching(/span.*font-size.*未指定 → 61px/)])
  expect(styleDifferences({ ...example, after: before.replace('63px', '106px') }))
    .toEqual([expect.stringMatching(/h1.*font-size.*63px → 106px/)])
})
