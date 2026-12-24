import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { glxBehaviorAt, glxBehaviorOutlets } from '../../src/renderer/glx/glxBehavior'
import { GlxBehaviorEditor, type GlxBehaviorHandle } from '../../src/renderer/glx/GlxBehaviorEditor'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { glxEditorBridgeScript } from '../../src/shared/html/v2/glxEditorBridge'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
import { parseProject } from '../../src/core/v2/guolingProject'
import { GlxPlacementBehavior } from '../../src/renderer/glx/GlxPlacementBehavior'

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
  const override = changed.replace('ease-in-out;', 'ease-in-out; animation-duration: 950ms;')
  expect(inspect(override).emphasis!.duration!.seconds).toBe(.95)
  const retimed = inspect(override).emphasis!.duration!.write(.5)
  expect(retimed).toContain('animation-duration: 500ms')
  expect(glxMotionTracks(retimed)[0].duration).toBe(.5)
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

it('overlays, appends and replaces native keyframes without replacing the existing navigation or timing input', async () => {
  const original = inspect(image).fixed!.write('b')
  let latest = inspect(original).add!()
  const click = (html: string) => new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('onclick')
  const before = click(latest)
  function Host() {
    const [source, write] = useState(latest)
    return <GlxBehaviorEditor mode="animation" source={source} hit={hit} pages={pages} pageId="a"
      onSource={next => { latest = next; write(next) }} />
  }
  const card = render(<Host />)
  const apply = async (name: string) => {
    await act(async () => { fireEvent.click(card.getByRole('button', { name })) })
  }
  await apply('叠加')
  expect(inspect(latest).emphasis?.steps).toEqual([['强调', '浮起']])
  expect(latest).toContain('50% { scale: 1.06; translate: 0 -10px; }')
  await apply('追加')
  expect(inspect(latest).emphasis?.steps).toEqual([['强调', '浮起'], ['轻摆']])
  expect(card.getByLabelText('动画总时长（秒）')).toHaveValue('0.9')
  await apply('替换')
  expect(inspect(latest).emphasis?.steps).toEqual([['强调', '浮起'], ['强调']])
  expect(click(latest)).toBe(before)
  const edited = inspect(latest).emphasis!.duration!.write(.8)
  expect(inspect(edited).emphasis!.duration!.seconds).toBe(.8)
  expect(inspect(edited).fixed!.pageId).toBe('b')
  expect(inspect(edited).emphasis!.remove!()).toBe(original)
  const custom = edited.replace('0 -10px', 'var(--distance)')
  expect(inspect(custom).emphasis!.edit).toBeUndefined()
  expect(inspect(custom).emphasis!.duration!.write(.6)).toContain('var(--distance)')
})

it('previews only the picked element inside its frame, leaving the click, draft and source alone', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const win = frame.contentWindow! as Window & typeof globalThis
  const html = inspect(inspect(image).fixed!.write('b')).add!()
  win.document.body.innerHTML = html
  const el = win.document.querySelector('img')!
  el.setAttribute('data-guoling-source-image', '0')
  const authored = el.outerHTML, cancel = vi.fn(), animate = vi.fn(() => ({ cancel } as unknown as Animation))
  el.animate = animate
  const click = vi.fn(), write = vi.fn()
  el.addEventListener('click', click)
  const notify = vi.spyOn(win.parent, 'postMessage').mockImplementation(data => {
    window.dispatchEvent(new MessageEvent('message', { source: win, data }))
  })
  try {
    win.eval(glxEditorBridgeScript(html))
    vi.spyOn(win, 'postMessage').mockImplementation(data => {
      win.dispatchEvent(new win.MessageEvent('message', { source: win.parent, data }))
    })
    const card = render(<GlxBehaviorEditor mode="animation" source={html} hit={hit} pages={pages} pageId="a"
      onSource={write} getFrame={() => frame} />)
    const input = card.getByLabelText('强调时长（秒）')
    fireEvent.change(input, { target: { value: '0.8' } })
    const preview = card.getByRole('button', { name: '试一次' })
    fireEvent.click(preview)
    expect(animate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ scale: '1.06' })]), { duration: 800 })
    fireEvent.click(preview)
    expect(cancel).toHaveBeenCalledOnce()
    expect(click).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(el.outerHTML).toBe(authored)
    expect(input).toHaveValue('0.8')
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'glx.edit.motionResult', ok: true }), '*')
  } finally {
    notify.mockRestore()
    frame.remove()
  }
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

