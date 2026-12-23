import { useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxBehaviorEditor } from '../../src/renderer/glx/GlxBehaviorEditor'
import { gestureView } from '../../src/renderer/glx/glxGestureDraft'
import { applyBrush, motionTargets } from '../../src/renderer/glx/glxMotionApply'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'
import { pathEffect } from '../../src/shared/html/v2/glxMotionCurve'

const d = 'M0 0 Q59.56 -13.53 119.12 0'
const effect = { start: 'click' as const, copy: (name: string) => pathEffect(name, d).replace(' 1s ', ' 0.8s ') }
const original = '<body><button id="begin">开始</button><p id="answer">答案</p></body>'
const hit = motionTargets(gestureView(original))[0].hit
afterEach(cleanup)

it('keeps an external trigger, timing and following navigation when replacing the effect on its receiver', async () => {
  const source = writeGlxGesture(original, { selector: '#begin', trigger: { kind: 'dblclick' }, branches: [{ actions: [
    { kind: 'animate', target: 'earlier', element: '#answer', delay: .2 }, { kind: 'page', target: 'details' },
  ] }] })
  const next = await applyBrush(source, hit, effect, ['#answer'])
  expect(readGlxGestures(next.source)).toEqual([{ selector: '#begin', trigger: { kind: 'dblclick' }, branches: [{ actions: [
    { kind: 'animate', target: 'enterAction1', element: '#answer', delay: .2 }, { kind: 'page', target: 'details' },
  ] }] }])
  expect(next.source).not.toContain('onclick=')
})

it('plays alongside a scoring click without cloning it or allowing a second navigation', async () => {
  const source = original.replace('id="begin"', 'id="begin" onclick="window.score()"')
  const next = await applyBrush(source, hit, effect, ['#begin'])
  expect(next.source.match(/window\.score\(\)/g)).toHaveLength(1)
  const host = document.implementation.createHTMLDocument()
  host.body.innerHTML = next.source
  const button = host.querySelector('button')!
  const win = Object.assign(new EventTarget(), { score: vi.fn() })
  button.onclick = () => Function('window', button.getAttribute('onclick')!)(win)
  button.getAnimations = () => button.classList.contains('enterAction1')
    ? [{ animationName: 'enterAction1', finished: Promise.resolve() } as unknown as Animation] : []
  Function('window', 'document', host.querySelector('script')!.textContent!)(win, host)
  button.click()
  expect(win.score).toHaveBeenCalledTimes(1)
  expect(button.classList.contains('enterAction1')).toBe(true)
  expect(() => writeGlxGesture(source, { selector: '#begin', trigger: { kind: 'click' },
    branches: [{ actions: [{ kind: 'page', target: 'next' }] }] })).toThrow('点击操作')
})

it('writes a single revision for compatible receivers and keeps skipped items in the receipt', async () => {
  const source = effect.copy('lead') + '<body><button id="begin" class="lead">开始</button>' +
    '<section><span>单行编号</span><span>长段落</span><button data-jump="details">详情</button></section></body>'
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const win = frame.contentWindow!
  const send = vi.spyOn(win, 'postMessage').mockImplementation(message => {
    if (message.type !== 'glx.edit.motionTargets') return
    const rows = [{ inlineBlock: true }, { issue: '无法保持换行' }, {}]
    window.dispatchEvent(new MessageEvent('message', { source: win,
      data: { type: 'glx.edit.motionTargetsResult', request: message.request, rows } }))
  })
  const write = vi.fn()
  function Host() {
    const [html, update] = useState(source)
    const target = motionTargets(gestureView(html)).find(item => item.key === '#begin')!.hit
    return <GlxBehaviorEditor mode="animation" source={html} hit={target} pages={[]} pageId="a" getFrame={() => frame}
      onSource={value => { write(value); update(value) }}/>
  }
  try {
    const card = render(<Host/>)
    fireEvent.click(card.getByRole('button', { name: '复制动画' }))
    fireEvent.click(card.getByRole('button', { name: '批量应用' }))
    for (const name of [/单行编号/, /长段落/, /详情/]) fireEvent.click(card.getByRole('checkbox', { name }))
    await act(async () => { fireEvent.click(card.getByRole('button', { name: '应用到 3 项' })) })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ properties: ['offset-path'] }), '*')
    expect(write).toHaveBeenCalledTimes(1)
    const html = write.mock.calls[0][0] as string
    expect(html).toContain('<span>长段落</span>')
    expect(html.match(/display: inline-block/g)).toHaveLength(1)
    expect(html).toContain('data-jump="details"')
    expect(glxMotionTracks(html).filter(t => t.duration === .8 && t.curve?.d === d)).toHaveLength(3)
    expect(card.getByText('已写入 2 项 · 跳过 1 项')).toBeVisible()
    expect(card.getByText(/长段落.*无法保持换行.*改选/)).toBeVisible()
  } finally { send.mockRestore(); frame.remove() }
})
