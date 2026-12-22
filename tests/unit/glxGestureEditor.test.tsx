import { createRef, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxGestureEditor, type GlxGestureHandle } from '../../src/renderer/glx/GlxGestureEditor'
import { pickGestureTarget } from '../../src/renderer/glx/glxGesturePick'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { readGlxGestures } from '../../src/shared/html/v2/glxGesture'
import { glxGestureAnimations } from '../../src/shared/html/v2/glxGestureMotion'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'

const pages = [{id:'a',title:'开始'}, {id:'b',title:'结果'}]
function hit(name:string, index:number):EditorHit {
  const path = [{name:'html',index:0}, {name:'body',index:1}, {name,index}]
    .map(step => ({...step, id:'', className:''}))
  return {type:'glx.edit.hit', request:2, path, box:path, display:'block', translate:'',
    inverse:[1,0,0,1], rect:{x:0, y:0, width:50, height:30}}
}
const change = (field:HTMLElement, value:string) => fireEvent.change(field,{target:{value}})

afterEach(cleanup)

it('binds real source and destination IDs once, captures a page without navigating and tries only after save', async () => {
  const html = '<body><button>卡片</button><aside>放这里</aside><input id="answer"><div hidden id="feedback">再试</div><script>window.keep=true</script><span id="other">卡片二</span></body>'
  const navigate = vi.fn(), tried = vi.fn(), save = vi.fn()
  const canvasPress = vi.fn()
  function Host() {
    const [source,setSource] = useState(html)
    const [selected,select] = useState(() => hit('button',0))
    const frame = useRef<HTMLIFrameElement>(null)
    return <div className="glx-workspace">
      <div className="glx-surface-viewport" onPointerDown={canvasPress}>
        <div className="glx-surface-page"><div className="glx-surface-original">
          <iframe className="glx-frame" ref={frame} />
        </div></div>
      </div>
      <div className="glx-pages-slot">
        <button className="glx-rail-page" data-page-id="b" onClick={navigate}>第二页</button>
      </div>
      <GlxGestureEditor pageId="a" pages={pages} source={source} hit={selected} getFrame={() => frame.current}
        onPick={cb => pickGestureTarget(frame.current,3,cb,vi.fn())} onRelocate={select} onTry={tried}
        onSource={next => { save(next); setSource(next) }}/>
    </div>
  }
  const ui = render(<Host/>)
  const frame = ui.container.querySelector('iframe')!
  Object.defineProperties(frame,{clientWidth:{value:400},clientHeight:{value:300}})
  frame.getBoundingClientRect = () => new DOMRect(0,0,400,300)
  const send = vi.spyOn(frame.contentWindow!,'postMessage')
  const press = (name:string) => fireEvent.click(ui.getByRole('button',{name}))
  press('手势与条件')
  change(ui.getByLabelText('添加触发'),'drop')
  press('点选拖放目标')
  fireEvent(frame,new MouseEvent('pointerdown',{bubbles:true,button:0,clientX:100,clientY:150}))
  expect(canvasPress).not.toHaveBeenCalled()
  expect(send.mock.calls[0][0]).toMatchObject({type:'glx.edit.activate',hover:true,x:.25,y:.5})
  await act(async () => {
    const data = {...hit('aside',1),request:send.mock.calls[0][0].request}
    window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data}))
  })
  press('点选目标页')
  press('第二页')
  expect(navigate).not.toHaveBeenCalled()
  press('添加条件')
  change(ui.getByLabelText('条件对象'),'#answer')
  change(ui.getByLabelText('比较值'),'正确')
  press('否则反馈')
  change(ui.getByLabelText('动作对象'),'#feedback')
  expect(save).not.toHaveBeenCalled()
  await act(async () => { press('试走') })
  expect(save).toHaveBeenCalledTimes(1)
  expect(tried).toHaveBeenCalledTimes(1)
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(tried.mock.invocationCallOrder[0])
  const result = save.mock.calls[0][0] as string
  const parsed = new DOMParser().parseFromString(result,'text/html')
  const selector = '#' + parsed.querySelector('button')!.id
  expect(result).toContain('<script>window.keep=true</script>')
  expect(readGlxGestures(result)).toEqual([{selector,trigger:{kind:'drop',target:'#'+parsed.querySelector('aside')!.id},
    branches:[{when:[{source:'value',target:'#answer',op:'==',value:'正确'}],actions:[{kind:'page',target:'b'}]},
      {actions:[{kind:'show',target:'#feedback'}]}]}])
  expect((ui.getByLabelText('触发对象') as HTMLSelectElement).value).toEqual(selector)
  change(ui.getByLabelText('触发对象'),'#other')
  await act(async () => { press('应用手势') })
  expect(readGlxGestures(save.mock.calls[1][0]).map(g => g.selector)).toEqual(['#other'])
  expect((ui.getByLabelText('触发对象') as HTMLSelectElement).value).toBe('#other')
  expect((ui.getByLabelText('原件其他手势') as HTMLSelectElement).value).toContain('#other')
  await act(async () => { press('删除手势') })
  expect(readGlxGestures(save.mock.calls[2][0])).toEqual([])
  expect(save.mock.calls[2][0]).toContain('<script>window.keep=true</script>')
  const manual = result.replace('window.reader.go("b", event)','window.reader.go(findPage(), event)')
  const original = hit('button',0)
  original.box[2].id = selector.slice(1)
  ui.rerender(<GlxGestureEditor pageId="a" pages={pages} hit={original} source={manual} onSource={save} />)
  press('手势与条件')
  expect(ui.getByText(/手势已由自定义脚本接管/)).toBeTruthy()
  expect(save).toHaveBeenCalledTimes(3)
})

