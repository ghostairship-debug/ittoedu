// Run from the repository root with AI_SCRATCH set. Each fixture is created independently.
// Only the native shape's paint is supplied to compose. The recipient is an editable text object.
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { equalComponentValue } = require('../../../src/shared/componentValue.ts')
const { readFile, writeFile, mkdtemp } = require('node:fs/promises')
const { DocumentHostService } = require('../../../src/main/workbench/DocumentHostService.ts')
const { CourseV10Driver } = require('../../../src/core/drivers/CourseV10Driver.ts')
const { createBlankCourseProjectV10 } = require('../../../src/core/course/createCourseProjectV10.ts')
const { createTextComponentData } = require('../../../src/components/text/data.ts')
const { TEXT_DEFINITION } = require('../../../src/components/text/adapters.ts')
const { defaultShapeData } = require('../../../src/components/shape/data.ts')
const { SHAPE_DEFINITION } = require('../../../src/components/shape/authoring.ts')
const dir = __dirname
const series = (n, fn) => Array.from({length:n}, (_,i)=>fn(i)).join('')
function page(title,width,height) {
  const project = createBlankCourseProjectV10(title)
  const slide = project.instances[project.rootIds[0]]
  slide.name = title
  slide.container.designSize = {width, height}
  function add([id, name, x, y, width, height], definition, data, style) {
    project.definitions[definition.id] ??= structuredClone(definition)
    project.instances[id] = {id, name, definitionId:definition.id, data, frame:{width,height,transform:[1,0,0,1,x,y]}, ...(style ? {style} : {})}
    slide.childIds.push(id)
  }
  const text = (id, copy, x, y, w, h, fontSize, color, extra={}) => {
    const data = createTextComponentData(copy)
    data.sizing.mode = 'fixed'
    Object.assign(data.appearance, {fontFamily:'Noto Sans SC', padding:0, lineHeight:1.12, verticalAlign:'middle', fontSize, color, ...extra})
    add([id, copy, x,y,w,h],TEXT_DEFINITION, data)
  }
  const shape = (frame, style) => {
    const data = defaultShapeData()
    Object.assign(data.style,{borderWidth:0,fillOpacity:style ? 0 : 1})
    add(frame,SHAPE_DEFINITION,data,style)
  }
  function drawing(id,name,x,y,w,h,body) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'">'+body+'</svg>'
    shape([id,name,x,y,w,h],{background:'url("data:image/svg+xml,'+encodeURIComponent(svg)+'") 0 0 / 100% 100% no-repeat', pointerEvents:'none'})
  }
  return {text,shape,drawing, model:{kind:'course-v10',project,resources:{assets:{},components:{}}}}
}

// One repeat is two half-folds. The crest and trough lie at x=380 and x=860.
function sediment() {
  const curve = 'M-100 69 C145 69 135 -69 380 -69 S615 69 860 69 S1095 -69 1340 -69'
  const band = (dy, color, thickness, other='') => '<path transform="translate(0 '+dy+')" d="'+curve+'" stroke="'+color+'" stroke-width="'+thickness+'" '+other+'/>'
  const layers = [
    band(-39,'#682e42',8,'opacity=".47"'),
    band(-32,'#ffe2a3',2),
    band(-23,'#fff0ac',8,'opacity=".48"'),
    band(-14,'#af4044',1.5),
    band(-7,'#863842',3),
    band(0,'#fff5ce',6),
    band(8,'#961e39',2),
    band(17,'#fead59',11,'opacity=".65"'),
    band(20,'#7b353a',2,'stroke-dasharray="2 5 7 6" opacity=".78"'),
    band(29,'#ae3440',6,'opacity=".63"'),
    band(36,'#61283b',2),
    band(43,'#ffc173',5,'opacity=".6"'),
    band(47,'#ffe5a7',1),
    band(56,'#61283b',12,'opacity=".66"'),
    band(56,'#f7925d',4,'stroke-dasharray="1 4"'),
  ].join('')
  return {base:'linear-gradient(172deg, #ffd163 3%, #fa9450 42%, #e95c44 77%, #b83748)',size:[960,100],clip:'box',
    tile:'<svg xmlns="http://www.w3.org/2000/svg" width="960" height="100" viewBox="0 0 960 100"><defs><g id="beds" fill="none">'+layers+'</g></defs>'+
      series(4,i=>'<use href="#beds" y="'+(i*100-148)+'"/>')+'</svg>'}
}

