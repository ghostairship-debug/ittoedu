// @vitest-environment node
import { expect, it } from 'vitest'
import { editorText, reconcileEditorText } from '../../src/renderer/documentFiles/plainTextSourceMapping'

it.each([
  ['甲\r\n乙\n丙', '首\n乙\n尾', '首\r\n乙\n尾'],
  ['开头\n甲\r乙\r\n丙\n丁\r结尾', '开头\n第一行\n乙\n丙\n🐬\n结尾', '开头\n第一行\r乙\r\n丙\n🐬\r结尾'],
  ['甲\r乙\n丙\r\n丁', '首\n\n丙\n尾', '首\r\n\n丙\r\n尾'],
])('preserves the individual endings in %j across edits on separate lines', (source, input, expected) => {
  const result = reconcileEditorText(source, input)
  expect(result).toBe(expected)
  expect(editorText(result)).toBe(input)
})

it('keeps the existing local separator choice when the line count changes', () => {
  expect(reconcileEditorText('甲\r\n乙\n丙', '首\n新行\n乙\n尾')).toBe('首\r\n新行\r\n乙\r\n尾')
  expect(reconcileEditorText('甲\n乙\r\n丙\r丁', '首\n乙\n尾')).toBe('首\n乙\n尾')
})
