const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { PNG } = require('pngjs')
const { CourseV10Driver } = require('../../../src/core/drivers/CourseV10Driver.ts')
const original = path.resolve(__dirname, '../../../docs/creative-production/quality/round4/evidence/cobalt')
const driver = new CourseV10Driver()
const input = (dir, file) => fs.readFileSync(path.join(dir, file))
const originalProject = driver.load(input(original, 'original.glx')).project
const project = driver.load(input(__dirname, 'variant.glx')).project
const oldRender = JSON.parse(input(original, 'render.json'))
const render = JSON.parse(input(__dirname, 'report.json'))
const diffKeys = (a,b) => [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k => !isDeepStrictEqual(a[k],b[k]))
const diff = file => {
  const a = PNG.sync.read(input(original, file)), b = PNG.sync.read(input(__dirname, file))
  if (a.width !== b.width || a.height !== b.height) throw Error('画布尺寸不同')
  const regions = {}
  for (let i = 0; i < a.data.length; i+=4) {
    if (a.data.readUInt32BE(i) === b.data.readUInt32BE(i)) continue
    const x = i / 4 % a.width, y = Math.floor(i / 4 / a.width)
    const area = y < 480 || y > 545 ? 'elsewhere' : x >= 448 && x < 505 ? 'cursor' : x >= 505 && x < 785 ? 'hint' : 'elsewhere'
    const record = regions[area] ??= { pixels:0, xMin:x, yMin:y, xMax:x, yMax:y }
    record.pixels++
    record.xMin = Math.min(record.xMin, x)
    record.yMin = Math.min(record.yMin, y)
    record.xMax = Math.max(record.xMax, x)
    record.yMax = Math.max(record.yMax, y)
  }
  return {changedPixels:Object.values(regions).reduce((n, r)=>n+r.pixels,0),regions}
}
const rule = p => Object.values(p.instances).find(i => i.definitionId==='guoling.interactions').data.rules
const visibleTask = r => r.after.objects.find(o => o.text==='先关掉手电，再看白布上停了几只蛾。')
const result = {
  original:'docs/creative-production/quality/round4/evidence/cobalt',
  viewport:render.viewport, browsers:[oldRender.browser,render.browser],
  before:diff('page.png'), after:diff('after.png'),
  projectDelta:diffKeys(originalProject,project),
  instanceDelta:diffKeys(originalProject.instances,project.instances).map(id => ({
    id,name:project.instances[id].name,fields:diffKeys(originalProject.instances[id],project.instances[id])
  })),
  originalRulePreserved:isDeepStrictEqual(rule(project)[0],rule(originalProject)[0]),
  newRule:rule(project)[1],
  visibleTask:visibleTask(render), identicalTask:isDeepStrictEqual(visibleTask(render),visibleTask(oldRender)),
  taskGap:visibleTask(render).y-render.click.box.y-render.click.box.height,
  external:render.external, errors:render.errors, warnings:render.warnings
}
fs.writeFileSync(path.join(__dirname,'comparison.json'), JSON.stringify(result,null,2)+'\n')
console.log(JSON.stringify(result,null,2))