function strata() {
  const a = page('褶皱 · 读一条岩层',1440,810)
  const ink='#162f33', red='#ac3725'
  let seed=728
  const rand=()=> (seed=seed*16807%2147483647)/2147483647
  // Three separate ridgelines. Fine scratches and narrow ink hatching sit only in shadow.
  const ridge=(offset,amp,phase,jitter,color)=>{
    const points=[]
    for(let x=0; x<=1440; x+=6) {
      const lift=Math.max(0,Math.min(1,(x-450)/380))
      const peaks=0.38+0.25*Math.sin(.011*x+phase)+.18*Math.sin(.027*x+phase)+.11*Math.sin(.055*x)+rand()*jitter
      points.push(x+','+Math.round(offset-lift*amp*peaks-4*rand()))
    }
    return '<polygon points="0,320 '+points.join(' ')+' 1440,320" fill="'+color+'"/>'
  }
  const trees=series(96,i=>{
    const x=20+Math.round(rand()*1420)
    const y=302
    const s=(x<510?.08:.14)+rand()**3*(x<510?.34:1.04)
    return '<path transform="translate('+x+' '+y+') scale('+s.toFixed(2)+')" d="M0 -51L-6 -33L-3 -34L-10 -21L-6 -22L-15 -6L-2 -9V0H2V-9L14 -7L6 -22L11 -20L4 -34L7 -33Z"/>'
  })
  const grain=series(180,i=>'<circle r="'+(.24+rand()*.67).toFixed(1)+'" cx="'+Math.floor(rand()*115)+'" cy="'+Math.floor(rand()*94)+'"/>')
  a.drawing('hills','远山和地表林线',0,0,1440,810,`
    <defs>
      <pattern id="paper" width="115" height="94" patternUnits="userSpaceOnUse"><g fill="#522f25" opacity=".12">${grain}</g></pattern>
      <pattern id="ink" width="5" height="6" patternUnits="userSpaceOnUse"><path d="M-2 2L4 8M2 0L8 6" stroke="#fbe9ba" opacity=".44" stroke-width=".8"/></pattern>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#fbefd1"/><stop offset="1" stop-color="#f6d9a5"/></linearGradient>
    </defs>
    <rect width="1440" height="810" fill="#fff3dd"/><rect width="1440" height="304" fill="url(#sky)"/>
    <circle fill="#ea613c" cx="1085" cy="162" r="93"/>
    <path d="M740 137H1014M836 145H1103M1132 101H1333M1321 97H1245M961 180H1281" stroke="#ffead1" stroke-width="3" opacity=".9"/>
    ${ridge(289,195,1,.094,'#b0b098')}
    ${ridge(295,136,3,.068,'#789891')}
    ${ridge(310,108,4,.2,'#39605c')}
    ${ridge(323,105,4,.1,'url(#ink)')}
    <g fill="${ink}">${trees}<rect y="300" width="1440" height="10"/></g>
    <path d="M835 87q10 -5 22 5q4 -13 17 -13 M903 62q8 -3 14 5q5 -9 14 -9 M883 103q5 -1 11 4q1 -6 11 -7" stroke="${ink}" fill="none" stroke-width="2.5"/>
    <rect width="1440" height="810" fill="url(#paper)"/>
    <path d="M60 62H105" stroke="${red}" stroke-width="5"/>
  `)
  a.text('chapter','野外地质图谱',121,42,260,40,22,red,{bold:true,letterSpacing:4})
  a.text('topic','褶皱',53,84,310,132,115,ink,{fontFamily:'Noto Serif SC',bold:true,letterSpacing:4})
  a.text('guide','沿着白色薄层，从 A 追到 B。',61,225,560,42,27,ink)
  a.shape(['strata','岩层剖面',0,306,1440,365])
  // Both points are on the same thin pale layer, at 306 + 152 ± 69.
  a.drawing('leaders','同一岩层的两处弯曲',0,350,1440,375,
    [[380,39],[860,177]].map(([x,y])=>`
    <g transform="translate(${x} ${y})">
      <path d="M0 0 V${358-y}" fill="none" stroke="#fff4d2" stroke-width="5"/>
      <path d="M0 0 V${358-y}" fill="none" stroke="${ink}" stroke-width="2"/>
      <circle r="10" fill="${ink}" stroke="#fff3d1" stroke-width="3"/>
      <circle r="3" fill="#fff3d1"/>
      <circle cy="${365-y}" r="7" fill="${ink}"/>
    </g>`).join('')+
    `<path d="M0 322H1440" stroke="${ink}" stroke-width="4"/><g transform="translate(1316 353)" stroke="${ink}" stroke-width="2"><path d="M0 0H60"/>${series(13,i=>'<path d="M'+i*5+' 0v'+(i%3?5:10)+'"/>')}</g>`)
  a.text('arch','A   岩层向上拱起',159,729,442,46,28,ink,{align:'center',bold:true})
  a.text('trough','B   岩层向下弯曲',639,729,442,46,28,ink,{align:'center',bold:true})
  a.text('diagram','剖面示意',1177,730,203,44,20,'#61634e',{align:'right',letterSpacing:3})
  return a.model
}


