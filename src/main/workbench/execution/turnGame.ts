import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'

export const turnGameEntry: ModelToolDefinition = {
  name: 'game.create',
  description: '用户要制作自绘场景、按钮或按键操作的回合制单屏游戏时，优先用此项。按用户原话创作、试运行、保存为独立 HTML，默认 index.html。若另有后续工作填 finish=false。',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, finish: { type: 'boolean' } }, additionalProperties: false },
}

/** A turn is a synchronous state transition followed by a fresh drawing.
 * The author owns the game rules, input names, keyboard mappings and art. */
export const turnGameAuthor = `你创作单屏回合游戏。只交原生 JS，宿主提供页面、按键、触控和状态展示。顶层定义 const game={title:"游戏名",keys:{"动作名":"KeyboardEvent.code或空串"},help:"简短玩法",color:"#主题色"}。四向动作映射 ArrowUp 等方向键会形成手机十字键。标题栏默认重新载入页面，有存档时用 game.restart 指定 keys 中的重开动作名，由 play 重置局面和自己的存档。
共享常量和局面放顶层，原始布局照录，状态另存。play(a) 每次同步结算一次，首次 a 为空串，之后为按钮名。返回 [[独立读数文字,...],结局文字或空串,{ms:过渡毫秒数,primary:"结局主按钮名"}]，第三项和各字段可省。结局会锁定普通操作，primary 指定 keys 中一个仍可点击的动作，切换关卡、失败重试和最终重玩都能用它。
paint(ctx,t) 在清空的 720×600 画布绘制完整场景。方形棋盘设 game.height=720，主体铺满画幅，配合精细氛围、易分辨的造型和轨迹，标题与说明留在画外。需要动作过渡时 play 留存起止姿态并返回 ms，宿主逐帧从 t=0 绘至 1，静止时 t=1。新动作会中断旧动画，绘制不改局面。首行先写 {"click":"一个有效按钮名","text":"开局按它后变化的一个数组元素的完整原文"} 供宿主实测，text 与读数数组中某一项完全相同，不拼接多项，从第二行起直接写源码。`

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
body{margin:0;min-height:100vh;min-height:100svh;padding:max(14px,env(safe-area-inset-top)) 12px max(16px,env(safe-area-inset-bottom));background:radial-gradient(ellipse at 95% 5%,color-mix(in srgb,var(--theme) 24%,transparent),transparent 52%),radial-gradient(ellipse at 0 65%,color-mix(in srgb,var(--theme) 13%,transparent),transparent 65%),linear-gradient(160deg,#102335,#080e1a 75%)}
main{max-width:720px;margin:auto;overflow-wrap:anywhere;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
aside{display:contents}
header{display:flex;gap:10px;align-items:center;justify-content:space-between}
h1{font-size:clamp(23px,5vw,32px);letter-spacing:.05em;margin:0;font-weight:900;color:#f2fbff;text-shadow:0 2px 0 #030c20,0 0 20px color-mix(in srgb,var(--theme) 45%,transparent)}
button{color:inherit;font:inherit;cursor:pointer;touch-action:manipulation;min-height:46px;border:1px solid #ffffff38;background:#ffffff09;border-radius:13px;font-weight:700;padding:.62em .78em}
button:focus-visible{outline:3px solid white;outline-offset:2px}
#again{font-size:14px;flex:none;color:var(--light)}
canvas{background:#101c2d;display:block;width:min(100%,max(230px,calc((100svh - 295px)*var(--aspect))));height:auto;justify-self:center;border-radius:16px;outline:2px solid color-mix(in srgb,var(--light) 55%,transparent);box-shadow:0 9px 24px #03102480}
.readings>div{display:contents}output{min-width:0;max-width:100%;overflow-wrap:anywhere}.readings{display:flex;align-items:center;flex-wrap:wrap;gap:.3rem 1rem;line-height:1.5;min-height:3em;font-weight:650;font-variant-numeric:tabular-nums}
output{color:#edf7ff}
.ending{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:16px;background:linear-gradient(130deg,#162f47,#0c1e30);border:1px solid var(--light);border-radius:17px}
.ending:has(strong:empty){display:none}
strong{color:var(--light);font-size:1.2em;flex:1 1 9em}
.ending button,.ending #again{background:var(--light);color:#0a2032;border:0;padding-inline:1.1em;box-shadow:0 3px 0 var(--theme);font-size:1.1em}
.ending kbd{margin-left:8px}
nav[hidden]{display:none}
nav{display:flex;flex-wrap:wrap;gap:9px}
nav button{flex:auto;background:linear-gradient(180deg,color-mix(in srgb,var(--light) 78%,white),var(--light));color:#101725;border:1px solid #fff6;border-bottom:3px solid #0004;box-shadow:0 3px 6px #030b1855;display:flex;justify-content:center;align-items:center;gap:10px;line-height:1.3;min-width:0}
nav button:active{transform:translateY(1px)}
nav button:disabled{opacity:.52;cursor:default}
kbd{white-space:nowrap;padding:.04rem .32rem;font:600 .78em/1.4 system-ui;border-radius:4px;border:1px solid #10172560}
p{margin:0;font-size:.92rem;color:#d5deea;line-height:1.65}
@media(min-width:940px){
 body{display:grid;align-items:center}
 main{width:100%;max-width:1100px;grid-template-columns:minmax(0,1fr) minmax(300px,32%);gap:34px;align-items:center}
 canvas{width:min(100%,calc((100svh - 58px)*var(--aspect)))}
 aside{display:grid;gap:22px;grid-template-columns:minmax(0,1fr)}
 .readings{padding:16px 0;border-block:1px solid #ffffff28;gap:12px 18px}
 nav button{flex-basis:28%}
}
@media(max-width:939px){header{order:-1}}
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
 canvas{width:min(100%,max(220px,calc((100svh - 308px)*var(--aspect))))}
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
<canvas width="720" height="600"></canvas>
<aside>
<header><h1></h1><button type="button" id="again">重新载入</button></header>
<div class="readings" aria-live="polite"><div></div></div>
<div class="ending" aria-live="polite"><strong></strong></div>
<nav aria-label="游戏操作"></nav>
<p></p>
</aside>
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
 if(game.height)canvas.height=game.height
 canvas.style.setProperty('--aspect',720/canvas.height)
 document.title=document.querySelector('h1').textContent=game.title
 if(game.color&&CSS.supports('color',game.color))root.style.setProperty('--theme',game.color)
 document.querySelector('p').textContent=game.help||''
 const status=document.querySelector('.readings>div'),ending=document.querySelector('.ending strong')
 const restart=game.restart&&Object.hasOwn(game.keys,game.restart)?game.restart:''
 let frame,featured
 function scene(t){
  ctx.setTransform(1,0,0,1,0,0)
  ctx.clearRect(0,0,canvas.width,canvas.height)
  ctx.beginPath()
  ctx.save()
  paint(ctx,t)
  ctx.restore()
 }
 function draw(action){
  cancelAnimationFrame(frame)
  const [state,result,transition={}]=play(action)
  const ms=action&&!matchMedia('(prefers-reduced-motion: reduce)').matches?transition.ms:0
  if(ms>0){
   const start=performance.now()
   function animate(now){
    const t=Math.min(1,Math.max(0,(now-start)/ms))
    scene(t)
    if(t<1)frame=requestAnimationFrame(animate)
   }
   animate(start)
  }else scene(1)
  status.replaceChildren(...(Array.isArray(state)?state:[state]).map(value=>{
   const field=document.createElement('output')
   field.textContent=value
   return field
  }))
  ending.textContent=result||''
  if(featured){
   featured.slot.replaceWith(featured.button)
   featured=null
  }
  const primary=result&&actions.get(transition.primary)
  if(primary){
   const slot=document.createComment('')
   primary.replaceWith(slot)
   ending.after(primary)
   featured={slot,button:primary}
  }
  nav.hidden=!!primary
  for(const b of nav.children)b.disabled=!!result
 }
 const again=document.querySelector('#again')
 if(restart)again.textContent=restart
 const headerAction=restart||'重新开始'
 const actions=new Map([[headerAction,again]])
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
  actions.set(label,b)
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
  if(!e.repeat)key.click()
 })
 draw('')
})()
</script>
</body>
</html>`
