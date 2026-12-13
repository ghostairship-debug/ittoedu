// Compare the decoded images in these exact environments. Diagnostic only.
const fs = require('node:fs')
const { resolve, join } = require('node:path')
const { PNG } = require('pngjs')
const root = resolve(__dirname, '../../../../output/amp-r6')
const result = {}
for (const id of ['bay', 'flint']) {
  const old = join(root, 'fixtures/round5/evidence', id), current = join(root, 'delta/play', id)
  const env = file => {
    const { browser, softwareRendering } = JSON.parse(fs.readFileSync(file))
    return { browser, softwareRendering: softwareRendering ?? null }
  }
  const frames = {}
  for (const name of ['before', 'after']) {
    const a = PNG.sync.read(fs.readFileSync(join(old, name === 'before' ? 'page.png' : 'after.png')))
    const b = PNG.sync.read(fs.readFileSync(join(current, name + '.png')))
    if (a.width !== b.width || a.height !== b.height) { frames[name] = { comparable: false }; continue }
    const histogram = Array(256).fill(0)
    for (let i = 0; i < a.data.length; i += 4) {
      let peak = 0
      for (let j = i; j < i + 4; j++) peak = Math.max(peak, Math.abs(a.data[j] - b.data[j]))
      histogram[peak]++
    }
    frames[name] = { width: b.width, height: b.height, changedPixels: b.width * b.height - histogram[0],
      peakChannelDifference1: histogram[1], peakChannelDifference2: histogram[2] }
  }
  result[id] = { old: env(join(old, 'render.json')), current: env(join(current, 'report.json')), frames }
}
fs.writeFileSync(join(root, 'delta/frames.json'), JSON.stringify(result, null, 2) + '\n')
console.log(result)
