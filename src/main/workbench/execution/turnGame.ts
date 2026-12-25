import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'

export const turnGameEntry: ModelToolDefinition = {
  name: 'game.create',
  description: '用户要制作自绘场景、按钮或按键操作的回合制单屏游戏时，优先用此项。按用户原话创作、试运行、保存为独立 HTML，默认 index.html。若另有后续工作填 finish=false。',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, finish: { type: 'boolean' } }, additionalProperties: false },
}

/** A turn is a synchronous state transition followed by a fresh drawing.
 * The author owns the game rules, input names, keyboard mappings and art. */
export const turnGameAuthor = '你创作单屏回合游戏。只交原生 JS，宿主负责页面、按键、按钮、终局锁定与状态展示。顶层定义 const game={title:"游戏名",keys:{"动作名":"KeyboardEvent.code或空串"},help:"简短提示",color:"#主题色"}。共享常量和局面放顶层，原始布局照录，状态另存。写 play(a) 结算并返回 [[独立读数文字,...],结局文字或空串]，首次 a 为空串，之后为按钮名。标题栏默认重新载入页面。有存档时用 game.restart 指定 keys 中的重开动作名，移至标题栏，终局也可触发，由 play 重置局面并更新自己的存档。另写 paint(ctx) 在已清空的 720×600 画布绘制当前完整场景。手机等比缩小，标题和说明都留在画外，主体鲜明，操作前后局面一目了然。用精练绘制和规则，避免多余机制。首行先写 {"click":"一个有效按钮名","text":"开局按它后变化的一个数组元素的完整原文"} 供宿主实测，text 与读数数组中某一项完全相同，不拼接多项，从第二行起直接写源码。'

// Read only the JSON header. All authored code runs in the page, never in the host.
export function readTurn(reply: string) {
  const body = reply.trim()
  const first = body.indexOf('\n')
  if (first < 0) return
  let check
  try { check = JSON.parse(body.slice(0, first)) } catch { return }
  const source = body.slice(first + 1).trim()
  const code = source.startsWith('```')
    ? /^\x60{3}(?:js|javascript)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(source)?.[1]?.trim()
    : source
  if (!code || typeof check?.click !== 'string' || typeof check.text !== 'string'
    || !check.click.trim() || !check.text.trim()) return
  const content = template.replace('___GAME___', () => code.replace(/<\/script\b/gi, match => '<\\/' + match.slice(2)))
  return { content,
    steps: [{ action: 'click' as const, target: { label: check.click }, expect: { text: check.text } }] }
}