function echo(){
  const b=page('回声 · 一声两响',840,1180)
  const white='#e3fff9', mint='#73ffe6'
  // Two wave trains travel in opposite directions. Their amplitudes and positions are illustrative.
  const arc=(x,y,r,dir)=>`M${x} ${y-r} Q${x+dir*r*.91} ${y} ${x} ${y+r}`
  const strokes=(x,y,dir,color)=>series(19,i=>{
    const r=28+i*3.4
    const dx=x+dir*i*22.6
    return `<path d="${arc(dx,y,r,dir)}" stroke="${color}" stroke-width="${i%4?2.5:5}" opacity="${.5+i/38}" fill="none"/>`
  })
  const lines=series(60,i=>{

    const rr=84+i*11

    return `<ellipse cx="420" cy="287" rx="${rr}" ry="${rr*.75}" opacity="${(.14+.1*Math.sin(i/5)).toFixed(2)}"/>`
  })
  b.drawing('reflection','声波往返示意',0,0,840,1180,`
    <defs>
      <radialGradient id="glow"><stop stop-color="#2754a4"/><stop offset="1" stop-color="#0e1435"/></radialGradient>
      <pattern id="grille" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r=".72" fill="#aec8fc" opacity=".28"/></pattern>
      <pattern id="hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0 V9" stroke="#7b95e8" stroke-width="3"/></pattern>
    </defs>
    <rect width="840" height="1180" fill="#0e1435"/>
    <ellipse cx="420" cy="297" rx="572" ry="480" fill="url(#glow)"/>
    <g fill="none" stroke-width="1" stroke="#8cb6fc">${lines}</g>
    <path stroke="#98c7ff" stroke-width="1" d="M62 93H778 M62 507H778 M62 974H778"/>
    <rect x="63" y="557" width="679" height="349" fill="url(#grille)"/>
    <rect x="738" y="557" width="40" height="349" fill="url(#hatch)"/>
    <path stroke="#c1dfff" stroke-width="5" d="M738 557V906"/>
    <path d="M202 643H738V820H199" fill="none" stroke="#e8e9fc" opacity=".36" stroke-dasharray="4 7" stroke-width="1.5"/>
    ${strokes(214,643,1,'#ffb176')}
    ${strokes(666,820,-1,mint)}
    <path d="M420 553h98m-14 -8 15 8 -15 8" fill="none" stroke="#ffb176" stroke-width="3"/>
    <path d="M518 919h-98m14 -8 -15 8 15 8" fill="none" stroke="${mint}" stroke-width="3"/>
    <path fill="#ffb176" d="M65 626H91L124 599V687L91 660H65Z"/>
    <path fill="none" stroke="#ffb176" stroke-width="5" stroke-linecap="round" d="M138 621Q158 643 138 665 M152 608Q184 643 152 678"/>
    <path d="M69 813c0 -55 78 -52 76 -8c-2 30 -21 28 -27 52c-5 18 -24 23 -37 8 M85 818c-5 -26 31 -35 39 -15c4 11 -4 18 -12 26c-3 3 -5 9 -5 12" stroke="${mint}" fill="none" stroke-width="6" stroke-linecap="round"/>
    <path d="M66 52h8m8 -6v13m8 -23v33m8 -44v54m8 -41v28m8 -21v14m8 -7h8" stroke="${mint}" stroke-width="4" stroke-linecap="round"/>
  `)
  b.text('index','声音实验室',150,29,311,44,22,mint,{bold:true,letterSpacing:4})
  b.text('english','E C H O',570,22,208,58,27,white,{fontFamily:'Arial',bold:true,align:'right',letterSpacing:6})
  b.text('echo','回声',18,99,804,375,333,white,{bold:true,align:'center',letterSpacing:3,lineHeight:1})
  b.text('voice','原声',48,693,126,36,23,'#ffb176',{align:'center',bold:true,letterSpacing:2})
  b.text('repeat','回声',48,882,126,36,23,mint,{align:'center',bold:true,letterSpacing:2})
  b.text('wall','墙面',675,909,113,39,22,white,{align:'right',letterSpacing:3})
  b.text('question','只喊了一声，怎么听见两声？',60,1003,733,68,45,white,{bold:true})
  b.text('explain','声音传到墙面，再反射回来。晚到的那一声就是回声。',62,1084,736,49,26,'#c2dbf5')
  return b.model
}

