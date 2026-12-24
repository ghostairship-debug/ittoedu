import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxRemote } from '../../src/renderer/glx/GlxRemote'
import type { PresentationKeys } from '../../src/shared/workbench/glxPresentation'

afterEach(cleanup)

it('routes one turn only for the current trial or focused frame and releases its listeners on exit', () => {
  const turn = vi.fn()
  const config: PresentationKeys = { enabled:false, mode:'step' }
  function Trial() {
    const root = useRef<HTMLDivElement>(null)
    return <div ref={root} data-active="true">
      <GlxRemote root={root} config={config} turn={turn}/>
      <iframe className="glx-frame" title="甲" />
      <iframe className="glx-frame" title="乙" />
    </div>
  }
  const view = render(<Trial/>)
  const first = screen.getByTitle('甲') as HTMLIFrameElement
  const other = screen.getByTitle('乙') as HTMLIFrameElement
  const dispatch = (frame: HTMLIFrameElement) =>
    window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow, data:{type:'glx.remote.turn',step:1}}))
  first.focus()
  dispatch(first)
  expect(turn).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('启用翻页笔'))
  fireEvent.change(screen.getByLabelText('翻页笔推进方式'),{target:{value:'page'}})
  first.focus()
  dispatch(other)
  dispatch(first)
  expect(turn.mock.calls).toEqual([[1,true]])
  fireEvent.keyDown(document.body,{key:'PageDown',repeat:true})
  fireEvent.keyDown(document.body,{key:'PageUp'})
  expect(turn.mock.calls).toEqual([[1,true],[-1,true]])
  fireEvent.click(screen.getByLabelText('启用翻页笔'))
  dispatch(first)
  fireEvent.click(screen.getByLabelText('启用翻页笔'))
  view.unmount()
  fireEvent.keyDown(document.body,{key:'PageUp'})
  expect(turn).toHaveBeenCalledTimes(2)
})
