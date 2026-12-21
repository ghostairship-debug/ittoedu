// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { BufferedInput, PropertyDraftBoundary, RangeField, discardPropertiesDrafts, flushPropertiesDrafts,
  preservePropertiesDrafts, restorePropertiesDrafts, subscribePropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'
import { ColorInput } from '../../src/renderer/ui/ColorInput'

const binding = (documentId: string) => JSON.stringify([documentId, 'epoch', 'slide', null, ['shape'], false])
afterEach(() => { cleanup(); discardPropertiesDrafts('closed-a'); discardPropertiesDrafts('active-b'); discardPropertiesDrafts('retained') })

it('refreshes the retained input count when the changed value removes its own search result before acknowledgement', async () => {
  let finish!: () => void
  const ack = new Promise<void>(resolve => { finish = resolve })
  let count = 0
  const unsubscribe = subscribePropertiesDrafts(() => { count = preservePropertiesDrafts('retained').length })
  function SearchResult() {
    const [matched, setMatched] = useState(true)
    return matched && <PropertyDraftBoundary bindingKey={binding('retained')} onStale={() => {}}>
      <BufferedInput label="数量" value={17} type="number" onCommit={() => { setMatched(false); return ack }} />
    </PropertyDraftBoundary>
  }
  try {
    render(<SearchResult />)
    const field = screen.getByLabelText('数量')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '18' } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    expect(screen.queryByLabelText('数量')).toBeNull()
    expect(count).toBe(1)
    await act(async () => { finish(); await ack })
    expect(preservePropertiesDrafts('retained')).toEqual([])
    expect(count).toBe(0)
  } finally { unsubscribe() }
})

it('keeps unmounted recovered input without blocking a different current property', async () => {
  const record = { bindingKey: binding('retained'), label: 'X', kind: 'number' as const, raw: '-', baseline: '35', composing: false }
  restorePropertiesDrafts('retained', [record])
  const commit = vi.fn()
  render(<PropertyDraftBoundary bindingKey={binding('retained')} onStale={() => {}}>
    <BufferedInput label="名称" value="旧名" onCommit={commit}/>
  </PropertyDraftBoundary>)
  fireEvent.focus(screen.getByLabelText('名称'))
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新名' } })
  await act(async () => expect(await flushPropertiesDrafts('retained')).toBe(true))
  expect(commit).toHaveBeenCalledExactlyOnceWith('新名')
  expect(preservePropertiesDrafts('retained')).toEqual([record])
})

it('registers a reused text control after closing its previous document before switching to the next', async () => {
  const commitA = vi.fn(), commitB = vi.fn()
  const view = (documentId: string, onCommit: (value: string) => void) =>
    <PropertyDraftBoundary bindingKey={binding(documentId)} onStale={() => {}}>
      <BufferedInput label="名称" value={documentId} onCommit={onCommit}/>
    </PropertyDraftBoundary>
  const mounted = render(view('closed-a', commitA))
  discardPropertiesDrafts('closed-a')
  mounted.rerender(view('active-b', commitB))
  fireEvent.focus(screen.getByLabelText('名称'))
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'B的新名称' } })
  expect(preservePropertiesDrafts('active-b')).toEqual([expect.objectContaining({ raw: 'B的新名称' })])
  await act(async () => expect(await flushPropertiesDrafts('active-b')).toBe(true))
  expect(commitB).toHaveBeenCalledExactlyOnceWith('B的新名称')
  expect(commitA).not.toHaveBeenCalled()
})

it('retains an incomplete active value for document preservation while explicit apply remains incomplete', async () => {
  const commit = vi.fn()
  render(<PropertyDraftBoundary bindingKey={binding('active-b')} onStale={() => {}}>
    <BufferedInput label="X" value={35} type="number" onCommit={commit}/>
  </PropertyDraftBoundary>)
  fireEvent.focus(screen.getByLabelText('X'))
  fireEvent.change(screen.getByLabelText('X'), { target: { value: '1e' } })
  await act(async () => {
    expect(await flushPropertiesDrafts('active-b')).toBe(false)
    expect(await flushPropertiesDrafts('active-b', 'preserve')).toBe(true)
  })
  expect(preservePropertiesDrafts('active-b')).toEqual([expect.objectContaining({ raw: '1e', baseline: '35' })])
  expect(commit).not.toHaveBeenCalled()
  fireEvent.compositionStart(screen.getByLabelText('X'))
  await act(async () => expect(await flushPropertiesDrafts('active-b', 'preserve')).toBe(false))
})

it('preserves a mounted recovered IME draft without pretending it is a live browser composition', async () => {
  const commit = vi.fn()
  render(<PropertyDraftBoundary bindingKey={binding('active-b')} onStale={() => {}}>
    <BufferedInput label="名称" value="before" onCommit={commit}/>
  </PropertyDraftBoundary>)
  await act(async () => restorePropertiesDrafts('active-b', [{ bindingKey: binding('active-b'), label: '名称', kind: 'text', raw: '恢复候选', baseline: 'before', composing: true }]))
  await act(async () => {
    expect(await flushPropertiesDrafts('active-b')).toBe(false)
    expect(await flushPropertiesDrafts('active-b', 'preserve')).toBe(true)
  })
  expect(preservePropertiesDrafts('active-b')).toEqual([expect.objectContaining({ raw: '恢复候选', composing: true })])
  expect(commit).not.toHaveBeenCalled()
})

