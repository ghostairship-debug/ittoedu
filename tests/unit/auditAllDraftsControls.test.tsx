// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BufferedInput, FontFamilyPicker, PropertyDraftBoundary, PropertyDraftFieldBoundary, RangeField,
  discardPropertiesDrafts, flushPropertiesDrafts, hasPropertiesDrafts, preservePropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'
import { ColorInput } from '../../src/renderer/ui/ColorInput'

const key = (documentId = 'A') => JSON.stringify([documentId, 'epoch', 'surface', null, ['instance']])
const boundary = (children: React.ReactNode, documentId = 'A') => <PropertyDraftBoundary bindingKey={key(documentId)} onStale={() => {}}>{children}</PropertyDraftBoundary>
afterEach(() => { cleanup(); for (const id of ['A', 'B']) discardPropertiesDrafts(id) })

it('CA300 keeps the original raw input when a different document mounts the same value', async () => {
  const first = vi.fn(), second = vi.fn()
  const ui = (doc: string, commit: typeof first) => boundary(<BufferedInput label="字体名称" value="serif" onCommit={commit} />, doc)
  const { rerender } = render(ui('A', first))
  const field = screen.getByLabelText('字体名称')
  fireEvent.change(field, { target: { value: 'A 的字体稿' } })
  expect(hasPropertiesDrafts('A')).toBe(true)
  rerender(ui('B', second)); fireEvent.blur(field)
  await act(async () => { expect(await flushPropertiesDrafts('A')).toBe(true) })
  expect(preservePropertiesDrafts('A')).toEqual([expect.objectContaining({ raw: 'A 的字体稿' })])
  const nextField = screen.getByLabelText('字体名称')
  expect(nextField).not.toBe(field)
  expect(nextField).not.toHaveValue('A 的字体稿')
  expect(second).not.toHaveBeenCalled(); expect(first).not.toHaveBeenCalled()
  fireEvent.change(nextField, { target: { value: 'B 的字体稿' } })
  await act(async () => { expect(await flushPropertiesDrafts('B')).toBe(true) })
  expect(second).toHaveBeenCalledTimes(1); expect(first).not.toHaveBeenCalled()
  rerender(ui('A', first))
  expect(screen.getByLabelText('字体名称')).toHaveValue('A 的字体稿')
})

it('CA342 keeps the slider input and refuses a new writer after the same field changes externally', async () => {
  const first = vi.fn(), latest = vi.fn()
  const ui = (value: number, writer: typeof first) => boundary(<RangeField label="透明度" value={value} min={0} max={100} onChange={writer} />)
  const { rerender } = render(ui(0, first)); const slider = screen.getByLabelText('透明度')
  fireEvent.pointerDown(slider); fireEvent.change(slider, { target: { value: '60' } })
  rerender(ui(80, latest)); expect(slider).toHaveAttribute('aria-invalid', 'true')
  fireEvent.pointerUp(slider)
  await act(async () => { expect(await flushPropertiesDrafts('A')).toBe(false) })
  expect(slider).toHaveValue('60'); expect(latest).not.toHaveBeenCalled()
})

it('CA240 recovers only the retired area draft and never consumes another mounted field', async () => {
  const a = vi.fn(), b = vi.fn()
  const ui = () => boundary(<>{[['a', 10, a], ['b', 20, b]].map(([id, value, onChange]) =>
    <PropertyDraftFieldBoundary fieldKey={['safeArea', String(id)]} key={String(id)}><RangeField label="左侧位置" value={value as number} min={0} max={100} onChange={onChange as typeof a} /></PropertyDraftFieldBoundary>)}</>)
  const first = render(ui()); fireEvent.change(screen.getAllByLabelText('左侧位置')[0]!, { target: { value: '40' } }); first.unmount()
  render(ui()); const fields = screen.getAllByLabelText('左侧位置')
  expect(fields[0]).toHaveValue('40'); expect(fields[1]).toHaveValue('20')
  await act(async () => { expect(await flushPropertiesDrafts('A')).toBe(true) })
  expect(a).toHaveBeenCalledExactlyOnceWith(40); expect(b).not.toHaveBeenCalled()
})

it('CA346 a literal dotted key stays distinct from a nested field after reordering', async () => {
  const commit = vi.fn()
  const fields = [['a.b'], ['a', 'b']]
  const ui = (values: string[][]) => boundary(<>{values.map(key =>
    <PropertyDraftFieldBoundary key={JSON.stringify(key)} fieldKey={key}>
      <BufferedInput label={key.join(' · ')} value="same" onCommit={value => commit(key, value)} />
    </PropertyDraftFieldBoundary>)}</>)
  const first = render(ui(fields))
  fireEvent.change(screen.getByLabelText('a.b'), { target: { value: 'literal-draft' } })
  first.unmount()
  render(ui([...fields].reverse()))
  expect(screen.getByLabelText('a · b')).toHaveValue('same')
  expect(screen.getByLabelText('a.b')).toHaveValue('literal-draft')
  await act(async () => { expect(await flushPropertiesDrafts('A')).toBe(true) })
  expect(commit).toHaveBeenCalledExactlyOnceWith(['a.b'], 'literal-draft')
})
it('CA099 flushes focused font and color inputs, and preserves both when their ACK is rejected', async () => {
  const font = vi.fn(async () => { throw new Error('font rejected') }), color = vi.fn(async () => { throw new Error('color rejected') })
  render(boundary(<><FontFamilyPicker value="serif" onCommit={font} /><ColorInput id="ink" label="墨色" value="#000000" onChange={color} /></>))
  fireEvent.change(screen.getByLabelText('字体'), { target: { value: 'Teacher Font' } })
  fireEvent.change(screen.getByLabelText('墨色'), { target: { value: '#22c55e' } })
  expect(preservePropertiesDrafts('A').map(draft => draft.raw)).toEqual(expect.arrayContaining(['Teacher Font', '#22c55e']))
  await act(async () => { expect(await flushPropertiesDrafts('A')).toBe(false) })
  expect(font).toHaveBeenCalledExactlyOnceWith('Teacher Font'); expect(color).toHaveBeenCalledExactlyOnceWith('#22c55e')
  expect(screen.getByLabelText('字体')).toHaveValue('Teacher Font'); expect(screen.getByLabelText('墨色')).toHaveValue('#22c55e')
  expect(hasPropertiesDrafts('A')).toBe(true)
})
