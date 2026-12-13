/** Build a file:// comparison from recorded screenshots. No replay or redrawing. */
const fs = require('node:fs')
const { resolve } = require('node:path')
const root = resolve(__dirname,'../../../../output/amp-r6/clearance')
const summary = JSON.parse(fs.readFileSync(resolve(root,'summary.json'),'utf8'))

function comparison(entry) {
  const name = entry.name.split('/').pop()
  const data = JSON.parse(fs.readFileSync(resolve(root,name,'report.json'),'utf8'))
  const column = (key,stem,label) => {
    const file = name + '/' + stem
    const crops = data[key].states.map((state,i) => {
      const row = state.labels.find(label => label.side === (i ? 'below' : 'above'))
      const [l,t,r,b] = row.range, [, ,width,height] = state.viewport
      const margin = b - t, edge = state.border.outer[i ? 3 : 1]
      const x = Math.floor(l-margin), y = Math.floor(Math.min(t,edge)-margin)
      const w = Math.ceil(r+margin)-x, h = Math.ceil(Math.max(b,edge)+margin)-y
      const title = i ? '点击后 · 揭示' : '点击前 · 提示'
      const gap = row.inkClearance >= 0 ? '净空 ' + row.inkClearance + ' px' : '边线越过文字外沿 ' + (-row.inkClearance) + ' px'
      return `<a href="${file}-${state.phase}.png"><div style="aspect-ratio:${w}/${h}"><img alt="${title}" src="${file}-${state.phase}.png" style="width:${width*100/w}%;left:${-x*100/w}%;top:${-y*100/h}%"></div></a>
        <p>${title}　${gap}<br>字迹与描边共用 ${row.borderPixels} 个像素</p>`
    })
    return `<article><h3>${label}</h3>${crops.join('')}</article>`
  }
  return `<section><h2>${name}　<small>可行 padding 为 ${data.solve.min}–${data.solve.max} px</small></h2>
    <main>${column('baseline','original','原稿 · '+data.original+' px')}
    ${column('padded','padded','只改衬底 · '+data.solve.nearest+' px')}
    ${column('resized','resized','再放大标题框 · 间距保持')}</main>
    <footer><a href="${name}/report.json">实测数据</a>　<a href="${name}/padded.glx">衬底调整稿 GLX</a>　<a href="${name}/resized.glx">改框稿 GLX</a></footer></section>`
}

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>边线压到了哪些字</title>
<style>
body{margin:clamp(18px,4vw,56px) auto;padding:0 3vw;max-width:1530px;font:16px/1.6 system-ui,sans-serif;background:#f4f3ed;color:#193737}
h1,h2,h3,p{margin:.35em 0}h1{font-size:clamp(26px,3vw,42px)}h2{margin-top:1.3em;border-top:1px solid #b3beb6;padding-top:.5em}
small{font-size:15px;font-weight:500}main{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}article{background:#fff;padding:.8em;min-width:0}
article div{position:relative;overflow:hidden;margin-top:12px;background:#eee}img{position:absolute;max-width:none;image-rendering:pixelated}
p,footer{font-size:14px;color:#395b5a}a{color:#185657}footer{margin-top:.6em}@media(max-width:965px){main{grid-template-columns:1fr}}
</style>
<h1>边线压到了哪些字</h1>
<p>实图按字迹位置裁出，点击局部可打开完整截图。数值来自原尺寸 Chrome 渲染。这里让边线与字迹之间至少空出一行像素。</p>
${summary.samples.map(comparison).join('')}
<p>两稿同源。调整只处理边线，保留标题原文、装饰和点击行为。两稿的揭示文字框始终与标题框相距 ${summary.samples[0].applied.find(row => row[0] === 'below')[1]} px。</p></html>`
fs.writeFileSync(resolve(root,'index.html'),html)
