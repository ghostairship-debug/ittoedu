import { DOMParser } from '@xmldom/xmldom'
import { expect, it } from 'vitest'
import { dataSvgAuthor } from '../../src/main/workbench/delegation/dataSvg'

const rows = [{ x: 4, name: '甲' }, { x: 30, name: '乙 ]]> & {{x}}' }]
const { assemble } = dataSvgAuthor('排版', rows)
const frame = (body: string) => '<svg xmlns="http://www.w3.org/2000/svg">' + body + '</svg>'
const unit = '<g data-repeat="1 0 42"><text>{{name}}</text></g>'

it('places the row origin and inserts editable label data once, including literal delimiters', async () => {
  const { content } = await assemble(frame('<defs><linearGradient id="ink"/></defs>'
    + '<g data-repeat="1 0 42" transform="translate({{x}} 0)" fill="url(#ink)">'
    + '<rect height="1" width="{{x}}"/><text><![CDATA[{{name}}]]></text></g>'))
  const svg = new DOMParser().parseFromString(content, 'image/svg+xml')
  expect(Array.from(svg.getElementsByTagName('text'), e => e.textContent)).toEqual(rows.map(r => r.name))
  expect(Array.from(svg.getElementsByTagName('rect'), e => e.getAttribute('width'))).toEqual(['4', '30'])
  expect(content).toContain('translate(0 42) translate(30 0)')
})

it('does not duplicate a static sample or leave an unresolved field on the canvas', async () => {
  await expect(assemble(frame(unit.replace('{{name}}', '甲')))).rejects.toThrow('缺少原表字段')
  await expect(assemble(frame(unit.replace('{{name}}', '{{other}}')))).rejects.toThrow('没有字段')
  await expect(assemble(frame('<text>{{name}}</text>' + unit))).rejects.toThrow('重复条目内')
})

it('uses the non-zero step for a single axis regardless of whether the author counted rows or columns', async () => {
  const column = await assemble(frame(unit.replace('1 0 42', '2 0 42')))
  expect(column.content).toContain('translate(0 42)')
  const row = await assemble(frame(unit.replace('1 0 42', '1 75 0')))
  expect(row.content).toContain('translate(75 0)')
  await expect(assemble(frame(unit.replace('1 0 42', '1 0 0')))).rejects.toThrow('间距')
})

it('rejects linked stylesheets and URLs, and keeps row values out of active contexts', async () => {
  for (const tag of ['<style>@import "https://example.invalid/v.css";</style>',
    '<rect fill="url(https://example.invalid/a.svg#paint)"/>', '<use href="{{name}}"/>', '<g onclick="go()"/>']) {
    await expect(assemble(frame(tag + unit))).rejects.toThrow('静态矢量')
  }
})
