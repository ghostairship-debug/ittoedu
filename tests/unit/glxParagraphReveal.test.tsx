import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxBehaviorEditor } from '../../src/renderer/glx/GlxBehaviorEditor'
import { readGlxGestures } from '../../src/shared/html/v2/glxGesture'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'

afterEach(cleanup)

function select(...elements: [string, number, string?][]): EditorHit {
  const path = [['html', 0], ['body', 1], ...elements] as typeof elements
  const box = path.map(([name, index, id = '']) => ({ name, index, id, className: '' }))
  return { type: 'glx.edit.hit', request: 1, path: box, box, imageIndex: box.at(-1)?.name === 'img' ? 0 : undefined,
    display: 'block', translate: '', inverse: [1, 0, 0, 1], rect: { x: 0, y: 0, width: 60, height: 60 } }
}
const page = { pages: [{ id: 'a', title: '封面' }], pageId:'a', mode:'animation' as const }

it('picks a real trigger from nested text and retargets its reveal sequence without resetting edited CSS', async () => {
  const source = '<body><img alt="提示" src="icon.png"><article><p><strong>甲</strong></p><p>乙</p><p>丙</p></article>' +
    '<button id="again">文字提示</button></body>'
  const onSource = vi.fn(), onRelocate = vi.fn(), cancel = vi.fn()
  const pick = vi.fn((_accept:(hit:EditorHit) => void) => cancel)
  const props = { ...page, onSource, gestures: { onPick: pick, onRelocate } }
  const hit = select(['article', 1], ['p', 0], ['strong', 0])
  const panel = render(<GlxBehaviorEditor {...props} source={source} hit={hit}/>)
  const trigger = () => panel.getByLabelText('逐次揭示触发物')
  expect(trigger()).toHaveValue('')
  expect(trigger()).not.toHaveTextContent('整个页面')
  expect(trigger()).not.toHaveTextContent('article')
  fireEvent.click(panel.getByRole('button', { name:'点触发物' }))
  expect(onSource).not.toHaveBeenCalled()
  await act(async () => pick.mock.calls[0][0](select(['img', 0])))
  expect(cancel).toHaveBeenCalledOnce()
  expect(onSource).toHaveBeenCalledOnce()
  const original = onSource.mock.calls[0][0]
  const [first] = readGlxGestures(original)
  expect(first.trigger).toEqual({ kind:'click' })
  expect(first.selector).toMatch(/^#item-/)
  const rows = first.branches[0].actions
  expect(rows.map(a => !!a.nextClick)).toEqual([false,true,true])
  expect(rows.every(a => a.reveal && a.element && a.element !== first.selector)).toBe(true)
  const retimed = glxMotionTracks(original)[1].write({ duration: .75 })
  const selected = onRelocate.mock.calls[0][0]
  panel.rerender(<GlxBehaviorEditor {...props} source={retimed} hit={selected}/>)
  expect(trigger()).toHaveValue(first.selector)
  await act(async () => { fireEvent.change(trigger(), { target:{ value:'#again' } }) })
  const result = onSource.mock.calls[1][0]
  expect(readGlxGestures(result)).toEqual([{ ...first, selector:'#again' }])
  expect(glxMotionTracks(result).map(t => t.duration)).toEqual([.45,.75,.45])
  panel.rerender(<GlxBehaviorEditor {...props} source={result} hit={selected}/>)
  await act(async () => { fireEvent.click(panel.getByRole('button', { name:'解除逐次揭示' })) })
  expect(readGlxGestures(onSource.mock.calls[2][0])).toEqual([])
})

it('keeps the list item containing the chosen text visible and never seizes existing navigation', async () => {
  const source = '<body><ul><li><span id="prompt">题干</span></li><li id="a">甲</li><li id="b">乙</li></ul>' +
    '<button data-jump="b">跳转</button></body>'
  const onSource = vi.fn()
  const panel = render(<GlxBehaviorEditor {...page} onSource={onSource} source={source} hit={select(['ul',0],['li',1,'a'])}/>)
  const list = panel.getByLabelText('逐次揭示触发物')
  expect(list).not.toHaveTextContent('跳转')
  await act(async () => { fireEvent.change(list, {target:{value:'#prompt'}}) })
  const [rule] = readGlxGestures(onSource.mock.calls[0][0])
  expect(rule.selector).toBe('#prompt')
  expect(rule.branches[0].actions.map(a => a.element)).toEqual(['#a','#b'])
  expect(onSource.mock.calls[0][0]).toContain('<button data-jump="b">跳转</button>')
})

