import { createRef, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxGestureEditor, type GlxGestureHandle } from '../../src/renderer/glx/GlxGestureEditor'
import { pickGestureTarget } from '../../src/renderer/glx/glxGesturePick'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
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

it('共享变量按名称搜索，调序后试走，复制到另一触发并独立停用', async () => {
  const save = vi.fn(), tried = vi.fn()
  const button = hit('button',0)
  button.box[2].id = 'check'
  function Host() {
    const [source,setSource] = useState('<body><button id="check">提交</button></body>')
    return <GlxGestureEditor pageId="a" pages={pages} hit={button} source={source} variables={[{name:'分数',value:0}]}
      onTry={tried} onSource={next => { save(next); setSource(next) }}/>
  }
  const ui = render(<Host/>)
  const press = (name:string) => fireEvent.click(ui.getByRole('button',{name}))
  const set = (name:string,arg:string,index=0) => change(ui.getAllByLabelText(name)[index],arg)
  press('手势与条件')
  set('添加触发','click')
  set('目标页','b')
  press('追加动作')
  set('执行动作','addVariable',1)
  set('共享变量名','分数')
  set('变量值','-2')
  expect(ui.getByText(/切页后变量可能不会写入/)).toBeTruthy()
  press('上移动作2')
  press('添加条件')
  set('条件来源','variable')
  set('共享变量名','奖励')
  set('变量比较方式','exists')
  await act(async () => { press('试走') })
  expect(tried).toHaveBeenCalledTimes(1)
  const first = readGlxGestures(save.mock.calls[0][0])[0]
  expect(first.branches[0]).toEqual({when:[{source:'variable',target:'奖励',op:'exists',value:true}],
    actions:[{kind:'addVariable',target:'分数',value:-2},{kind:'page',target:'b'}]})
  set('搜索原件互动','奖励')
  expect(ui.getByText('匹配互动 · 1')).toBeTruthy()
  press('复制手势')
  set('触发方式','dblclick')
  fireEvent.click(ui.getByLabelText('启用'))
  await act(async () => { press('应用手势') })
  expect(readGlxGestures(save.mock.calls[1][0])).toEqual([first,{...first,enabled:false,trigger:{kind:'dblclick'}}])
})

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

it('switches to the real hit area without moving its existing navigation and mixes simultaneous and successive targets', async()=>{
  const save=vi.fn()
  let take!:(hit:EditorHit)=>void
  const pick=vi.fn((cb:typeof take,_frame?:HTMLIFrameElement|null,_role?:string)=>{take=cb;return ()=>{}})
  const html=writeGlxGesture('<body><button id="go">说明</button><input type="radio" aria-label="月面漫游"><p>月面标题</p><p>行星标题</p><p>深空标题</p></body>',
    {selector:'#go',trigger:{kind:'click'},branches:[{actions:[{kind:'page',target:'b'}]}]})
  const selected=hit('button',0)
  selected.path[2].id='go'
  const ui=render(<GlxGestureEditor pageId="a" pages={pages} source={html} hit={selected}
    onSource={save} onPick={pick}/>)
  fireEvent.click(ui.getByLabelText('点选多对象'))
  expect(pick.mock.calls.at(-1)?.[2]).toBe('appearance')
  act(()=>take(hit('p',2)))
  fireEvent.click(ui.getByRole('button',{name:'由谁触发'}))
  expect(pick.mock.calls.at(-1)?.[2]).toBe('trigger')
  act(()=>take({...hit('input',1),nonVisual:true}))
  expect(pick.mock.calls.at(-1)?.[2]).toBe('appearance')
  expect(ui.getByRole('status')).toHaveTextContent('单击 月面漫游 → 月面标题 强调')
  act(()=>{take(hit('p',3));take(hit('p',4))})
  change(ui.getByLabelText('第 3 项开始方式'),'after')
  change(ui.getByLabelText('第 3 项延迟（秒）'),'.3')
  await act(async()=>{fireEvent.click(ui.getByRole('button',{name:'应用动画 · 3 个对象'}))})
  const next=save.mock.calls[0][0] as string
  const gestures=readGlxGestures(next), dom=new DOMParser().parseFromString(next,'text/html')
  expect(gestures.find(g=>g.selector==='#go')).toEqual(readGlxGestures(html)[0])
  const rule=gestures.find(g=>g.selector!=='#go')!
  expect(dom.querySelector(rule.selector)?.tagName).toBe('INPUT')
  const actions=rule.branches[0].actions
  expect(actions.map(a=>dom.querySelector(a.element!)?.textContent)).toEqual(['月面标题','行星标题','深空标题'])
  expect(actions.map(a=>[!!a.parallel,!!a.nextClick,a.delay??0])).toEqual([[false,false,0],[true,false,0],[false,false,.3]])
})

