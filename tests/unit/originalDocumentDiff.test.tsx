import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OriginalDocumentDiff } from '../../src/renderer/lessonWorkspace/view/OriginalDocumentDiff'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const copies = { version: 'chosen', current: Uint8Array.of(41), incoming: Uint8Array.of(45) }

it('shows the current cells then the candidate and highlights changed Word text without rereading a path', async () => {
  const workspaceFiles = vi.fn()
  vi.stubGlobal('desktopAPI', {
    workspaceFiles,
    embeddedWorkbook: async ({ bytes }: { bytes: Uint8Array }) => ({
      snapshot: { inspection: { sheets: [{ name: '报名', cells: [{ cell: 'B2', value: bytes[0] }] }] } },
    }),
    embeddedOffice: async ({ bytes }: { bytes: Uint8Array }) => ({
      fieldInfo: { paragraphs: [{ id: 'p1', label: '第 1 段', text: '报名 ' + bytes[0] + ' 人' }] },
    }),
  })
  const { rerender } = render(<OriginalDocumentDiff comparison={{ ...copies, format: 'xlsx', path: '报名.xlsx' }} />)
  const cells = within(await screen.findByRole('table', { name: '单元格变化' }))
  expect(cells.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['单元格', '工程当前稿', '所选来源'])
  expect(cells.getByRole('rowheader')).toHaveTextContent('报名!B2')
  expect(cells.getAllByRole('cell').map(item => item.textContent)).toEqual(['41', '45'])
  rerender(<OriginalDocumentDiff comparison={{ ...copies, format: 'docx', path: '通知.docx' }} />)
  const paragraphs = within(await screen.findByRole('table', { name: '文字变化' }))
  expect(paragraphs.getAllByRole('cell').map(item => item.querySelector('mark')?.textContent)).toEqual(['1', '5'])
  expect(screen.queryByText('报名!B2')).toBeNull()
  expect(workspaceFiles).not.toHaveBeenCalled()
})

it('distinguishes unchanged slide text from unchanged layout', async () => {
  vi.stubGlobal('desktopAPI', { embeddedOffice: async () => ({ fieldInfo: { paragraphs: [] } }) })
  render(<OriginalDocumentDiff comparison={{ ...copies, format: 'pptx', path: '班会.pptx' }} />)
  expect(await screen.findByText(/未发现文字变化.*仅比较幻灯片文字.*不含版式/)).toBeVisible()
})

it('aligns matching design layers without a desktop bridge', async () => {
  const board = newDesign(), layer = newLayer('text', { name: '标题' })
  const pack = (text: string) => new TextEncoder().encode(JSON.stringify({
    format: 'guoling.design', version: 1, board: { ...board, layers: [{ ...layer, text }] }, assets: [],
  }))
  render(<OriginalDocumentDiff comparison={{ format: 'design.json', version: 'art', path: '海报.design.json',
    current: pack('春游报名'), incoming: pack('春游成行') }} />)
  const table = within(await screen.findByRole('table', { name: '图层变化' }))
  expect(table.getByRole('rowheader')).toHaveTextContent(/标题.*图层文字/)
  expect(table.getAllByRole('cell').map(item => item.textContent)).toEqual(['春游报名', '春游成行'])
})
