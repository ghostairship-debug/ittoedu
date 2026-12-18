import { expect, it } from 'vitest'
import { programJsxCandidates } from '../../src/renderer/documents/programJsxText'
import { replaceJsxText } from '../../src/renderer/documentFiles/html/HtmlJsxTextEditor'

it('offers matching JSX children without rewriting other tags, conditions or duplicate labels', () => {
  const source = [
    'const title = "到场须知"',
    'const view = <><p>到场须知</p><button title="到场须知">到场须知</button>',
    '<button>{open ? "收起" : "到场须知"}</button><button>{title}</button></>',
  ].join('\r\n')
  const hits = programJsxCandidates([{ path: 'Guide.tsx', source }], 'button', '到场须知')
  expect(hits.map(hit => [hit.line, source.slice(hit.from, hit.to)])).toEqual([[2, '到场须知'], [3, '"到场须知"']])
  expect(replaceJsxText(hits[1]!, '进校指引')).toBe(source.replace(': "到场须知"', ': "进校指引"'))
  expect(replaceJsxText(hits[0]!, '{东门}')).toContain('>{"{东门}"}</button>')
})
