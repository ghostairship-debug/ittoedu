import { describe, expect, it, vi } from 'vitest'
import { parse } from 'parse5'
import { htmlDocumentKind } from '../../src/shared/html/documentKind'

vi.mock('parse5', async importOriginal => {
  const original = await importOriginal<typeof import('parse5')>()
  return { ...original, parse: vi.fn(original.parse) }
})

describe('authored HTML document kind', () => {
  it('reads a standard doctype before a large embedded media payload without building a tree', () => {
    vi.mocked(parse).mockClear()
    const source = ' \r\n<!DoCtYpE\tHTML ><script type="application/json">"' + 'A'.repeat(8 * 1024 * 1024) + '"</script>'
    expect(htmlDocumentKind(source)).toBe('document')
    expect(parse).not.toHaveBeenCalled()
  })

  it.each([
    '<!-- archive --><!doctype html><p>Opening</p>',
    '<HTML lang="zh-CN"><body>Opening</body></HTML>',
    '<p>Opening</p><!-- <!doctype html> -->',
    '<script>const example = "<!doctype html>"</script>',
    '\u00a0<!doctype html><p>Opening</p>',
    '<!doctype HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"><body>Opening</body>',
  ])('keeps tree-based classification for %s', source => {
    expect(htmlDocumentKind(source)).toBe(htmlDocumentKind(parse(source, { sourceCodeLocationInfo: true })))
  })
})