const template = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>小游戏</title>
<style>
:root{color-scheme:dark;--theme:#8ce4c3;--light:color-mix(in srgb,var(--theme) 56%,white);background:#0b111c;color:#f6f7fb;font:16px/1.5 system-ui,"Microsoft YaHei",sans-serif}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;padding:max(14px,env(safe-area-inset-top)) 12px max(16px,env(safe-area-inset-bottom));background:radial-gradient(100% 85% at 50% 10%,color-mix(in srgb,var(--theme) 12%,transparent),transparent)}
main{max-width:720px;margin:auto;overflow-wrap:anywhere;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
header{display:flex;gap:10px;align-items:center;justify-content:space-between}
h1{font-size:clamp(20px,4vw,27px);letter-spacing:.04em;margin:0}
button{color:inherit;font:inherit;cursor:pointer;touch-action:manipulation;min-height:46px;border:1px solid #ffffff38;background:#ffffff09;border-radius:13px;font-weight:700;padding:.62em .78em}
button:focus-visible{outline:3px solid white;outline-offset:2px}
#again{font-size:14px;flex:none;color:var(--light)}
canvas{background:#101c2d;display:block;width:min(100%,max(300px,calc((100svh - 265px)*1.2)));height:auto;justify-self:center;border-radius:16px;outline:1px solid #ffffff1c;outline-offset:-1px}
.readings>div{display:contents}output{min-width:0;max-width:100%;overflow-wrap:anywhere}.readings{display:flex;align-items:center;flex-wrap:wrap;gap:.3rem 1rem;line-height:1.5;min-height:3em;font-weight:650;font-variant-numeric:tabular-nums}
strong{color:var(--light);font-size:1.25rem}
nav{display:flex;flex-wrap:wrap;gap:9px}
nav button{flex:auto;background:var(--light);color:#101725;border:0;border-bottom:3px solid #0004;display:flex;justify-content:center;align-items:center;gap:10px;line-height:1.3;min-width:0}
nav button:active{transform:translateY(1px)}
nav button:disabled{opacity:.52;cursor:default}
kbd{white-space:nowrap;padding:.04rem .32rem;font:600 .78em/1.4 system-ui;border-radius:4px;border:1px solid #10172560}
p{margin:0;font-size:.92rem;color:#d5deea;line-height:1.65}
@media(max-width:560px){
 main{gap:10px}
 nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--key)),1fr));gap:6px}
 nav button{padding-inline:.32em}
 kbd{display:none}
 nav.pad{grid-template-columns:repeat(3,minmax(0,1fr))}
 nav.pad:has(button:nth-child(5)){grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.6fr)}
 nav.pad button:not([data-arrow]){grid-column:4;margin-inline-start:6px}
 [data-arrow=ArrowUp]{grid-area:1/2}
 [data-arrow=ArrowLeft]{grid-area:2/1}
 [data-arrow=ArrowRight]{grid-area:2/3}
 [data-arrow=ArrowDown]{grid-area:3/2}
 [data-arrow]{gap:4px;padding:.35em .15em;flex-wrap:wrap;-webkit-tap-highlight-color:transparent}
 [data-arrow] kbd{display:block;order:-1;line-height:1;font-size:1.25em;padding:0;border:0}
}
@media(max-width:560px) and (max-height:680px){
 body:has(nav.pad){padding-block:max(6px,env(safe-area-inset-top)) max(6px,env(safe-area-inset-bottom));font-size:14px}
 main:has(nav.pad){gap:5px}
 main:has(nav.pad) button{min-height:42px;padding-block:.25em}
 main:has(nav.pad) .readings{gap:.12rem .6rem;min-height:0;line-height:1.35}
 main:has(nav.pad) p{font-size:13px;line-height:1.35}
}
</style>
</head>
<body>
<main>
<header><h1></h1><button type="button" id="again">重新载入</button></header>
<canvas width="720" height="600"></canvas>
<div class="readings" aria-live="polite"><div></div><strong></strong></div>
<nav aria-label="游戏操作"></nav>
<p></p>
</main>
<script>
(()=>{
 const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d')
 const setup=()=>{
___GAME___
 return {game,play,paint}
 }
 const {game,play,paint}=setup()
 const root=document.documentElement,nav=document.querySelector('nav'),buttons=new Map()
 document.title=document.querySelector('h1').textContent=game.title
 if(game.color&&CSS.supports('color',game.color))root.style.setProperty('--theme',game.color)
 document.querySelector('p').textContent=game.help||''
 const status=document.querySelector('.readings>div'),ending=document.querySelector('.readings strong')
 const restart=game.restart&&Object.hasOwn(game.keys,game.restart)?game.restart:''
 let closed=false
 function draw(action){
  if(closed&&action!==restart)return
  const [state,result]=play(action)
  ctx.setTransform(1,0,0,1,0,0)
  ctx.clearRect(0,0,720,600)
  ctx.beginPath()
  ctx.save()
  paint(ctx)
  ctx.restore()
  status.replaceChildren(...(Array.isArray(state)?state:[state]).map(value=>{
   const field=document.createElement('output')
   field.textContent=value
   return field
  }))
  ending.textContent=result||''
  closed=!!result
  for(const b of nav.children)b.disabled=closed
 }
 const again=document.querySelector('#again')
 if(restart)again.textContent=restart
 const headerAction=restart||'重新开始'
 const keys=Object.entries(game.keys).filter(([label])=>label!==headerAction)
 if(game.keys[headerAction])buttons.set(game.keys[headerAction],again)
 nav.style.setProperty('--key',Math.max(74,...keys.map(([label])=>Array.from(label).length*17+16))+'px')
 const arrows={ArrowLeft:'←',ArrowRight:'→',ArrowUp:'↑',ArrowDown:'↓'}
 for(const [label,code] of keys){
  const b=document.createElement('button')
  b.type='button';b.textContent=label
  if(code){
   const key=document.createElement('kbd')
   key.textContent=arrows[code]||(code==='Space'?'空格':code.replace(/^(Key|Digit)/,''))
   key.setAttribute('aria-hidden','true')
   b.append(key);buttons.set(code,b)
  }
  b.onclick=()=>draw(label)
  nav.append(b)
 }
 const directions=Object.keys(arrows)
 if(directions.every(code=>buttons.get(code)?.parentElement===nav)){
  nav.className='pad'
  for(const code of directions)buttons.get(code).dataset.arrow=code
 }
 again.onclick=restart?()=>draw(restart):()=>location.reload()
 document.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return
  if(e.target===again&&(e.code==='Enter'||e.code==='Space'))return
  const key=buttons.get(e.code)
  if(!key)return
  e.preventDefault()
  if(!e.repeat&&(!closed||key===again))key.click()
 })
 draw('')
})()
</script>
</body>
</html>`