it('looks through a transparent radio only for appearance and offers real named overlapping layers',async()=>{
  const ui=render(<div className="glx-surface-viewport"><div className="glx-surface-page">
    <div className="glx-surface-original"><iframe className="glx-frame"/></div>
  </div></div>)
  const frame=ui.container.querySelector('iframe')!
  Object.defineProperties(frame,{clientWidth:{value:400},clientHeight:{value:300}})
  frame.getBoundingClientRect=()=>new DOMRect(0,0,400,300)
  const send=vi.spyOn(frame.contentWindow!,'postMessage'), accept=vi.fn(), error=vi.fn()
  const press=()=>fireEvent(frame,new MouseEvent('pointerdown',{bubbles:true,button:0,clientX:100,clientY:150}))
  const reply=(item:EditorHit)=>act(async()=>{
    const data={...item,request:send.mock.calls.at(-1)![0].request}
    window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data}))
  })
  const radio={...hit('input',0),nonVisual:true,candidate:0,candidates:[
    {index:0,name:'input',label:'月面漫游',width:330,height:64,nonVisual:true},
    {index:1,name:'span',label:'月面漫游',width:236,height:23,nonVisual:false}]}
  let cancel=pickGestureTarget(frame,2,accept,error,'trigger')
  press()
  await reply(radio)
  expect(accept).toHaveBeenCalledWith(expect.objectContaining({candidate:0,nonVisual:true}))
  cancel()
  cancel=pickGestureTarget(frame,2,accept,error,'appearance')
  press()
  await reply(radio)
  expect(send.mock.calls.at(-1)![0].candidate).toBe(1)
  await reply({...hit('span',1),candidate:1})
  expect(accept).toHaveBeenLastCalledWith(expect.objectContaining({candidate:1}))
  press()
  await reply({...radio,candidates:[...radio.candidates,{index:2,name:'img',label:'地图',width:400,height:300}]})
  expect(ui.getByRole('button',{name:'月面漫游 · span · 236 × 23'})).toBeVisible()
  fireEvent.click(ui.getByRole('button',{name:'地图 · img · 400 × 300'}))
  expect(send.mock.calls.at(-1)![0].candidate).toBe(2)
  await reply({...hit('img',2),candidate:2})
  expect(accept).toHaveBeenCalledTimes(3)
  expect(error).not.toHaveBeenCalled()
  cancel()
})

it('opens the covering PPT at its own coordinates and discards uncommitted HTML picks explicitly',async()=>{
  const open=vi.fn(), save=vi.fn(), error=vi.fn(), ref=createRef<GlxGestureHandle>()
  let frame!:HTMLIFrameElement, take!:(item:EditorHit)=>void
  const ui=render(<>
    <div className="glx-surface-viewport"><div className="glx-surface-page">
      <div className="glx-surface-original"><iframe className="glx-frame"/></div>
      <div className="glx-surface-block" data-block-id="readout" data-source-path="readouts/lunar.pptx"/>
    </div></div>
    <GlxGestureEditor ref={ref} pageId="a" pages={pages} source="<button>查看</button><p>说明</p>"
      hit={hit('button',0)} onSource={save} onPick={(cb,_,role,leave)=>{
        take=cb
        return pickGestureTarget(frame,1,cb,error,role,(path,point)=>{leave?.();open(path,point)})
      }}/>
  </>)
  frame=ui.container.querySelector('iframe')!
  const block=ui.container.querySelector('.glx-surface-block') as HTMLElement
  block.getBoundingClientRect=()=>new DOMRect(50,100,300,120)
  Object.defineProperties(block,{offsetWidth:{value:300},offsetHeight:{value:120}})
  const send=vi.spyOn(frame.contentWindow!,'postMessage')
  fireEvent.click(ui.getByLabelText('点选多对象'))
  act(()=>take(hit('p',1)))
  const press=()=>fireEvent(block,new MouseEvent('pointerdown',{bubbles:true,button:0,clientX:125,clientY:160}))
  press()
  expect(ui.getByRole('group',{name:'PPT 原件动画'})).toHaveTextContent('readouts/lunar.pptx')
  fireEvent.click(ui.getByRole('button',{name:'继续点选'}))
  expect(open).not.toHaveBeenCalled()
  expect(ui.getByRole('button',{name:'应用动画 · 1 个对象'})).toBeEnabled()
  press()
  fireEvent.click(ui.getByRole('button',{name:'编辑 PPT 对象动画'}))
  expect(open).toHaveBeenCalledWith('readouts/lunar.pptx',{x:.25,y:.5,blockId:'readout',width:300,height:120})
  await act(async()=>{expect(await ref.current!.flush()).toBe(true)})
  expect(send).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})

