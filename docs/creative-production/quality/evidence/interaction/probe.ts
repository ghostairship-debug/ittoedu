import {writeFileSync, mkdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pageDraftRevealEdits} from '../../../../../src/main/workbench/contentApply/application/pageDraftReveals'
import {createChartData} from '../../../../../src/components/chart/data'
import {editChartData} from '../../../../../src/components/chart/edit'
import {chartSvg} from '../../../../../src/components/chart/render'
const dest=(file:string)=>join(process.cwd(),'output/q13/interaction/replay',file)
mkdirSync(dest('.'),{recursive:true})
const echarts = createRequire(dest('../probe.ts'))('./package/dist/echarts.min.js')
const start = new Date()
const reveal=(repeated:boolean)=>{
  let n=0
  const diag:unknown[]=[]
  const items=['近湾四月','近湾五月','外岛四月','外岛五月'].map((name,i)=>({id:'c'+i,name,definitionId:'guoling.text',data:{},visible:true}))
  const show=['近湾四月','近湾五月']
  const input=[{title:'第一封',show},{title:'第二封',show:repeated?show:['外岛四月','外岛五月']}]
  const edits=pageDraftRevealEdits({id:'page',title:'回电',kind:'slide'} as any,items,input,()=> 's'+(++n),diag as any)
  return {input,base:items.map(({id,name,visible})=>({id,name,visible})),edits,diag}
}
const categories=[{label:'四月'},{label:'五月'}]
const base=createChartData()
base.title='分线准点率（%）'
base.style.fontFamily='Microsoft YaHei'
base.style.fontSize=18
base.style.valueMin=0
base.style.valueMax=100
const old=editChartData(base,{type:'table-data',categories,series:[
  {name:'近湾',color:'#006E73',values:[90,95]}, {name:'外岛',color:'#BE4A06',values:[50,60]}
]})
const candidate=(observed:boolean)=>editChartData(old,{type:'table-data',categories,series:[
  {name:'远线',values:[50,60],...(observed?{id:old.series[1].id}:{})},
  {name:'短线',values:[90,95],...(observed?{id:old.series[0].id}:{})}
]})
const guessed=candidate(false), linked=candidate(true)
const sameSeries=(newChart:typeof old)=>newChart.series.map((s,i)=>{
  const expected=old.series[1-i]
  return {name:s.name,series:s.id===expected.id,color:s.color===expected.color,
    points:s.points.map((p,j)=>p.id===expected.points[j].id&&p.categoryId===expected.points[j].categoryId)}
})
const external=(useId:boolean)=>{
  const c=echarts.init(null,null,{renderer:'svg',ssr:true,width:450,height:280})
  const set=(records:{name:string,id:string,value:number}[])=>c.setOption({
    animation:false,xAxis:{type:'category',data:records.map(r=>r.name)},yAxis:{type:'value'},
    series:[{id:'fixed',type:'bar',data:records.map(({name,id,value})=>({name,value,...(useId?{id}:{})}))}]
  })
  const list=()=>c.getModel().getSeriesByIndex(0).getData()
  set([{name:'近湾',id:'near',value:95},{name:'外岛',id:'far',value:60}])
  const before=[0,1].map(i=>list().getItemGraphicEl(i))
  const oldNames=[0,1].map(i=>list().getId(i))
  set([{name:'远线',id:'far',value:60},{name:'短线',id:'near',value:95}])
  const nextNames=[0,1].map(i=>list().getId(i))
  const oldIndices=[0,1].map(i=>before.indexOf(list().getItemGraphicEl(i)))
  if (!before.every(Boolean)||![0,1].every(i=>list().getItemGraphicEl(i))) throw new Error('图元缺失')
  c.dispose()
  return {oldNames,nextNames,oldIndices}
}
const result={start,reveals:{two:reveal(false),repeated:reveal(true)},charts:{old,guessed,linked},
  matches:{guessed:sameSeries(guessed),linked:sameSeries(linked)},
  external:{version:echarts.version,noId:external(false),withId:external(true)},end:new Date()}
writeFileSync(dest('observations.json'),JSON.stringify(result,null,2))
const fragments=[old,guessed,linked].map((c,i)=>'<section><h2>'+['编辑指定的颜色','改名换序 · 只传名称和数值','改名换序 · 同时保留系列 ID'][i]+'</h2>'+chartSvg(c,408,294,'card'+i)+'</section>')
writeFileSync(dest('charts.html'),'<!doctype html><meta charset="utf-8"><title>改名换序后，谁继承了外岛的橙色？</title><style>body{margin:32px;background:#faf9f6;color:#122d35;font:16px Microsoft YaHei}h1{font-size:26px}h2{font-size:18px;font-weight:500;margin:12px 0 24px 16px}section{width:408px;background:white;border-top:2px solid #17353a}main{display:flex;gap:16px}svg{display:block}p{margin:10px 0 26px}</style><h1>外岛改叫远线，换到第一列，橙色还跟着它吗？</h1><p>三张图的数据相同。编辑指定近湾为青色，外岛为橙色。短线对应近湾，远线对应外岛。</p><main>'+fragments.join('')+'</main>')
console.log(JSON.stringify({...result,charts:undefined},null,2))

writeFileSync(dest('charts-framed.html'),readFileSync(dest('charts.html'),'utf-8').replace('svg{display:block}', 'section>svg{height:294px!important}'))