it('combines entry, emphasis and exit, hiding the object on actual completion only', async () => {
  const entered = inspect(image).add!('淡入')
  const middle = inspect(entered).emphasis!.edit!('追加', '强调', 0)
  const exit = inspect(middle).emphasis!.edit!('追加', '淡出', 1)
  expect(inspect(exit).emphasis?.steps).toEqual([['淡入'], ['强调'], ['淡出']])
  expect(glxMotionTracks(exit, hit)[0]).toMatchObject({ fill: 'forwards', duration: 1.35 })
  expect(inspect(exit).emphasis!.remove!()).toBe(image)
  expect(() => inspect(exit).emphasis!.edit!('追加', '浮起', 2)).toThrow('淡出')

  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = exit
  const el = root.querySelector('img')!
  let end!: () => void
  const finished = new Promise<void>(resolve => { end = resolve })
  el.getAnimations = () => [{ animationName: 'pulseAction1', finished, effect: { getTiming: () => ({ fill: 'forwards' }) } }] as unknown as Animation[]
  try {
    new Function('event', el.getAttribute('onclick')!).call(el, new MouseEvent('click'))
    expect(el.hidden).toBe(false)
    el.style.visibility = 'hidden'
    end()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(el.hidden).toBe(true)
    expect(el.classList.contains('pulseAction1')).toBe(false)
  } finally { root.remove() }
})

it('brushes edited CSS rhythm across selections without carrying over a destination', async () => {
  const initial = inspect(inspect(image).fixed!.write('b')).add!('浮起')
  const [track] = glxMotionTracks(initial, hit)
  const source = track.write({ duration: .8, delay: .2, iterations: 2, direction: 'alternate' })
  const onSource = vi.fn()
  const props = { hit, pages, pageId: 'a', onSource, mode: 'animation' as const }
  const card = render(<div className="glx-workspace"><GlxBehaviorEditor key="first" {...props} source={source} /></div>)
  fireEvent.click(card.getByRole('button', { name: '复制动画' }))
  const target = `<button onclick="window.reader.outlet('details')">${image}</button>`
  card.rerender(<div className="glx-workspace"><GlxBehaviorEditor key="next" {...props} source={target}/></div>)
  await act(async () => { fireEvent.click(card.getByRole('button', { name: '应用动画刷' })) })
  const applied = onSource.mock.calls[0][0] as string
  expect(inspect(applied).outlet).toBe('details')
  expect(applied).not.toContain('data-jump=')
  expect(glxMotionTracks(applied)[0]).toMatchObject({ duration: .8, delay: .2, iterations: 2, direction: 'alternate' })
})

it('saves the focused gesture through the behavior host and keeps one owner for a click', async () => {
  const ref = createRef<GlxBehaviorHandle>(), onDirtyChange = vi.fn(), onSource = vi.fn()
  const card = render(<GlxBehaviorEditor ref={ref} source={image} hit={hit} pages={pages} pageId="a"
    onDirtyChange={onDirtyChange} onSource={onSource}/>)
  fireEvent.click(card.getByRole('button', { name: '手势与条件' }))
  fireEvent.change(card.getByLabelText('添加触发'), { target: { value: 'click' } })
  expect(card.getByLabelText('单击跳转到')).toBeDisabled()
  fireEvent.change(card.getByLabelText('目标页'), { target: { value: 'b' } })
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  const source = onSource.mock.calls[0][0] as string
  expect(readGlxGestures(source)[0].branches[0].actions[0]).toMatchObject({ kind: 'page', target: 'b' })
  expect(inspect(source).fixed).toBeUndefined()
  expect(inspect(source).add).toBeUndefined()
  expect(onDirtyChange.mock.calls).toEqual([[true], [false]])
})