it('keeps an incomplete draft, saves once on concurrent flush and targets the selected same-name worksheet and animation object', async () => {
  const ref = createRef<GlxGestureHandle>(), save = vi.fn(), dirty = vi.fn()
  const cells = [0,1].map(occurrence => ({target:'B7',sheet:'分数',label:'表格'+occurrence,occurrence}))
  const html='<head><style>aside{animation:pulseAction1 .5s}button{animation:other .8s}'+
    '@keyframes pulseAction1{50%{scale:1.08}}@keyframes other{50%{rotate:5deg}}@keyframes detached{50%{opacity:0}}</style></head>'+
    '<body><button>查看</button><aside>得分</aside></body>'
  const ui = render(<GlxGestureEditor pageId="a" pages={pages} ref={ref} source={html}
    hit={hit('button',0)} onSource={save} cells={cells} onDirtyChange={dirty}/>)
  fireEvent.click(ui.getByRole('button',{name:'手势与条件'}))
  change(ui.getByLabelText('添加触发'),'swipe')
  await act(async () => { expect(await ref.current!.flush()).toBe(false) })
  expect(ui.getByRole('alert').textContent).toContain('目标')
  expect(save).not.toHaveBeenCalled()
  expect(dirty).toHaveBeenLastCalledWith(true)
  change(ui.getByLabelText('执行动作'),'animate')
  change(ui.getByLabelText('动画对象'),(ui.getByLabelText('动画对象') as HTMLSelectElement).options[2].value)
  const names=Array.from((ui.getByLabelText('动画名') as HTMLSelectElement).options,x=>x.value)
  expect(names).toContain('pulseAction1')
  expect(names).not.toContain('other')
  expect(names).not.toContain('detached')
  change(ui.getByLabelText('动画名'),'pulseAction1')
  fireEvent.click(ui.getByRole('button',{name:'添加条件'}))
  change(ui.getByLabelText('条件来源'),'cell')
  change(ui.getByLabelText('公开读数'),'1')
  change(ui.getByLabelText('比较方式'),'>=')
  change(ui.getByLabelText('比较值'),'80')
  await act(async () => {
    const first = ref.current!.flush()
    expect(ref.current!.flush()).toBe(first)
    expect(await first).toBe(true)
  })
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(save).toHaveBeenCalledTimes(1)
  const source = save.mock.calls[0][0]
  const aside = new DOMParser().parseFromString(source,'text/html').querySelector('aside')!
  expect(readGlxGestures(source)[0]).toMatchObject({trigger:{kind:'swipe',direction:'left'},
    branches:[{when:[{source:'cell',target:'B7',sheet:'分数',occurrence:1,op:'>=',value:80}],
      actions:[{kind:'animate',target:'pulseAction1',element:'#'+aside.id}]}]})
})

it.each(['同时','接续','逐次单击'])('点选多对象后设置%s，保持各对象的轨道可独立修改',async timing=>{
  const save=vi.fn()
  let take!:(hit:EditorHit)=>void
  const html='<button>强调</button><aside>第一个</aside><p>第二个</p>'
  const ui=render(<GlxGestureEditor pageId="a" pages={pages} source={html} hit={hit('button',0)}
    onSource={save} onPick={accept=>{take=accept;return ()=>{}}}/>)
  fireEvent.click(ui.getByLabelText('点选多对象'))
  if (timing!=='同时') fireEvent.click(ui.getByRole('button',{name:'显现'}))
  fireEvent.click(ui.getByRole('button',{name:timing}))
  act(()=>{take(hit('aside',1));take(hit('p',2))})
  expect(save).not.toHaveBeenCalled()
  await act(async()=>{fireEvent.click(ui.getByRole('button',{name:'应用动画 · 2 个对象'}))})
  expect(save).toHaveBeenCalledTimes(1)
  const next=save.mock.calls[0][0] as string
  const [rule]=readGlxGestures(next)
  expect(rule.trigger.kind).toBe('click')
  const [first,second]=rule.branches[0].actions
  expect(first.target).not.toBe(second.target)
  expect(!!second.parallel).toBe(timing==='同时')
  expect(!!second.nextClick).toBe(timing==='逐次单击')
  expect(!!first.reveal && !!second.reveal).toBe(timing!=='同时')
  expect(glxGestureAnimations(next,first.element!)).toEqual([first.target])
  expect(glxGestureAnimations(next,second.element!)).toEqual([second.target])
  const selected=hit('p',2)
  selected.path[2].id=second.element!.slice(1)
  expect(glxMotionTracks(next,selected).map(t=>t.name)).toContain(second.target)
})
