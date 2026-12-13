const fs = require('node:fs')
const path = require('node:path')
const { PNG } = require('pngjs')
const output = {}
for (const name of ['page','after']) {
  const [a,b] = ['quartz','transfer'].map(code => PNG.sync.read(fs.readFileSync(path.join(__dirname,'runs',code,'final',name+'.png'))))
  if(a.width!==b.width || a.height!==b.height) throw Error('画幅不同')
  let changed=0
  for(let k=0;k<a.data.length;k+=4) if(a.data.readUInt32BE(k)!==b.data.readUInt32BE(k)) changed++
  output[name]={width:a.width,height:a.height,changed}
}
console.log(JSON.stringify(output))