it('allows disabled outlets to return to the actual previous page and preserves activation on retarget', async () => {
  const onOutlet = vi.fn()
  const source = `<button onclick="window.reader.outlet('open')">${image}</button>`
  const props = { source, hit, pages, pageId: 'a', onOutlet, onSource: vi.fn() }
  const card = render(<GlxBehaviorEditor {...props} outlets={[{ id:'open', pageId:'b', disabled:true }]} />)
  await act(async () => { fireEvent.change(card.getByLabelText('出口 open 跳转到'), { target: { value: '=back' } }) })
  expect(onOutlet).toHaveBeenCalledWith('open', '', { disabled:true, back:true })
  card.rerender(<GlxBehaviorEditor {...props} outlets={[{ id:'open', back:true, disabled:true }]} />)
  await act(async () => { fireEvent.click(card.getByLabelText('启用出口 open')) })
  expect(onOutlet).toHaveBeenLastCalledWith('open', '', expect.objectContaining({ disabled:false, back:true }))
})

it('从选中对象反查引用它的互动，搜索状态目标并提示同一步的多重去向', () => {
  const source = writeGlxGesture('<body><img id="art" src="card.png"><button id="flip">翻面</button></body>', {
    selector:'#flip', trigger:{kind:'click'}, branches:[{actions:[{kind:'show',target:'#art'},
      {kind:'state',target:'read'},{kind:'page',target:'b'}]}],
  })
  const card = render(<GlxBehaviorEditor source={source} hit={hit} pages={pages} pageId="a" onSource={vi.fn()}
    gestures={{fromFlow:true,states:[{id:'read',pageId:'b',name:'请朗读'}]}} mode="action"/>)
  expect(card.getByText('引用选中对象的互动 · 1')).toBeInTheDocument()
  fireEvent.change(card.getByLabelText('搜索原件互动'),{target:{value:'请朗读'}})
  expect(card.getByText('匹配互动 · 1')).toBeInTheDocument()
  fireEvent.click(card.getByRole('button',{name:/翻面.*3 个动作/}))
  expect(card.getByLabelText('目标状态')).toHaveValue('read')
  expect(card.getByText(/同一步有多个去向/)).toBeInTheDocument()
})

it('opens the selected gesture directly from the flow, without inventing a page click', () => {
  const page = writeGlxGesture('<body><img id="art" src="card.png"></body>', { selector: 'body',
    trigger: { kind: 'swipe', direction: 'left' }, branches: [{ actions: [{ kind: 'page', target: 'b' }] }] })
  const source = writeGlxGesture(page, { selector: '#art', trigger: { kind:'dblclick' },
    branches: [{ actions: [{ kind: 'back' }] }] })
  const props = { pages, pageId:'a', onSource:vi.fn(), gestures:{ fromFlow:true }, mode:'action' as const }
  const card = render(<GlxBehaviorEditor {...props} source={source} hit={hit}/>)
  expect(card.getByLabelText('触发对象')).toHaveValue('#art')
  const box = path.slice(0, 2)
  const body = { ...hit, path:box, box, imageIndex:undefined }
  card.rerender(<GlxBehaviorEditor {...props} source={source} hit={body}/>)
  expect(card.getByLabelText('触发对象')).toHaveValue('body')
  expect(card.getByLabelText('目标页')).toHaveValue('b')
  expect(card.queryByLabelText('单击跳转到')).toBeNull()
  card.rerender(<GlxBehaviorEditor {...props} source={image} hit={body}/>)
  expect(card.queryByLabelText('触发对象')).toBeNull()
  expect(props.onSource).not.toHaveBeenCalled()
})