const frontier = (snapshot,instanceId) => ({kind:'course-instance',surfaceId:snapshot.model.project.rootIds[0],instanceId})
async function hostFor(label) {
  return new DocumentHostService(await mkdtemp(join(process.env.AI_SCRATCH,label+'-')))
}
const file = key=>join(dir,key+'.glx')
const driver=new CourseV10Driver()
const receipt={}
async function nativeEdit(host,key,template,source) {
  const before=await host.internalAPI.create(template,key+'.glx')
  const targetObject=frontier(before,key)
  const row=receipt[key]={projectId:template.project.id,title:template.project.title,designSize:template.project.instances[template.project.rootIds[0]].container.designSize}
  const gateway=host.tools, runId=randomUUID()
  const documents=[{documentId:before.documentId,writable:[targetObject],selection:[targetObject]}]
  if(source) documents.push({documentId:source.documentId,writable:[]})
  await gateway.beginRun({runId,actor:'agent',documents,fileAccess:{permission:'workspace',workspaceRoot:dir}})
  gateway.setInitialToolProfile(runId,'content-edit',{capabilityProfile:'glx'})
  try {
    const target=await gateway.issueTarget(runId,before.documentId,targetObject)
    let request
    if (source) {
      const from=frontier(source,'strata')
      const handle=await gateway.issueTarget(runId,source.documentId,from,{readOnly:true,observed:source})
      row.origin={file:'strata.glx',projectId:source.model.project.id,object:from,readOnly:true,writable:[],handle}
      request={name:'object.update',input:{target,properties:{appearanceFrom:{target:handle,fields:['paint']}}}}
    } else request={name:'object.compose',input:{target,paint:sediment()}}
    const start=performance.now()
    const result=await gateway.execute(runId,randomUUID(),request)
    row.edit={request,inputUtf8Bytes:Buffer.byteLength(JSON.stringify(request.input)),ms:+(performance.now()-start).toFixed(2),kind:result.kind,status:result.result?.status,advisories:result.advisories??[]}
    if(result.result?.status!=='applied')throw Error(JSON.stringify(result).slice(0,1800))
    const saveStart=performance.now()
    const {snapshot,savedRevision,warnings}=await host.saveWithFact(before.documentId,file(key))
    row.save={path:snapshot.binding.path,savedRevision,currentRevision:snapshot.revision,dirty:snapshot.dirty,warnings,ms:+(performance.now()-saveStart).toFixed(2)}
    if (source) row.origin.unchanged=(await host.internalAPI.read(source.documentId)).revision===source.revision
  }finally{await gateway.stop(runId)}
  await readBack(key,row,before.model,source?.model)
}
async function readBack(key,row,original,source) {
  const bytes=await readFile(file(key))
  const read=driver.load(bytes).project
  const baseline=original.project.instances
  // Rereading on its own reconstructs the fixture, whose sole random instance ID names the root.
  const root=read.rootIds[0], initialRoot=original.project.rootIds[0]
  if(root!==initialRoot){
    baseline[root]={...baseline[initialRoot],id:root}
    delete baseline[initialRoot]
  }
  const obj=read.instances[key], initial=baseline[key]
  row.coldRead={projectId:read.id,fileBytes:bytes.length,objectCount:Object.keys(read.instances).length-1,definition:obj.definitionId,frame:obj.frame,
    styleKeys:Object.keys(obj.style??{}),shapeFillOpacity:obj.data.style?.fillOpacity,backgroundClip:obj.style?.backgroundClip,
    backgroundUtf8Bytes:Buffer.byteLength(obj.style?.background||''),frameRetained:equalComponentValue(initial.frame,obj.frame)}
  if(source){
    row.coldRead.savedBody=obj.data.content
    row.coldRead.textDataRetained=equalComponentValue(initial.data,obj.data)
    row.coldRead.sameMaterialAsSource=obj.style?.background===source.project.instances.strata.style?.background
    row.coldRead.otherObjectsChanged=[...new Set([...Object.keys(read.instances),...Object.keys(baseline)])].filter(id=>id!==key&&!equalComponentValue(read.instances[id],baseline[id]))
  }
  await writeFile(join(dir,'receipt.json'),JSON.stringify(receipt,null,2))
  console.log(JSON.stringify({key,request:row.edit.request.name,utf8:row.edit.inputUtf8Bytes,ms:row.edit.ms,save:row.save,coldRead:row.coldRead}))
}
async function main(){
  if(process.argv.includes('--read-back')) {
    Object.assign(receipt,JSON.parse(await readFile(join(dir,'receipt.json'),'utf8')))
    await readBack('strata',receipt.strata,strata())
    const fromDisk=driver.load(await readFile(file('strata')))
    await readBack('echo',receipt.echo,echo(),fromDisk)
    return
  }
  await nativeEdit(await hostFor('fold'),'strata',strata())
  const freshHost=await hostFor('sound')
  const fromDisk=await freshHost.internalAPI.open(file('strata'))
  await nativeEdit(freshHost,'echo',echo(),fromDisk)
}
main().catch(err=>{console.error(err.stack);process.exitCode=1})


