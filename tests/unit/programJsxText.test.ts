import { expect, it } from 'vitest'
import { writeProgramValue } from '../../src/shared/html/programDataRows'
import { programJsxCandidates, programJsxValues } from '../../src/core/course/programJsxText'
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

it('follows the visible expression to its imported member instead of the first equal number', () => {
  const json = '{\r\n  "sea": 12, "bay": 12\r\n}'
  const files = [
    { path: 'other.json', source: '{"bay":12}' },
    { path: 'data/site.json', source: json },
    { path: 'parts/Shift.tsx', source:
      'import n from "../data/site.json"; export const Shift = () => <p>外 {n.sea} 内 {n.bay} 件</p>' },
  ]
  const hits = programJsxValues(files, 'p', '12', { before: ' 内 ', after: ' 件' })
  expect(hits).toHaveLength(1)
  const hit = hits[0]!
  expect(hit).toMatchObject({ file: { path: 'data/site.json', text: json }, label: 'n.bay', value: 12, via: 'parts/Shift.tsx' })
  expect(writeProgramValue(hit.file.text, hit, 10)).toBe('{\r\n  "sea": 12, "bay": 10\r\n}')
  expect(programJsxValues(files, 'p', '12').map(h => h.label)).toEqual(['n.sea', 'n.bay'])
  expect(programJsxValues(files, 'p', '10')).toEqual([])
})

it('offers a named constant but never follows a shadow, calculated value or duplicate key', () => {
  const data = { path: 'data.ts', source: 'export const names = { label: "A" } as const' }
  const from = (source: string, file = data) => programJsxValues([file,
    { path: 'Card.jsx', source: 'import {names as n} from "./data.ts";' + source }], 'span', 'A')
  const [hit] = from('export const Card = () => <span>{n.label}</span>')
  expect(hit?.file.path).toBe(data.path)
  expect(hit && writeProgramValue(hit.file.text, hit, 'C')).toBe(data.source.replace('"A"', '"C"'))
  expect(from('function Card(n){return <span>{n.label}</span>}')).toEqual([])
  expect(from('let label = <span>{n.label.trim()}</span>')).toEqual([])
  expect(from('let label = <span>{n.label}</span>', { ...data, source: 'export const names = { label: "A", label: "A" }' })).toEqual([])
})