it('starts staggered paragraphs on real entry, preserving the original click and independent CSS timing', async () => {
  const source = '<body><article data-jump="b"><p>A</p><p>B</p><p>C</p></article></body>'
  const box = [...path.slice(0, 2), { ...path[2], name: 'article' }]
  const selection = { ...hit, path: box, box, imageIndex: undefined }
  const onSource = vi.fn(), onRelocate = vi.fn()
  const card = render(<GlxBehaviorEditor source={source} mode="animation" hit={selection} pages={pages} pageId="a"
    gestures={{ onRelocate }} onSource={onSource}/>)
  fireEvent.click(card.getByText('进入页面 · 对象与段落'))
  fireEvent.change(await card.findByLabelText('入场范围'), { target: { value: 'stagger' } })
  await act(async () => { fireEvent.click(card.getByRole('button', { name: '添加入场' })) })
  expect(onSource).toHaveBeenCalledTimes(1)
  const result = onSource.mock.calls[0][0] as string
  const [rule] = readGlxGestures(result)
  expect(rule.trigger.kind).toBe('enter')
  expect(rule.branches[0].actions.map(a => a.element)).toHaveLength(3)
  const tracks = glxMotionTracks(result)
  expect(tracks.map(t => t.delay)).toEqual([0, .45, .9])
  expect(tracks.every(t => t.fill === 'backwards')).toBe(true)
  const retimed = tracks[1].write({ duration: .75 })
  expect(glxMotionTracks(retimed).map(t => t.duration)).toEqual([.45, .75, .45])
  expect(glxBehaviorAt(retimed, onRelocate.mock.calls[0][0])?.fixed?.pageId).toBe('b')
})

it('applies an entry animation to two chosen targets with one edit, preserving their own business clicks', async () => {
  const source = '<style>.lead{animation:fade .6s ease .15s both}@keyframes fade{from{opacity:0}to{opacity:1}}</style>' +
    '<button class="lead" id="lead">示例</button><button data-jump="b">甲</button><button onclick="window.reader.outlet(\'details\')">乙</button>'
  const box = [...path.slice(0, 2), { name: 'button', id: 'lead', className: 'lead', index: 0 }]
  const onSource = vi.fn()
  const card = render(<div className="glx-workspace"><GlxBehaviorEditor source={source} mode="animation"
    hit={{ ...hit, path: box, box, imageIndex: undefined }} pages={pages} pageId="a" onSource={onSource}/></div>)
  fireEvent.click(card.getByRole('button', { name: '复制动画' }))
  expect((card.getByLabelText('动画刷触发') as HTMLSelectElement).value).toBe('enter')
  fireEvent.click(card.getByRole('button', { name: '批量应用' }))
  for (const name of [/甲/, /乙/]) fireEvent.click(card.getByRole('checkbox', { name }))
  await act(async () => { fireEvent.click(card.getByRole('button', { name: '应用到 2 项' })) })
  expect(onSource).toHaveBeenCalledTimes(1)
  const next = onSource.mock.calls[0][0] as string
  expect(glxMotionTracks(next).map(t => [t.label, t.brushStart, t.duration, t.delay]))
    .toEqual(['示例', '甲', '乙'].map(name => [name, 'enter', .6, .15]))
  expect(next).toContain('data-jump="b"')
  expect(next).toContain("window.reader.outlet('details')")
})

