import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlJsonDataEditor } from '../../src/renderer/documentFiles/html/HtmlJsonDataEditor'
import { inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'

afterEach(cleanup)

it('keeps large inline media out of a scoped text edit and distinguishes repeated values by their paths', () => {
  const object = { title: 'Example', rows: [{ text: 'Same' }, { text: 'Same' }], media: 'a'.repeat(240_000) }
  const data = inspectHtmlSource('<script type="application/json">' + JSON.stringify(object) + '</script>').data[0]!
  const apply = vi.fn()
  render(<HtmlJsonDataEditor data={data} editable apply={apply} onIssue={vi.fn()} />)
  expect(screen.queryByLabelText('HTML 程序 JSON 数据')).toBeNull()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Same' } })
  fireEvent.change(screen.getByLabelText('JSON 字段'), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('JSON 字段值'), { target: { value: '001' } })
  fireEvent.click(screen.getByText('应用数据'))
  expect(apply).toHaveBeenCalledWith({ type: 'data', target: data.address, path: ['rows', 1, 'text'], value: '001' })
})

it('keeps whole JSON editing for small documents and preserves the draft after a syntax error', () => {
  const data = inspectHtmlSource('<script type="application/json">{"value":2}</script>').data[0]!
  const apply = vi.fn(), issue = vi.fn()
  render(<HtmlJsonDataEditor data={data} editable apply={apply} onIssue={issue} />)
  const field = screen.getByLabelText('HTML 程序 JSON 数据')
  fireEvent.change(field, { target: { value: '{"value":' } })
  fireEvent.click(screen.getByText('应用数据'))
  expect(apply).not.toHaveBeenCalled()
  expect(issue).toHaveBeenCalledWith(expect.stringContaining('JSON'))
  expect((field as HTMLTextAreaElement).value).toBe('{"value":')
  fireEvent.change(field, { target: { value: '{"value":22}' } })
  fireEvent.click(screen.getByText('应用数据'))
  expect(apply).toHaveBeenCalledWith({ type: 'data', target: data.address, path: [], value: { value: 22 } })
})