it('adds the selected placement’s two native steps and a visible HTML hint, reopens and retimes the same action',async()=>{
  const save=vi.fn(), error=vi.fn()
  const source='<body><h2 id="moon">月面漫游</h2><p hidden>已隐藏读数</p><p id="hint">月面说明</p></body>'
  const title=hit('h2',0), hint=hit('p',2)
  title.path[2].id='moon'
  hint.path[2].id='hint'
  let frame!:HTMLIFrameElement, take!:(item:EditorHit)=>void
  const ui=render(<>
    <div className="glx-surface-viewport"><div className="glx-surface-page">
      <div className="glx-surface-original"><iframe className="glx-frame"/></div>
      <div className="glx-surface-block" data-block-id="lunar-readout" data-source-path="readouts/lunar.pptx">
        <iframe className="glx-frame"/>
      </div>
    </div></div>
    <GlxGestureEditor pageId="a" pages={pages} source={source} hit={title} onSource={save} onPick={(cb,_,role,__,ppt)=>{
      take=cb
      return pickGestureTarget(frame,1,cb,error,role,undefined,ppt)
    }}/>
  </>)
  frame=ui.container.querySelector('iframe')!
  const block=ui.container.querySelector('.glx-surface-block') as HTMLElement
  const request=vi.spyOn(block.querySelector('iframe')!.contentWindow!,'postMessage')
  request.mockImplementation((...args:unknown[])=>{
    const [reply]=args[2] as MessagePort[]
    reply.postMessage({steps:[{step:1,label:'余位'},{step:2,label:'已报名'}]})
    reply.close()
  })
  fireEvent.click(ui.getByLabelText('点选多对象'))
  fireEvent(block,new MouseEvent('pointerdown',{bubbles:true,button:0,clientX:90,clientY:20}))
  fireEvent.click(await ui.findByRole('button',{name:'按顺序加入 2 步'}))
  expect(request.mock.calls[0][0]).toEqual({type:'glx.ppt.describe'})
  act(()=>take(hint))
  expect(ui.getByRole('status')).toHaveTextContent('单击 月面漫游 → PPT 1 → PPT 2 → 月面说明 显现')
  await act(async()=>{fireEvent.click(ui.getByRole('button',{name:'应用动画 · 3 个对象'}))})
  expect(error).not.toHaveBeenCalled()
  const updated=save.mock.calls[0][0] as string
  expect(updated).toContain('<p hidden>已隐藏读数</p>')
  const [gesture]=readGlxGestures(updated)
  expect(gesture.selector).toBe('#moon')
  expect(gesture.branches[0].actions).toMatchObject([
    {kind:'pptStep',target:'lunar-readout',step:1},
    {kind:'pptStep',target:'lunar-readout',step:2,nextClick:true},
    {kind:'animate',element:'#hint',nextClick:true,reveal:true},
  ])
  ui.rerender(<GlxGestureEditor pageId="a" pages={pages} source={updated} hit={title} onSource={save} fromFlow/>)
  expect(ui.getByText('lunar-readout · 第 2 步')).toBeVisible()
  change(ui.getAllByLabelText('延迟（秒）')[1],'.2')
  await act(async()=>{fireEvent.click(ui.getByRole('button',{name:'应用手势'}))})
  const after=readGlxGestures(save.mock.calls[1][0])[0]
  expect(after.branches[0].actions).toEqual(gesture.branches[0].actions.map((a,i)=>i===1?{...a,delay:.2}:a))
})