it('uses the original SVG series at one media cue and edits that cue without changing chart data or script', async () => {
  const svg = '<svg aria-label="降水"><g data-series="北部"><rect width="8" height="14"/></g>' +
    '<g aria-label="南部"><rect width="8" height="22"/></g><path d="M0 24 H40"/></svg>'
  const original = '<script>const totals = [14,22]</script>'
  const source = '<body>' + svg + '<audio id="guide" controls></audio>' + original + '</body>'
  const box = [...path.slice(0, 2), { ...path[2], name: 'svg' }]
  const onSource = vi.fn()
  const card = render(<GlxBehaviorEditor source={source} mode="animation" hit={{ ...hit, path: box, box, imageIndex: undefined }}
    pages={pages} pageId="a" onSource={onSource}/>)
  fireEvent.click(card.getByText('入场与媒体同步'))
  fireEvent.change(await card.findByLabelText('入场范围'), { target: { value: 'series' } })
  fireEvent.change(card.getByLabelText('入场时机'), { target: { value: '#guide' } })
  fireEvent.change(card.getByLabelText('同步秒点'), { target: { value: '1.25' } })
  await act(async () => { fireEvent.click(card.getByRole('button', { name: '添加入场' })) })
  const changed = onSource.mock.calls[0][0] as string
  const tracks = glxMotionTracks(changed)
  expect(tracks.map(t => [t.label, t.cue?.seconds, t.delay])).toEqual([['北部', 1.25, 0], ['南部', 1.25, .45]])
  const retimed = tracks[1].cue!.write(3.5)
  expect(glxMotionTracks(retimed)[1].id).toBe(tracks[1].id)
  expect(readGlxGestures(retimed)[0].trigger).toEqual({ kind: 'time', seconds: 3.5 })
  expect(glxMotionTracks(retimed).map(t => t.cue?.seconds)).toEqual([3.5, 3.5])
  expect(retimed).toContain(original)
  expect(retimed).toContain('<rect width="8" height="22"/>')
})

it('retargets one image gesture, picks a live drop and page, and shares one timing value with the track', async () => {
  const initial = parseProject({
    manifest: { schemaVersion: 2, projectId: 'actions', title: '手势', entry: 'index.html' },
    deck: { pages: pages.map(page => ({ ...page, width: 960, height: 540, path: 'index.html' })), toc: [{ pageIds: ['a', 'b'] }] },
    files: { 'index.html': '首页', 'item.svg': '<svg/>' }, bindings: { links: [] },
    canvas: { states: [], cameras: [], blocks: ['item','landing','other'].map((id, i) => ({
      id, pageId: i === 2 ? 'b' : 'a', path:'item.svg', frame: { x: i * 100, y: 20, w: 80, h: 80, z: i },
      onClick: i === 0 ? { pageId: 'a', emphasis: { seconds: .6 }, disabled: true } : undefined,
    })) },
  })
  const ref = createRef<GlxBehaviorHandle>(), save = vi.fn(), navigate = vi.fn()
  function Host() {
    const [project, set] = useState(initial)
    const [item, ...others] = project.canvas.blocks
    return <div className="glx-workspace">
      <div className="glx-surface-viewport">
        <div id="source" className="glx-surface-block" data-block-id="item" />
        <div data-testid="landing" className="glx-surface-block" data-block-id="landing" />
      </div>
      <div className="glx-pages-slot"><button className="glx-rail-page" data-page-id="b" onClick={navigate}>页卡 B</button></div>
      <GlxPlacementBehavior ref={ref} mode="animation" project={project} pageId="a" block={item}
        onClose={() => {}} getElement={() => document.getElementById('source')!} commit={async next => {
          save(next)
          set(parseProject({ ...project, canvas: { ...project.canvas, blocks: [{ ...item, onClick: next }, ...others] } }))
        }}/>
    </div>
  }
  const card = render(<Host />)
  const trigger = card.getByLabelText('放置触发方式')
  fireEvent.change(trigger, { target: { value: 'drop' } })
  expect(save).not.toHaveBeenCalled()
  expect(card.getByLabelText('拖入落点').querySelector('option[value="other"]')).toBeNull()
  fireEvent.click(card.getByLabelText('点选拖入落点'))
  await act(async () => { fireEvent.pointerDown(card.getByTestId('landing'), { button: 0 }) })
  const base = { trigger:'drop', dropBlockId:'landing', disabled:true, emphasis:{ seconds:.6 } }
  expect(save).toHaveBeenLastCalledWith({ ...base, pageId:'a' })
  fireEvent.click(card.getByLabelText('点选目标页'))
  await act(async () => { fireEvent.click(card.getByText('页卡 B')) })
  expect(navigate).not.toHaveBeenCalled()
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ ...base, pageId:'b' }))
  const slider = card.getByRole('slider', { name:'拖动调整强调时长' })
  fireEvent.change(slider, { target: { value:'.8' } })
  fireEvent.change(slider, { target: { value:'1.25' } })
  expect(save).toHaveBeenCalledTimes(2)
  await act(async () => { fireEvent.pointerUp(slider) })
  expect(save).toHaveBeenCalledTimes(3)
  const input = card.getByLabelText('强调时长（秒）')
  expect(input).toHaveValue('1.25')
  fireEvent.change(input, { target: { value:'1.' } })
  await act(async () => { expect(await ref.current!.flush()).toBe(false) })
  fireEvent.change(input, { target: { value:'0.8' } })
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  expect(slider).toHaveValue('0.8')
  await act(async () => { fireEvent.change(trigger, { target: { value:'swipe-left' } }) })
  expect(save).toHaveBeenLastCalledWith({ pageId:'b', trigger:'swipe-left', emphasis:{seconds:.8}, disabled:true })
  await act(async () => { fireEvent.change(trigger, { target: { value:'click' } }) })
  expect(save).toHaveBeenLastCalledWith({ pageId:'b', emphasis:{seconds:.8}, disabled:true })
})

