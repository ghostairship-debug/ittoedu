// Contrast within the original fixed authoring rectangle. No label-aware pixel masks.
const fs=require('node:fs'),{PNG}=require('pngjs')
const dir='docs/creative-production/quality/'
const results={}
for(const name of ['quartz','cobalt','oak','bay','shale','flint']){
 const file=dir+(['quartz','cobalt'].includes(name)?'round4':'round5')+'/evidence/'+name+'/page.png'
 const {width,height,data}=PNG.sync.read(fs.readFileSync(file))
 if(width!==1280||height!==720)throw Error(file)
 const lin=Array.from({length:256},(_,i)=>i/255<=.04045?i/3294.6:((i/255+.055)/1.055)**2.4)
 const light=new Float32Array(width*height)
 for(let i=0;i<light.length;i++)light[i]=.2126*lin[data[i*4]]+.7152*lin[data[i*4+1]]+.0722*lin[data[i*4+2]]
 results[name]={}
 for(const step of [4,8,16]){
  const xs=width/step,ys=height/step,signal=new Float64Array(xs*ys)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)signal[Math.floor(y/step)*xs+Math.floor(x/step)]+=light[y*width+x]/step/step
  const boxes=[{sum:0,n:0},{sum:0,n:0}]
  for(let i=1;i<ys-1;i++)for(let j=1;j<xs-1;j++){
    const x=(j+.5)*step,y=(i+.5)*step,k=i*xs+j
    const b=boxes[Number(x>=290&&x<990&&y>=230&&y<400)]
    b.sum+=Math.hypot(signal[k-1]-signal[k+1],signal[k-xs]-signal[k+xs])/2
    b.n++
  }
  const [outer,inner]=boxes.map(o=>o.sum/o.n)
  results[name][xs]={inner,outer,ratio:inner/outer}
 }
}
fs.writeFileSync(dir+'round5/methods/contrast.json',JSON.stringify(results,null,2))
for(const [k,v] of Object.entries(results))console.log(k, [320,160,80].map(n=>v[n].ratio.toFixed(2)),v[160].inner.toFixed(3),v[160].outer.toFixed(3))