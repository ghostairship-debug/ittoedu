// Use the exact same boundary search on an existing vector drawing, without type.
const path=require('node:path'),fs=require('node:fs'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright')
async function main(){
 const out=path.resolve('output/amp-r6/structure')
 fs.mkdirSync(out,{recursive:true})
 const browser=await chromium.launch({channel:'chrome',args:['--disable-gpu']})
 try{
   const p=await browser.newPage({offline:true,viewport:{width:810,height:260}})
   await p.goto(pathToFileURL(path.resolve(__dirname,'../curves/index.html')).href)
   await p.addScriptTag({path:path.resolve(__dirname,'boundary.js')})
   const receipt=await p.evaluate(async()=>{
     const w=400,h=240, stage=document.getElementById('stage')
     const strip=document.createElement('div')
     strip.style='position:fixed;inset:0;background:#eee9df;display:flex;gap:10px;align-items:center;z-index:20'
     strip.id='mounted'; document.body.append(strip)
     const canvas=()=>Object.assign(document.createElement('canvas'),{width:w,height:h})
     const mask=canvas().getContext('2d'), subject=canvas().getContext('2d')
     const layer=new Image()
     const defs=stage.querySelector('defs').outerHTML
     layer.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240">'+defs+'<use href="#dark" transform="translate(70 186) scale(4.25)"/></svg>')
     await layer.decode()
     subject.drawImage(layer,0,0)
     const alpha=subject.getImageData(0,0,w,h).data, points=[]
     for(let i=3;i<alpha.length;i+=4) if(alpha[i]>=128)points.push((i-3)/4)
     mask.fillStyle='#151a30';mask.fill(new Path2D('M147 0 Q169 168 300 240 H400V0Z'))
     const shape=mask.getImageData(0,0,w,h).data
     const moves=Array.from({length:131},(_,i)=>({at:i,dx:2*i}))
     const results=boundaryOptions(w,shape,points,[],moves,65)
     if(results.length!==2)throw Error('No comparison')
     for(const result of results){
       const frame=canvas(),g=frame.getContext('2d')
       strip.append(frame)
       g.fillStyle='#e59783';g.fillRect(0,0,w,h)
       g.drawImage(mask.canvas,0,0);g.drawImage(subject.canvas,result.dx,0)
     }
     return {node:'curves #stage #dark',count:moves.length,pixels:points.length,results}
   })
   await p.locator('#mounted').screenshot({path:path.join(out,'graphic.png')})
   fs.writeFileSync(path.join(out,'graphic.json'),JSON.stringify(receipt,null,2)+'\n')
   console.log(receipt)
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