it('exposes authored class toggles and branch destinations without treating analytics as a second navigation', async () => {
  const source = image + `<style>.detail{color:red}.answer{color:blue}</style>
    <script>const icon=document.querySelector('img')
    icon.addEventListener('click', () => console.info('analytics'))</script>`
  expect(inspect(source).fixed?.pageId).toBe('')
  const original = source + `<script>icon.addEventListener("click", () => {
    icon.classList.toggle('detail')
    if (score > 2) reader.go('b')
  })</script>`
  const save = vi.fn()
  const card = render(<GlxBehaviorEditor source={original} hit={hit} pages={pages} pageId="a" onSource={save}/>)
  fireEvent.click(card.getByRole('button', { name:/手势与条件/ }))
  expect(card.getByLabelText('程序目标页')).toHaveValue('b')
  await act(async () => fireEvent.change(card.getByLabelText('样式类'), { target:{value:'answer'} }))
  expect(save).toHaveBeenCalledWith(original.replace("'detail'", '"answer"'))
  await act(async () => fireEvent.change(card.getByLabelText('程序目标页'), {target:{value:'a'}}))
  expect(save).toHaveBeenCalledWith(original.replace("'b'", '"a"'))
  expect((card.getByLabelText('添加触发').querySelector('option[value="click"]') as HTMLOptionElement).disabled).toBe(true)
})

it('retimes an explicit timer around a computed destination without replacing the expression', async () => {
  const source = image + `<script>document.querySelector('img').onclick = () => {
    if (tries > 2) setTimeout(() => reader.go(destination()), 250)
    else reader.go(retry())
  }</script>`
  const save = vi.fn(), ref = createRef<GlxBehaviorHandle>()
  const card = render(<GlxBehaviorEditor ref={ref} source={source} hit={hit} pages={pages} pageId="a" onSource={save}/>)
  fireEvent.click(card.getByRole('button', { name:/手势与条件/ }))
  expect(card.queryByLabelText('程序目标页')).toBeNull()
  expect(card.getAllByText(/两个分支共用此阈值/)).toHaveLength(2)
  const wait = card.getByLabelText('等待（毫秒）')
  fireEvent.change(wait,{ target:{ value:'680' } })
  fireEvent.change(wait,{ target:{ value:'' } })
  await act(async () => { expect(await ref.current?.flush()).toBe(true) })
  expect(save).not.toHaveBeenCalled()
  fireEvent.blur(wait)
  expect(wait).toHaveValue(250)
  fireEvent.change(wait,{ target:{ value:'420' } })
  await act(async () => { expect(await ref.current?.flush()).toBe(true) })
  expect(save).toHaveBeenCalledWith(source.replace('250','420'))
})

