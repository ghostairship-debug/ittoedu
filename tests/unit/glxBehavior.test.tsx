import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { glxBehaviorAt, glxBehaviorOutlets } from '../../src/renderer/glx/glxBehavior'
import { GlxBehaviorEditor, type GlxBehaviorHandle } from '../../src/renderer/glx/GlxBehaviorEditor'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'

const path = [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'img', index: 0 }]
  .map(step => ({ ...step, id: '', className: '' }))
const hit: EditorHit = { type: 'glx.edit.hit', request: 2, path, box: path, imageIndex: 0,
  display: 'block', translate: '', inverse: [1, 0, 0, 1], rect: { x: 0, y: 0, width: 60, height: 60 } }
const inspect = (html: string) => glxBehaviorAt(html, hit)!
const image = '<img src="card.png" alt="详情">'
const pages = [{ id: 'a', title: '封面' }, { id: 'b', title: '详情' }]

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps one target on the enclosing button and edits the same CSS after hand editing and remount', () => {
  const source = `<head><style>.other{animation:old 0.45s}</style></head><body><button data-jump="a">${image}</button></body>`
  const linked = inspect(source).fixed!.write('b')
  const result = inspect(linked).add!()
  expect(result.match(/data-jump=/g)).toHaveLength(1)
  expect(result).toContain(image)
  const hand = result.replace('pulseAction1 0.45s', 'pulseAction1 0.9s')
  const card = render(<GlxBehaviorEditor source={hand} hit={hit} pages={pages} pageId="a" onSource={() => {}} />)
  expect(card.getByLabelText('强调时长（秒）')).toHaveValue('0.9')
  const changed = inspect(hand).emphasis!.duration!.write(0.75)
  expect(changed).toContain('.other{animation:old 0.45s}')
  expect(changed).toContain('pulseAction1 0.75s')
  expect(inspect(changed).emphasis!.remove!()).toBe(linked)
  const dynamic = changed.replace('0.75s', 'var(--speed)')
  expect(inspect(dynamic).emphasis!.duration).toBeUndefined()
  expect(inspect(dynamic).fixed!.write('c')).toContain('var(--speed)')
  const script = changed.replace('window.reader.go(this.dataset.jump)', 'window.reader.go(destinationFromForm())')
  expect(inspect(script).fixed).toBeUndefined()
  expect(inspect(script).emphasis!.duration!.write(1.25)).toContain('window.reader.go(destinationFromForm())')
})

it('flushes focused timing input before save and shares one receipt with simultaneous blur and close', async () => {
  const ref = createRef<GlxBehaviorHandle>(), dirty = vi.fn()
  let release!: () => void
  const save = vi.fn((_source: string) => new Promise<void>(resolve => { release = resolve }))
  function Host() {
    const [source, setSource] = useState(() => inspect(image).add!())
    return <GlxBehaviorEditor source={source} hit={hit} pages={pages} pageId="a" ref={ref}
      onDirtyChange={dirty} onSource={async next => { await save(next); setSource(next) }} />
  }
  const card = render(<Host />)
  const input = card.getByLabelText('强调时长（秒）')
  input.focus()
  fireEvent.change(input, { target: { value: '1.25' } })
  expect(input).toHaveFocus()
  expect(dirty).toHaveBeenLastCalledWith(true)
  await act(async () => {
    const flush = ref.current!.flush()
    await Promise.resolve()
    expect(save).toHaveBeenCalledWith(expect.stringContaining('pulseAction1 1.25s'))
    expect(input).toHaveFocus()
    fireEvent.blur(input)
    expect(ref.current!.flush()).toBe(flush)
    expect(dirty).toHaveBeenLastCalledWith(true)
    release()
    expect(await flush).toBe(true)
  })
  expect(save).toHaveBeenCalledTimes(1)
  expect(dirty.mock.calls).toEqual([[true], [false]])
  expect(input).toHaveValue('1.25')
})

it('retains composition, partial values and rejected writes until explicit correction or cancellation', async () => {
  const ref = createRef<GlxBehaviorHandle>(), dirty = vi.fn(), save = vi.fn().mockRejectedValueOnce(new Error('写入未确认'))
  const card = render(<GlxBehaviorEditor source={inspect(image).add!()} hit={hit} pages={pages} pageId="a"
    ref={ref} onDirtyChange={dirty} onSource={save} />)
  const input = card.getByLabelText('强调时长（秒）')
  const blocked = () => act(async () => { expect(await ref.current!.flush()).toBe(false) })
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '1.2' } })
  await blocked()
  expect(input).toHaveValue('1.2')
  fireEvent.compositionEnd(input)
  fireEvent.change(input, { target: { value: '1.' } })
  fireEvent.blur(input)
  await blocked()
  expect(input).toHaveValue('1.')
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '1.02' } })
  await blocked()
  await blocked()
  expect(save).toHaveBeenCalledTimes(1)
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(card.getByRole('alert')).toHaveTextContent('写入未确认')
  expect(input).toHaveValue('1.02')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).toHaveValue('0.45')
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(await ref.current!.flush()).toBe(true)
})