it.each(['range', 'color'] as const)('%s queries its exact failed operation before cancelling and retains unknown raw input', async kind => {
  let outcome: 'pending' | 'ready' = 'pending'
  const resolve = vi.fn(async () => outcome)
  const failed = Object.assign(new Error('回执尚未确认'), { operationId: `${kind}-operation`, resolveInput: resolve })
  const commit = vi.fn(async () => { throw failed })
  const field = kind === 'range' ? <RangeField label="透明度" value={10} min={0} max={100} onChange={commit}/>
    : <ColorInput id="ink" label="墨色" value="#000000" onChange={commit}/>
  render(<PropertyDraftBoundary bindingKey={binding('active-b')} onStale={() => {}}>{field}</PropertyDraftBoundary>)
  const label = kind === 'range' ? '透明度' : '墨色'
  const next = kind === 'range' ? '60' : '#22c55e'
  const initial = kind === 'range' ? '10' : '#000000'
  const input = screen.getByLabelText(label)
  fireEvent.focus(input); fireEvent.change(input, { target: { value: next } })
  await act(async () => expect(await flushPropertiesDrafts('active-b')).toBe(false))
  expect(resolve).toHaveBeenCalledExactlyOnceWith('cancel')
  expect(preservePropertiesDrafts('active-b')).toEqual([expect.objectContaining({ raw: next })])
  await act(async () => fireEvent.keyDown(input, { key: 'Escape' }))
  expect((input as HTMLInputElement).value).toBe(next)
  expect(commit).toHaveBeenCalledTimes(1)
  outcome = 'ready'
  await act(async () => fireEvent.keyDown(input, { key: 'Escape' }))
  expect((input as HTMLInputElement).value).toBe(initial)
  expect(preservePropertiesDrafts('active-b')).toEqual([])
  expect(commit).toHaveBeenCalledTimes(1)
})

it('automatically acknowledges a lost field ACK once the original operation is confirmed applied', async () => {
  const resolve = vi.fn(async () => 'applied' as const)
  const failed = Object.assign(new Error('回执暂时中断'), { operationId: 'already-applied', resolveInput: resolve })
  const commit = vi.fn()
  function Field() {
    const [value, setValue] = useState('before')
    return <PropertyDraftBoundary bindingKey={binding('active-b')} onStale={() => {}}>
      <BufferedInput label="名称" value={value} onCommit={async next => { commit(next); setValue(next); throw failed }}/>
    </PropertyDraftBoundary>
  }
  render(<Field/>)
  fireEvent.focus(screen.getByLabelText('名称'))
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'after' } })
  await act(async () => expect(await flushPropertiesDrafts('active-b')).toBe(true))
  expect(screen.getByLabelText('名称')).toHaveValue('after')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(preservePropertiesDrafts('active-b')).toEqual([])
  expect(commit).toHaveBeenCalledExactlyOnceWith('after')
})

it('parks a dirty property when its target changes and restores it without blocking the next target', async () => {
  const commitA = vi.fn(), commitB = vi.fn()
  const view = (id: string, onCommit: (value: string) => void) => <PropertyDraftBoundary bindingKey={binding(id)} onStale={() => {}}>
    <BufferedInput label="名称" value={id} onCommit={onCommit}/>
  </PropertyDraftBoundary>
  const ui = render(view('closed-a', commitA))
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'A raw' } })
  ui.rerender(view('active-b', commitB))
  expect(screen.getByLabelText('名称')).toHaveValue('active-b')
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'B raw' } })
  await act(async () => expect(await flushPropertiesDrafts('active-b')).toBe(true))
  expect(commitB).toHaveBeenCalledExactlyOnceWith('B raw')
  expect(commitA).not.toHaveBeenCalled()
  ui.rerender(view('closed-a', commitA))
  expect(screen.getByLabelText('名称')).toHaveValue('A raw')
})

it('keeps a real IME input DOM through target handoff and releases it after compositionend', async () => {
  const commitA = vi.fn(), commitB = vi.fn()
  const view = (id: string, onCommit: (value: string) => void) => <PropertyDraftBoundary bindingKey={binding(id)} onStale={() => {}}>
    <BufferedInput label="名称" value={id} onCommit={onCommit}/>
  </PropertyDraftBoundary>
  const ui = render(view('closed-a', commitA)), input = screen.getByLabelText('名称')
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '中文候选' } })
  ui.rerender(view('active-b', commitB))
  expect(screen.getByLabelText('名称')).toBe(input)
  await act(async () => fireEvent.compositionEnd(input, { target: { value: '中文完成' } }))
  await waitFor(() => expect(screen.getByLabelText('名称')).not.toBe(input))
  expect(screen.getByLabelText('名称')).toHaveValue('active-b')
  expect(preservePropertiesDrafts('closed-a')).toEqual([expect.objectContaining({ raw: '中文完成', composing: false })])
  expect(commitA).not.toHaveBeenCalled(); expect(commitB).not.toHaveBeenCalled()
})

it('parks an admitted ACK instead of freezing another document and preserves its late rejection', async () => {
  let reject!: (error: unknown) => void
  const pending = new Promise<void>((_, fail) => { reject = fail })
  const commitA = vi.fn(() => pending), commitB = vi.fn()
  const view = (id: string, onCommit: (value: string) => void | Promise<void>) => <PropertyDraftBoundary bindingKey={binding(id)} onStale={() => {}}>
    <BufferedInput label="名称" value={id} onCommit={onCommit}/>
  </PropertyDraftBoundary>
  const ui = render(view('closed-a', commitA))
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'A pending' } })
  let flush!: Promise<boolean>
  act(() => { flush = flushPropertiesDrafts('closed-a') })
  ui.rerender(view('active-b', commitB))
  expect(screen.getByLabelText('名称')).toHaveValue('active-b')
  await act(async () => { reject(new Error('A refused')); expect(await flush).toBe(false) })
  expect(screen.getByLabelText('名称')).toHaveValue('active-b')
  expect(preservePropertiesDrafts('closed-a')).toEqual([expect.objectContaining({ raw: 'A pending' })])
})
