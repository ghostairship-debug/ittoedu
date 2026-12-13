// Offline research only. Use native SVG shaping to derive the opaque sample.
// The search works on shape and subject coverage, independent of the artwork.
// White parts of a glyph, including counters, do not count as ink.
(() => {
 const panel = document.createElement('details')
 panel.id='choices'
 panel.innerHTML='<summary>按实际笔画试排</summary><p>在穿行构图中点一个字，比较轮廓切过它和避开它的实际位置。只移动整行，不改字形。</p><div id="letters"></div><p id="result" aria-live="polite"></p><div id="picks" style="display:flex;gap:12px;flex-wrap:wrap"></div>'
 $('art').closest('section').append(panel)
 let epoch=0, aim=1
 const say=s=>$('result').textContent=s
 function button(parent,text,fn) {
   const b=document.createElement('button')
   b.type='button'; b.textContent=text; b.onclick=fn; parent.append(b)
   return b
 }
 function rebuild() {
   ++epoch
   delete panel.dataset.evidence
   const single=$('seat').value!=='inside' && $('type').children.length===1
   panel.hidden=!single
   $('letters').replaceChildren()
   $('picks').replaceChildren()
   say('')
   if(!single) return
   Array.from($('words').value).forEach((ch,i)=>{
     if(!ch.trim()) return
     const letter=button($('letters'),ch,()=>{aim=i;rebuild()})
     letter.setAttribute('aria-pressed',i===aim)
   })
   if(panel.open) study(epoch).catch(()=>{say('这条轮廓和文字未生成可比较的试稿。')})
 }
 // Rasterize just the text group at its measured origin. Do not inspect the page bitmap.
 async function ink(w,h,dx,dy) {
   const markup=new XMLSerializer().serializeToString($('type'))
   const image=new Image()
   image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="'+NS+'" width="'+w+'" height="'+h+'"><g transform="translate('+dx+' '+dy+')">'+markup+'</g></svg>')
   await image.decode()
   const canvas=document.createElement('canvas')
   canvas.width=w; canvas.height=h
   const ctx=canvas.getContext('2d')
   ctx.drawImage(image,0,0)
   return ctx.getImageData(0,0,w,h).data
 }
 async function study(stamp) {
   const started=performance.now(), line=$('type').firstElementChild
   if(!line||!$('letters').children.length) return
   const str=Array.from(line.textContent)
   if(!str[aim]?.trim()) {aim=str.findIndex(c=>c.trim());return rebuild()}
   const b=$('type').getBBox(), width=Math.ceil(b.width), height=Math.ceil(b.height)
   const shape=transformShape(), left=$('seat').value==='left'
   if(!shape||width>W||height>H||!width||!height) return say('字块或轮廓不适合横向移动。')
   const band=findBand(shape,width,height,H*$('level').value/100,true)
   if(!band) return say('形体未覆盖当前画幅。')
   const start=str.slice(0,aim).join('').length, end=start+str[aim].length-1
   const a=Math.max(0,Math.floor(line.getStartPositionOfChar(start).x-b.x))
   const z=Math.min(width,Math.ceil(line.getEndPositionOfChar(end).x-b.x))
   const mask=await ink(width,height,-b.x,-b.y)
   if(stamp!==epoch) return
   const top=Math.round(band.cy-b.height/2), edge=left?band.l:band.r
   const inkPoints=[], otherPoints=[]
   for(let y=0;y<height;y++) for(let x=0;x<width;x++){
     if(mask[(y*width+x)*4+3]>=128) (x>=a&&x<z?inkPoints:otherPoints).push((top+y)*W+x)
   }
   if(!inkPoints.length) return say('选区内没有可测字迹。')
   const moves=[]
   const covered=p=>shape[p*4+3]>=128
   for(let at=0;at<=100;at++){
     const x=edge-b.width*(left?at/100:1-at/100)
     if(x>=0&&x+b.width<=W&&top>=0&&top+height<=H) moves.push({at,dx:Math.round(x)})
   }
   if(!moves.length) return say('保留当前字幅时，轮廓交点两侧都容不下整行。')
   const variants=boundaryOptions(W,shape,inkPoints,otherPoints,moves,+$('at').value)
   if(!variants.length) return say('当前能移动的范围里，找不到让边界穿过这个字的落点。')
   const cut=variants[0]
   say('候选 '+moves.length+' 处。数字为所选字墨迹落在形内的比例。点小图采纳，可继续调整。')
   for(const item of variants){
     const title=item===cut?'跨过笔画':item.side||item.seam?'减少切分':'避开笔画'
     const adopt=button($('picks'),title+'　'+(100*item.inside/inkPoints.length).toFixed(1)+'%',()=>{
       $('at').value=item.at
       $('at').dispatchEvent(new Event('input',{bubbles:true}))
     })
     adopt.dataset.move=item.at
     const cv=document.createElement('canvas'),h=cv.height=height+16
     cv.width=width;cv.style='display:block;width:100%;margin:8px 0;max-width:400px'
     adopt.style='max-width:min(100%,400px);flex:1 1 280px'
     const c=cv.getContext('2d'),pixels=c.createImageData(width,h)
     const rgb=id=>$(''+id).value.slice(1).match(/../g).map(s=>parseInt(s,16))
     const fg=rgb($('negative').checked?'paper':'ink'),bg=rgb($('negative').checked?'ink':'paper')
     for(let y=0;y<h;y++)for(let x=0;x<width;x++){
       const bit=covered((top+y-8)*W+item.dx+x), m=(y<8||y>=height+8)?0:mask[((y-8)*width+x)*4+3]/255
       const o=(y*width+x)*4
       for(let k=0;k<3;k++)pixels.data[o+k]=(bit?fg:bg)[k]*(1-m)+(bit?bg:fg)[k]*m
       pixels.data[o+3]=255
     }
     c.putImageData(pixels,0,0);adopt.append(cv)
     if(item.others)adopt.append('边界也碰到其他字的笔画')
   }
   const report={subject:str[aim],origin:+$('at').value,ink:inkPoints.length,count:moves.length,
     variants:variants.map(({at,inside,seam,others})=>({at,inside,seam,others})),ms:performance.now()-started}
   panel.dataset.evidence=JSON.stringify(report)
 }
 panel.ontoggle=rebuild
 document.querySelector('aside').addEventListener('input',rebuild)
 document.querySelectorAll('nav button').forEach(b=>b.addEventListener('click',rebuild))
 if(location.hash==='#shape-study') {
    choose(1); panel.open=true
 }
 rebuild()
})()

