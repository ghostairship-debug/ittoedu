import { describe, expect, it } from 'vitest'
import { mapMarkdownRange } from '../../src/core/tools/ToolTargets'

describe('M10 frozen Markdown targets after independent edits', () => {
  it('keeps an early range through an appended line even when both snapshots end in a newline', () => {
    const source = '# Start\n\nHUMAN segment\n'
    const range = { kind: 'markdown-range' as const, from: source.indexOf('HUMAN'), to: source.indexOf('HUMAN') + 5 }
    expect(mapMarkdownRange(source, `${source}After move manual\n`, range)).toEqual(range)
  })

  it('permits repeated insertions or deletions whose every possible position is after the frozen range', () => {
    const range = { kind: 'markdown-range' as const, from: 0, to: 3 }
    expect(mapMarkdownRange('XYZaaaa', 'XYZaaaaa', range)).toEqual(range)
    expect(mapMarkdownRange('XYZaaaa', 'XYZaaa', range)).toEqual(range)
  })

  it('maps a deletion before the frozen range even when equivalent deletion positions repeat', () => {
    const range = { kind: 'markdown-range' as const, from: 4, to: 7 }
    expect(mapMarkdownRange('aaaaXYZ', 'aaaXYZ', range)).toEqual({ ...range, from: 3, to: 6 })
  })

  it('rejects repeated fragment placements that could shift or overlap a frozen range', () => {
    const range = { kind: 'markdown-range' as const, from: 2, to: 4 }
    expect(() => mapMarkdownRange('abab', 'ababab', range)).toThrow('不唯一')
    expect(() => mapMarkdownRange('ababab', 'abab', range)).toThrow('不唯一')
  })

  it('follows a reordered HTML owner and never transfers the old value to the other row', () => {
    const a = '<li id="a">Morning 24</li>', b = '<li id="b">Evening 12</li>'
    const before = a + b, after = b + a
    const from = before.indexOf('24')
    const range = { kind: 'markdown-range' as const, from, to: from + 2 }
    expect(mapMarkdownRange(before, after, range).from).toBe(after.indexOf('24'))
    expect(() => mapMarkdownRange(before, b.replace('12', '24') + a.replace('24', '28'), range)).toThrow()
  })

  it('does not infer a row identity from a value left behind by a block replacement', () => {
    const before = 'Morning 24\nEvening 12', after = 'Evening 24\nMorning 28'
    const from = before.indexOf('24')
    expect(() => mapMarkdownRange(before, after, { kind: 'markdown-range', from, to: from + 2 })).toThrow()
  })

  it('keeps a conservative conflict for a complex replacement touching the range', () => {
    const range = { kind: 'markdown-range' as const, from: 3, to: 6 }
    expect(() => mapMarkdownRange('abcDEFghi', 'abcDE!Fghi', range)).toThrow('重叠')
  })
})
