import { expect, it } from 'vitest'
import { matchHtmlTextPatch, matchTextPatch, matchTextPatches } from '../../src/main/workbench/execution/textPatchMatch'

it('maps LF request offsets back to exact CRLF source offsets and preserves BOM and outside mixed endings', () => {
  const source = '\uFEFF前\r\n目标甲\r\n目标乙\r\n尾\n'
  const match = matchTextPatch(source, '目标甲\n目标乙', '新甲\n新乙\n增补')
  const next = source.slice(0, match.from) + match.text + source.slice(match.to)
  expect(next).toBe('\uFEFF前\r\n新甲\r\n新乙\r\n增补\r\n尾\n')
  expect(source.slice(match.from, match.to)).toBe('目标甲\r\n目标乙')
})
it('uses unique exact matches before newline equivalence and refuses ambiguous equivalent matches', () => {
  const exact = matchTextPatch('甲\r\n乙/甲\n乙', '甲\n乙', 'A\nB')
  expect(exact).toEqual({ from: 5, to: 8, text: 'A\nB', equivalent: false })
  expect(() => matchTextPatch('甲\r\n乙/甲\r\n乙', '甲\n乙', 'X')).toThrow('匹配多处')
  expect(() => matchTextPatch('甲 乙', '甲乙', 'X')).toThrow('不存在')
})
it('never widens a supplied range and preserves intended exact replacement bytes', () => {
  expect(matchTextPatch('x甲\r\n乙z', '甲\n乙', '新甲\n新乙', { from: 1, to: 5 }))
    .toMatchObject({ from: 1, to: 5, text: '新甲\r\n新乙', equivalent: true })
  expect(() => matchTextPatch('x甲\r\n乙z', '甲\n乙', 'X', { from: 0, to: 5 })).toThrow(/range \[0, 5\).*oldText 不符/)
  expect(matchTextPatch('甲\r\n乙', '甲\r\n乙', '新甲\n新乙').text).toBe('新甲\n新乙')
})

it('rejects the whole group at the supplied offset even when oldText occurs elsewhere', () => {
  const source = '甲'.repeat(30) + '小满必须在这里。给小满的速查单'
  const edits = [{ oldText: '小满', newText: '阿满', range: { from: 33, to: 35 } },
    { oldText: '给小满的速查单', newText: '给阿满的速查单' }]
  expect(() => matchTextPatches(source, { edits, expectedVersion: 'v1' }, false))
    .toThrow(/第 1 处.*整组未提交.*range \[33, 35\).*oldText 不符.*UTF-16/)
})

it('keeps raw ranges explicit and never patches a hidden copy or jumps across the playback wrapper', () => {
  const block = '<script id="cw-html-authoring-records" type="application/json">{"version":1,"records":{}}</script>'
  const raw = '前' + block + '甲\r\n乙'
  expect(matchHtmlTextPatch(raw, raw, '整稿')).toMatchObject({ from: 0, to: raw.length, text: '整稿' })
  expect(matchHtmlTextPatch(raw, raw.replace('\r\n', '\n'), '新\n稿')).toMatchObject({ from: 0, to: raw.length, text: '新\r\n稿' })
  expect(() => matchHtmlTextPatch(raw, block + '甲', '局部')).toThrow('不存在')
  expect(matchHtmlTextPatch(raw, '甲\n乙', '新')).toMatchObject({ from: 1 + block.length, to: raw.length })
  expect(() => matchHtmlTextPatch(raw, 'version', 'v')).toThrow('不存在')
  expect(() => matchHtmlTextPatch(raw, '前甲', '新')).toThrow('跨过')
  expect(() => matchHtmlTextPatch(raw + '甲', '甲', '新')).toThrow('多处')
  expect(() => matchHtmlTextPatch(raw, '甲', '新', { from: 1, to: 2 })).toThrow(/range \[1, 2\).*oldText 不符/)
  const from = raw.indexOf('甲')
  expect(matchHtmlTextPatch(raw + '甲', '甲', '新', { from, to: from + 1 })).toMatchObject({ from, to: from + 1 })
})