it('keeps the timing draft visible if another revision invalidates the pick', async () => {
  const ref = createRef<GlxBehaviorHandle>(), save = vi.fn()
  const props = { ref, pages, pageId: 'a', onSource: save }
  const card = render(<GlxBehaviorEditor {...props} source={inspect(image).add!()} hit={hit} />)
  fireEvent.change(card.getByLabelText('强调时长（秒）'), { target: { value: '1.6' } })
  card.rerender(<GlxBehaviorEditor {...props} source={image} />)
  await act(async () => { expect(await ref.current!.flush()).toBe(false) })
  expect(save).not.toHaveBeenCalled()
  expect(card.getByLabelText('强调时长（秒）')).toHaveValue('1.6')
  fireEvent.keyDown(card.getByLabelText('强调时长（秒）'), { key: 'Escape' })
  expect(card.queryByLabelText('强调时长（秒）')).toBeNull()
})

it('leaves custom navigation and unknown handlers alone, and recognizes a stable outlet without selecting an image', async () => {
  const custom = `<a href="report.html">${image}</a>`
  expect(inspect(custom).fixed).toBeUndefined()
  const button = `<button id="go">${image}</button><script>
    const control = document.getElementById('go')
    control.addEventListener('click', () => window.reader.outlet('open'))
  </script>`
  expect(inspect(button).fixed).toBeUndefined()
  expect(glxBehaviorOutlets(button)).toEqual(['open'])
  expect(inspect(`<button onclick="vote(); window.reader.go('a')">${image}</button>`).add).toBeUndefined()
  const source = `<button onclick="window.reader.outlet('open')">${image}</button><script>
    // window.reader.outlet('not-a-link')
    function nested(window) { window.reader.outlet("unrelated") }
    window.reader.outlet(name)
  </script>`
  expect(glxBehaviorOutlets(source)).toEqual(['open'])
  expect(inspect(source).fixed).toBeUndefined()
  expect(glxBehaviorOutlets(inspect(source).add!())).toEqual(['open'])
  const onSource = vi.fn(), onOutlet = vi.fn()
  const card = render(<GlxBehaviorEditor source={source} pages={pages} pageId="a" onSource={onSource} onOutlet={onOutlet}/>)
  fireEvent.click(card.getByRole('button', { name: '互动出口' }))
  await fireEvent.change(card.getByLabelText('出口 open 跳转到'), { target: { value: 'b' } })
  expect(onOutlet).toHaveBeenCalledWith('open', 'b')
  expect(onSource).not.toHaveBeenCalled()
})

it('executes only the selected CSS completion, cancels on exit and falls through when motion is absent', async () => {
  const linked = inspect(image).fixed!.write('b')
  const source = inspect(linked).add!()
  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = source
  const el = root.querySelector('img')!
  const go = vi.fn()
  vi.stubGlobal('reader', { go })
  const click = () => {
    const event = new MouseEvent('click', { cancelable: true })
    new Function('event', el.getAttribute('onclick')!).call(el, event)
    expect(event.defaultPrevented).toBe(true)
  }
  const begin = () => {
    let end!: () => void, cancel!: () => void
    const finished = new Promise<void>((resolve, reject) => { end = resolve; cancel = reject })
    el.getAnimations = () => [{ animationName: 'unrelated', finished: Promise.resolve() },
      { animationName: 'pulseAction1', finished, cancel }] as unknown as Animation[]
    click()
    return end
  }
  const wait = () => new Promise(resolve => setTimeout(resolve, 0))
  try {
    const end = begin()
    click()
    await wait()
    expect(go).not.toHaveBeenCalled()
    end()
    await wait()
    expect(go).toHaveBeenCalledExactlyOnceWith('b')
    begin()
    window.dispatchEvent(new Event('glx.pagehide'))
    await wait()
    const old = begin()
    el.dataset.jump = 'c'
    old()
    await wait()
    expect(go).toHaveBeenCalledTimes(1)
    el.getAnimations = () => []
    click()
    expect(go).toHaveBeenLastCalledWith('c')
  } finally { root.remove() }
})

