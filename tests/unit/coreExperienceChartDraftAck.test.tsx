// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlTableChart } from '../../src/renderer/documentFiles/html/HtmlTableChart'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentOperationResult } from '../../src/shared/workbench/document'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { documentHostAPI } from '../helpers/documentHostAPI'

it('preserves a pending chart draft after a rejected submission and applies it once on explicit retry', async () => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    onTestFinished(() => { Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal') })
  }
  const root = await mkdtemp(join(tmpdir(), 'chart-draft-ack-'))
  const host = new DocumentHostService(root)
  const api = documentHostAPI(host)
  const source = '<!doctype html><html><body><h1>成绩</h1></body></html>'
  const committed = await api.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, 'chart.html')
  const { documentId } = committed
  const unregister = workbenchSelection.register(documentId, () => api.read(documentId))
  try {
    let resolveAck!: (result: DocumentOperationResult) => void
    const ack = new Promise<DocumentOperationResult>(resolve => { resolveAck = resolve })
    let resume!: () => void
    const retry = new Promise<void>(resolve => { resume = resolve })
    const dispatch = vi.fn(api.dispatch).mockImplementationOnce(() => ack).mockImplementationOnce(async operation => {
      await retry
      return api.dispatch(operation)
    })
    const onInserted = vi.fn()
    render(<HtmlTableChart analysis={new HtmlSourceAnalysis(source)} committed={committed} documents={{ ...api, dispatch }} onInserted={onInserted} />)
    fireEvent.click(screen.getByRole('button', { name: '表格作图' }))
    const dialog = screen.getByRole('dialog', { name: '表格作图' })
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '粘贴表格选区' })
    const draft = '分类\t系列一\n甲\t42\n乙\t35'
    fireEvent.change(input, { target: { value: '分类\t系列一\t系列二\n甲\t42\t19' } })
    const valueColumn = screen.getByRole('combobox', { name: '数值列' })
    fireEvent.change(valueColumn, { target: { value: '2' } })
    fireEvent.change(input, { target: { value: draft } })
    expect(valueColumn).toHaveValue('1')
    const controls = [input, screen.getByRole('checkbox', { name: '首行是表头' }),
      ...['分类列', '数值列', '重点读数'].map(name => screen.getByRole('combobox', { name }))]
    const apply = screen.getByRole('button', { name: '插入图表和读数' })
    fireEvent.click(apply)
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
    const { operationId } = dispatch.mock.calls[0]![0]
    expect(apply).toBeDisabled()
    for (const control of controls) expect(control).toBeDisabled()
    expect(screen.getByRole('button', { name: '关闭作图' })).toBeDisabled()
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue(draft)
    expect(await api.read(documentId)).toEqual(committed)

    await act(async () => {
      resolveAck({ status: 'failed', documentId, operationId, code: 'chart-refused', message: '图表正式提交被拒绝', applied: false })
      await ack
    })
    expect(screen.getByRole('alert')).toHaveTextContent('图表正式提交被拒绝')
    expect(onInserted).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: '粘贴表格选区' })).toBe(input)
    expect(input).toHaveValue(draft)
    expect(apply).toBeEnabled()
    for (const control of controls) expect(control).toBeEnabled()
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(await api.read(documentId)).toEqual(committed)

    fireEvent.click(apply)
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2))
    await userEvent.type(input, '0')
    const lastVisibleValue = input.value.split('\t').at(-1)
    resume()
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(dispatch.mock.calls[1]![0].operationId).not.toBe(operationId)
    const applied = await api.read(documentId)
    expect(applied).toMatchObject({ revision: committed.revision + 1, undoDepth: 1 })
    if (applied.model.kind !== 'text') throw new Error('Expected an HTML source document')
    const html = new DOMParser().parseFromString(applied.model.source, 'text/html')
    expect(html.querySelectorAll('figure')).toHaveLength(1)
    expect(onInserted).toHaveBeenCalledExactlyOnceWith({ revision: applied.revision, from: applied.model.source.indexOf('<figure') })
    expect(html.querySelector('figcaption strong')?.textContent).toBe('系列一')
    expect(html.querySelector('tbody tr:last-child td:last-child')?.textContent).toBe(lastVisibleValue)
    expect(Array.from(html.querySelectorAll('tbody td'), cell => cell.textContent)).toEqual(['甲', '42', '乙', '35'])
  } finally {
    cleanup()
    unregister()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  }
})
