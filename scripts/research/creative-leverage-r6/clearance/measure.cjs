const assert = require('node:assert/strict')
const { PNG } = require('pngjs')
const { sides, outside } = require('./interval.cjs')
const { publish } = require('./render.cjs')

const select = id => '[data-compiled-node=' + JSON.stringify(id) + ']'
const hidden = '[data-text-component-content]{visibility:hidden!important}'
const noShadow = '[data-text-component-content],[data-text-component-content] *{text-shadow:none!important}'
const bitmap = async (page, style) => PNG.sync.read(await page.screenshot({style}))
const changed = (a,b,x,y) => {
  const i = (y*a.width + x) * 4
  return a.data.readUInt32LE(i) !== b.data.readUInt32LE(i)
}
const bounds = rects => [0,1,2,3].map(i => (i < 2 ? Math.min : Math.max)(...rects.map(box => box[i])))

// Freeze just the paint, retaining both the CSS border's layout contribution
// and the shape's original bitmap origin. This temporary control is never saved.
function removeStroke(html, shapeId) {
  return html.replace(/(<script id="course-data"[^>]*>)([\s\S]+?)(<\/script>)/,
    (_, start, data, end) => {
      const payload = JSON.parse(data)
      payload.course.instances[shapeId].data.style.borderOpacity = 0
      return start + JSON.stringify(payload).replaceAll('<','\\u003c') + end
    })
}

// Sample actual painted strips, including half-pixel antialiasing. A solid
// rectangular border gives exactly two continuous runs on each centre line.
function measureBorder(on, off, frame) {
  const [l,t,r,b] = frame
  const axes = [on.width,on.height].map((size,axis) => {
    const runs = []
    for (let i = 0; i < size; i++) {
      const x = axis ? Math.floor((l+r)/2) : i, y = axis ? i : Math.floor((t+b)/2)
      if (!changed(on,off,x,y)) continue
      if (runs.at(-1)?.[1] === i) runs.at(-1)[1]++
      else runs.push([i,i+1])
    }
    // Web artwork can repaint independently between the two pages. Only
    // a strip touching the corresponding frame edge is a candidate border.
    return [frame[axis],frame[axis+2]].map(edge => {
      const adjacent = runs.filter(([a,b]) => a <= edge && b >= edge)
      assert.equal(adjacent.length,1,'missing edge at ' + edge + ': ' + JSON.stringify(runs))
      return adjacent[0]
    })
  })
  const [[left,right],[top,bottom]] = axes
  return { frame, outer:[left[0],top[0],right[1],bottom[1]], inner:[left[1],top[1],right[0],bottom[0]] }
}

// All text is hidden together for the border control. Each ink measurement is
// restricted to that text's own separate DOM lines. Ink excludes text shadows.
function inkMetrics(row, visible, blank, noStroke, border) {
  const range = bounds(row.lines)
  const [l,t,r,b] = range
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, borderPixels = 0
  for (let y = Math.max(0,Math.floor(t)); y < Math.min(visible.height,b); y++) {
    for (let x = Math.max(0,Math.floor(l)); x < Math.min(visible.width,r); x++) {
      if (!changed(visible,blank,x,y)) continue
      if (!row.lines.some(([u,v,w,h]) => x+1 > u && x < w && y+1 > v && y < h)) continue
      minX = Math.min(x,minX); minY = Math.min(y,minY)
      maxX = Math.max(x,maxX); maxY = Math.max(y,maxY)
      const inBox = ([x0,y0,x1,y1]) => x >= x0 && x < x1 && y >= y0 && y < y1
      if (inBox(border.outer) && !inBox(border.inner) && changed(blank,noStroke,x,y)) borderPixels++
    }
  }
  assert.ok(maxX >= 0, 'missing ink for ' + row.id)
  return { ...row, range, ink:[minX,minY,maxX+1,maxY+1], borderPixels }
}

async function settle(page) {
  await page.evaluate(async () => {
    await window.coursePlayerReady
    await document.fonts.ready
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
  })
}

async function snapshot(page, group, phase, noStroke, path) {
  await settle(page)
  const boxes = await page.evaluate(ids => {
    const rect = rect => [rect.left,rect.top,rect.right,rect.bottom]
    return Array.from(document.querySelectorAll('[data-compiled-node]')).flatMap(node => {
      const id = node.dataset.compiledNode
      if (!ids.includes(id) || !node.checkVisibility({visibilityProperty:true,opacityProperty:true})) return []
      const frame = rect(node.getBoundingClientRect())
      const body = node.querySelector('[data-text-component-content]')
      if (!body) return [{id, frame}]
      const walker = document.createTreeWalker(body,NodeFilter.SHOW_TEXT), lines = []
      while(walker.nextNode()) {
        if (!walker.currentNode.data.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(walker.currentNode)
        lines.push(...Array.from(range.getClientRects(),rect))
      }
      return [{id,frame,text:body.innerText,lines}]
    })
  }, group.all)
  if (path) await page.screenshot({path})
  const visible = await bitmap(page,noShadow)
  const blank = await bitmap(page,hidden)
  const border = measureBorder(blank,noStroke,boxes.find(row => row.id === group.shape).frame)
  const texts = boxes.filter(row => row.lines?.length).map(row => inkMetrics(row,visible,blank,noStroke,border))
  const anchor = texts.find(row => row.id === group.anchor)
  const labels = texts.filter(row => row.id !== group.anchor).map(row => {
    const side = group.side[row.id], i = sides.indexOf(side)
    return { ...row, side, frameGap:outside(row.frame,anchor.frame,i),
      rangeClearance:outside(row.range,border.outer,i), inkClearance:outside(row.ink,border.outer,i) }
  })
  return { phase, viewport:[0,0,visible.width,visible.height], anchor, labels, border,
    artwork:boxes.filter(row => !row.lines && row.id !== group.shape) }
}

async function measure(browser, model, group, prefix) {
  const {project} = model
  const viewport = project.instances[project.rootIds[0]].container.designSize
  const html = await publish(model)
  const errors = []
  async function load(content) {
    const page = await browser.newPage({ viewport, offline:true, deviceScaleFactor:1 })
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (/^https?:/i.test(request.url())) errors.push(request.url()) })
    await page.setContent(content)
    await settle(page)
    return page
  }
  const [page, control] = await Promise.all([load(html),load(removeStroke(html,group.shape))])
  try {
    const off = await bitmap(control,hidden + select(group.shape)+'{border-color:transparent!important}')
    const before = await snapshot(page,group,'before',off,prefix && prefix+'-before.png')
    const [left,top,right,bottom] = before.anchor.frame
    await page.evaluate(() => window.addEventListener('click', event => {
      window.measuredClick = { trusted:event.isTrusted, id:event.target.closest('[data-compiled-node]')?.dataset.compiledNode }
    },{capture:true,once:true}))
    await page.mouse.click((left+right)/2,(top+bottom)/2)
    const click = await page.evaluate(() => window.measuredClick)
    assert.deepEqual(click, {trusted:true,id:group.anchor})
    const after = await snapshot(page,group,'after',off,prefix && prefix+'-after.png')
    assert.deepEqual(errors,[])
    assert.ok(after.labels.some(item => !before.labels.some(old => old.id === item.id)), 'no revealed text')
    return { click, states:[before,after] }
  } finally {
    await Promise.all([page.close(),control.close()])
  }
}
module.exports = { measure }
