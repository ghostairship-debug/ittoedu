// Search translations of a foreground relative to a painted region.
// Inputs are body pixels in row-major order and candidate displacements.
// Caller keeps the foreground within the surface and supplies geometry in one coordinate system.
function boundaryOptions(width, region, target, rest, moves, origin) {
 const has = p=>region[p*4+3]>=128
 const edge = (p,v)=>p%width!==0 && has(p-1)!==v ||
   p%width!==width-1 && has(p+1)!==v ||
   p>=width && has(p-width)!==v ||
   (p+width)*4<region.length && has(p+width)!==v
 const options=moves.map(({at,dx})=>{
   let inside=0,seam=0,others=0
   for(const index of target){
     const p=index+dx, v=has(p)
     inside+=v
     seam+=+edge(p,v)
   }
   for(const index of rest)others+=+edge(index+dx,has(index+dx))
   return {at,dx,inside,side:Math.min(inside,target.length-inside),seam,others}
 })
 const near=(u,v,at)=>Math.abs(u.at-at)-Math.abs(v.at-at)
 const cut=options.filter(o=>o.side && o.seam)
   .sort((u,v)=>v.side-u.side||u.others-v.others||near(u,v,origin))[0]
 if(!cut) return []
 const spare=options.filter(o=>o.at!==cut.at)
   .sort((u,v)=>u.side-v.side||u.seam-v.seam||u.others-v.others||near(u,v,cut.at))[0]
 return [cut,spare].filter(Boolean)
}
