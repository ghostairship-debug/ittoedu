// @vitest-environment node
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { compileHtml, ReaderSources } from '../../../src/core/delivery/html'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { editorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { editProgramStructure, inspectProgramStructure } from '../../../src/shared/html/programStructure'
import { canvasDelta, canvasRecord } from '../../../src/shared/html/v2/glxCanvasRows'
import { launchTestChromium } from '../../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {} }))

// J04's original two-view map. The hit list is in the opposite order,
// and moving the east gate must keep both live viewport-relative getters.
const map = `const pins=[{id:"east",name:"东门",get x(){return eastCenterX()-70},y:171},{id:"west",name:"西门",x:90,y:120}];
const areas=[{id:"west",name:"西门",x:80,y:110},{id:"east",name:"东门",get x(){return eastCenterX()-80},y:161}];
const canvas=document.querySelector("canvas"), ctx=canvas.getContext("2d"), result=document.querySelector("output");
let focus=true;
const transform=()=>new DOMMatrix().translate(focus?80:0,focus?20:0).scale(focus?.82:1);
function eastCenterX(){
 return new DOMPoint(canvas.width*.84,0).matrixTransform(transform().inverse()).x;
}
function render(){
 ctx.clearRect(0,0,canvas.width,canvas.height);
 ctx.save();ctx.setTransform(transform());
 ctx.fillStyle="#42627c";ctx.fillRect(0,168,1000,10);
 ctx.font="bold 32px sans-serif";ctx.textAlign="center";
 for(const pin of pins){
   ctx.fillStyle=pin.id==="east"?"#fa9076":"#80e1ce";
   ctx.fillRect(pin.x,pin.y,140,100);
   ctx.fillStyle="#12213b";ctx.fillText(pin.name,pin.x+70,pin.y+61);
 }
 ctx.restore();
}
canvas.onclick=e=>{
 const r=canvas.getBoundingClientRect(),q=new DOMPoint((e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height).matrixTransform(transform().inverse());
 const gate=areas.find(p=>q.x>=p.x&&q.x<p.x+160&&q.y>=p.y&&q.y<p.y+120);
 result.textContent=gate?gate.name:"不是入口";
};
document.querySelector("button").onclick=()=>{focus=!focus;result.textContent="请选择一个入口";render()};
render();`
const entry = 'index.html'
const html = '<!doctype html><style>body{padding:60px}canvas{width:100%}</style>' +
  '<canvas width="1000" height="320"></canvas><button>切换</button><output></output><script type="module" src="./map.js"></script>'
function project(source: string, script = map) {
  return modelToProjectData(createGlxModel({ title: '入口', entry, files: {
    [entry]: Buffer.from(source), 'map.js': Buffer.from(script),
  } }))
}
const options = { editing: true, renderOffice: async () => '', mediaUrl: () => '' }
const host = `
  import { createRoot } from 'react-dom/client'
  import { GlxSurface } from './src/renderer/glx/GlxSurface'
  import { useGlxInline } from './src/renderer/glx/useGlxInline'
  import { GlxLiveFrame } from './src/renderer/glx/GlxLiveFrame'
  const {project, preview} = window
  const {id:pageId,path} = project.deck.pages[0]
  const error = message => window.errors.push(message)
  function Editor() {
    const inline = useGlxInline({ active:true, pageId, revision:3, project,
      onError:error, onDirtyChange:()=>{}, onOpen:()=>error('unexpected source editor'),
      onCommit:async (...args)=>window.saved.push(args) })
    return <>
      <GlxSurface {...inline.surface} project={project} pageId={pageId} preview={false} selected={[]} onSelect={()=>{}}
        onError={error} renderFile={()=><div className="glx-live-host" style={{position:'relative',width:'100%',height:'100%'}}>
          <GlxLiveFrame active playing={false} source={project.files[path]} project={project} pageId={pageId} path={path}
            revision={3} onError={error} url={'data:text/html;charset=utf-8,'+encodeURIComponent(preview)} />
        </div>} />
      {inline.overlay}
    </>
  }
  createRoot(document.querySelector('main')).render(<Editor />)`

it('从画面拖动实际绘制记录，明确选择同移后一次改回外链原件，交付页两种视角都能点中', async () => {
  const data = project(html)
  const preview = await renderGlxSource(data, entry, options)
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, outdir: 'in-memory', platform: 'browser', jsx: 'automatic',
    loader: { '.woff2':'dataurl', '.woff':'dataurl', '.ttf':'dataurl' }, define: { 'process.env.NODE_ENV':'"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport:{ width:1100, height:720 }, offline:true })
    page.setDefaultTimeout(4000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('https://inline.test/**', route => route.fulfill({ contentType: 'text/html',
      body:'<!doctype html><main style="width:1050px;height:650px"></main><style>.glx-frame{width:100%;height:100%;border:0}</style>' }))
    await page.goto('https://inline.test/')
    await page.evaluate(props => Object.assign(window, props, { saved:[], errors:[] }) && true, { project:data, preview })
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content:file.text })
      else await page.addScriptTag({ content:file.text })
    }
    const canvas = page.frameLocator('iframe').locator('canvas')
    await canvas.waitFor()
    const frame = (await page.locator('iframe').boundingBox())!
    const unit = await canvas.evaluate(el => {
      const r = el.getBoundingClientRect()
      return { x:r.x/innerWidth, y:r.y/innerHeight, width:r.width/innerWidth, height:r.height/innerHeight }
    })
    const b = { x:frame.x+frame.width*unit.x, y:frame.y+frame.height*unit.y,
      width:frame.width*unit.width, height:frame.height*unit.height }
    const move = (x: number) => page.mouse.move(b.x + x*b.width, b.y + .63*b.height)
    const saved = () => page.evaluate(() => Reflect.get(window,'saved') as [string,string,number,{path:string}][])
    await move(.84)
    await page.mouse.down()
    await move(.54)
    await page.mouse.up()
    const together = page.getByRole('button', { name: '同移点击范围' })
    await together.waitFor()
    const left = async () => (await page.locator('rect[aria-label="点击范围"]').boundingBox())!.x
    const before = await left()
    await together.click()
    expect(before - await left()).toBeCloseTo(.3*b.width, -1)
    expect(await saved()).toHaveLength(0)
    // The next frame moves out from under the initial press. Apply must
    // still translate the original row using the axes seen when dragging.
    await canvas.evaluate(el => new Promise<void>(done => requestAnimationFrame(() => {
      el.style.transform = 'translateY(200px)'
      done()
    })))
    await page.getByRole('button', { name:'应用移动' }).click()
    await expect.poll(saved).toHaveLength(1)
    const [[path, next, revision, owner]] = await saved()
    expect([path, revision, owner.path]).toEqual(['map.js', 3, entry])
    expect(next).toContain('get x(){return eastCenterX()')
    expect(next).toContain('name:"西门",x:80,y:110')
    expect(next).not.toContain('__glxCanvas')
    expect(await page.evaluate(() => Reflect.get(window,'errors'))).toEqual([])
    const reader = await compileHtml(html, entry, new ReaderSources(project(html, next)))
    expect(reader).not.toContain('__glxCanvas')
    await page.setContent(reader)
    const screen = page.locator('canvas')
    const click = async (x: number, y: number, expected: string) => {
      const rect = (await screen.boundingBox())!
      await screen.click({ position:{ x:x*rect.width, y:y*rect.height } })
      expect(await page.locator('output').textContent()).toBe(expected)
    }
    await click(.84, .63, '不是入口')
    await click(.54, .63, '东门')
    await page.getByRole('button', { name:'切换' }).click()
    await click(.474, .69, '东门')
    await click(.16, .53, '西门')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 25000)

it('独立 HTML 在数据列表里改第二条的 x 并勾选同移，重开后点击范围随西门移动', async () => {
  const source = html.replace('<script type="module" src="./map.js"></script>', '<script>' + map + '</script>')
  const bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import { ProgramStructureEditors } from './src/renderer/ui/ProgramStructureEditors'
    const sources = window.lists.map(list => ({ key:list.key, html:window.source, list,
      change:async edit => { window.edits.push(edit); return true } }))
    createRoot(document.querySelector('main')).render(<ProgramStructureEditors sources={sources} blocked={false} onIssue={console.error} />)
  `, loader:'tsx', resolveDir:process.cwd() }, bundle:true, write:false, outdir:'in-memory', platform:'browser',
    jsx:'automatic', define:{ 'process.env.NODE_ENV':'"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true })
    page.setDefaultTimeout(4000)
    await page.setContent('<main></main>')
    await page.evaluate(props => Object.assign(window, props) && true, { source, lists:inspectProgramStructure(source).lists, edits:[] })
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content:file.text })
      else await page.addScriptTag({ content:file.text })
    }
    const pins = page.locator('section.program-route').filter({ hasText:'pins' })
    await pins.getByRole('button', { name:'编辑数据「西门」' }).click()
    await pins.getByLabel('x', { exact:true }).fill('390')
    await pins.getByRole('checkbox', { name:/同移点击范围/ }).check()
    await pins.getByRole('button', { name:'应用' }).click()
    const edits = await page.evaluate(() => Reflect.get(window,'edits'))
    expect(edits).toHaveLength(1)
    const next = editProgramStructure(source, edits[0])!
    expect(next).toContain('name:"西门",x:390,y:120')
    expect(next).toContain('name:"西门",x:380,y:110')
    await page.setContent(next)
    const canvas = page.locator('canvas'), rect = (await canvas.boundingBox())!
    for (const [x,y,result] of [[.21,.50,'不是入口'],[.46,.50,'西门'],[.84,.63,'东门']] as const) {
      await canvas.click({ position:{ x:x*rect.width, y:y*rect.height } })
      expect(await page.locator('output').textContent()).toBe(result)
    }
  } finally { await browser.close() }
}, 15000)

it('内联同名记录按实际绘制对象定位，保留独立点击范围，遮挡处只移动能定位的前景', async () => {
  const inline = html.replace('<script type="module" src="./map.js"></script>', '<script>' +
    map.replaceAll('西门','东门')
      .replace('for(const pin of pins)', 'pins.reverse();for(const pin of pins)')
      .replace('ctx.restore();', 'ctx.restore();ctx.fillRect(790,180,40,40);ctx.fillRect(canvas.width*.87,180,36,40);') + '</script>')
  const data = project(inline)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true })
    await page.setContent(await renderGlxSource(data, entry, options))
    const hit = async (u: number) => editorHit.parse(await page.evaluate(u => new Promise(resolve => {
      const rect = document.querySelector('canvas')!.getBoundingClientRect()
      addEventListener('message', event => { if (event.data.type === 'glx.edit.hit' || event.data.type === 'glx.edit.miss') resolve(event.data) })
      window.postMessage({ type:'glx.edit.activate', request:1, x:(rect.x+rect.width*u)/innerWidth, y:(rect.y+rect.height*.63)/innerHeight }, '*')
    }), u))
    expect((await hit(.88)).canvasRow).toBeUndefined()
    const cover = (await hit(.81)).canvasRow!
    const moved = canvasRecord(entry, data.files, cover)!.move(12, 6, false)!
    expect(moved.source).toContain('fillRect(802,186,40,40)')
    expect(moved.source).toContain('eastCenterX()-70},y:171')
    expect(moved.source).toContain('eastCenterX()-80},y:161')
    const box = (await hit(.84)).canvasRow!
    const changed = canvasRecord(entry, data.files, box)!.move(-100, 10, false)!
    expect(changed.path).toBe(entry)
    expect(changed.source).toContain('eastCenterX()-170},y:181')
    expect(changed.source).toContain('eastCenterX()-80},y:161')
    expect(changed.source).toContain('name:"东门",x:90,y:120')
  } finally { await browser.close() }
}, 12000)

it('混绘的圆、裁切贴图和矩形各自移动，重绘保留其他图形和半径表达式', async () => {
  // Only the right half of the cropped tile is painted. Its left half and
  // the corners of the circle's bounding box must not select the shape.
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">' +
    '<rect width="20" height="20"/><rect x="30" width="10" height="20"/></svg>'
  let source = `<!doctype html><img hidden src="data:image/svg+xml,${encodeURIComponent(image)}">
    <canvas width="340" height="370"></canvas><script>
    window.onload=()=>{
      const pins=[{id:"ball",x:36,y:32},{id:"tile",x:112,y:12},{id:"box",x:202,y:12}];
      const canvas=document.querySelector("canvas"), c=canvas.getContext("2d"), img=document.querySelector("img");
      c.setTransform(1.25,0,0,1.25,10,8);
      for(const p of pins){
        if(p.id==="ball"){ c.beginPath(); c.arc(p.x,p.y,20,0,Math.PI*2); c.fill(); }
        else if(p.id==="tile") c.drawImage(img,20,0,20,20,p.x,p.y,40,40);
        else c.fillRect(p.x,p.y,40,40);
      }
      const ms=480;
      c.beginPath(); c.arc(55,150,35+3*Math.sin(ms/480),0,Math.PI*2); c.fill();
      c.fillRect(132,113,74,74);
    }
    </script>`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true })
    const draw = async () => {
      await page.goto('about:blank')
      await page.setContent(await renderGlxSource(project(source), entry, options))
    }
    const sample = (x: number, y: number) => page.evaluate(([x,y]) => {
      const canvas = document.querySelector('canvas')!, bounds = canvas.getBoundingClientRect()
      const u = 10 + 1.25*x, v = 8 + 1.25*y
      const box = Reflect.get(window,'__glxCanvas').lookup(canvas, bounds.x + u, bounds.y + v)
      return { box, alpha:canvas.getContext('2d')!.getImageData(u,v,1,1).data[3] }
    }, [x,y])
    await draw()
    expect((await sample(18,14)).box).toBeUndefined()
    expect((await sample(118,32)).box).toBeUndefined()
    const points = [[36,32],[144,32],[222,32],[55,150],[160,150]]
    for (const point of points) {
      const [x,y] = point, dy = y === 32 ? 48 : 88
      const { box } = await sample(x,y)
      expect(box, `应命中画布坐标 (${x}, ${y})`).toBeDefined()
      const delta = canvasDelta(box, 0, dy * 1.25)!
      expect(delta).toEqual({ dx:0, dy })
      const next = canvasRecord(entry, { [entry]:source }, box)!.move(delta.dx, delta.dy, false)!
      expect(next.path).toBe(entry)
      source = next.source
      point[1] += dy
      await draw()
      expect((await sample(x,y)).alpha).toBe(0)
      for (const [px,py] of points) expect((await sample(px,py)).alpha).toBe(255)
    }
    expect(source).toContain('35+3*Math.sin(ms/480)')
    expect(source).not.toContain('__glxCanvas')
  } finally { await browser.close() }
}, 12000)

it('动画用不透明底色清屏后命中当前帧，整条路径平移且保留相邻表达式', async () => {
  const source = `<canvas width="400" height="300"></canvas><script>
    const pen = document.querySelector("canvas").getContext("2d");
    pen.scale(2,2);
    function draw(t) {
      pen.fillStyle="white"; pen.fillRect(0,0,200,150);
      pen.fillStyle="black"; pen.beginPath();
      pen.moveTo(10,10); pen.lineTo(80,10);
      pen.quadraticCurveTo(80,70,45,80); pen.lineTo(10,10); pen.fill();
      pen.beginPath(); pen.arc(t*0.1+120,65-t,20+t,0,2*Math.PI); pen.fill();
      pen.fillRect(t*0.1-5,110,10,10);
    }
    draw(0)
  </script>`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true })
    await page.setContent(await renderGlxSource(project(source), entry, options))
    const [path, first, second, box] = await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!, bounds = canvas.getBoundingClientRect()
      const pick = (x:number, y:number) => Reflect.get(window,'__glxCanvas').lookup(canvas, bounds.x+2*x, bounds.y+2*y)
      const path = pick(47,30), first = pick(120,65)
      Reflect.get(window,'draw')(80)
      return [path, first, pick(128,15), pick(7,115)]
    })
    expect(second.row).toBe(first.row)
    const shape = canvasRecord(entry,{[entry]:source},path)!.move(8, -12, false)!
    expect(shape.source).toContain('moveTo(18,-2); pen.lineTo(88,-2)')
    expect(shape.source).toContain('quadraticCurveTo(88,58,53,68); pen.lineTo(18,-2)')
    expect(shape.source).toContain('arc(t*0.1+120,65-t,20+t')
    expect(canvasRecord(entry,{[entry]:source},second)!.move(-10,4,false)!.source).toContain('arc(t*0.1+110,69-t,20+t')
    expect(canvasRecord(entry,{[entry]:source},box)!.move(10,0,false)!.source).toContain('fillRect(t*0.1-(-5),110,10,10)')
  } finally { await browser.close() }
}, 12000)
