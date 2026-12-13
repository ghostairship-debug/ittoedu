const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright')
const { PNG } = require('pngjs')

const out = path.resolve(__dirname, '../../../../output/amp-r6/curves')
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8').replaceAll('\r\n', '\n')
const bytes = str => Buffer.byteLength(str)
const html = read('index.html')

function costs() {
  const calls = read('calls.js').trim().split('\n\n')
  const loops = read('loops.js').trim().split('\n\n')
  const [trace, ...useTrace] = read('shared.js').trim().split('\n\n')
  const along = read('along.js').trim()
  const usage = read('usage.txt').trim()
  const load = html.match(/<script src="along.js"><\/script>/)[0]
  const data = {
    unit: 'UTF-8 bytes, LF, trim outer whitespace per block, sum blocks without separators',
    once: { trace: bytes(trace), along: bytes(along), usage: bytes(usage), load: bytes(load) }
  }
  for (const [i, match] of [...html.matchAll(/<svg id="(.*?)"[\s\S]*?<\/svg>/g)].entries()) {
    data[match[1]] = {
      commonArt: bytes(match[0]), singleLoop: bytes(loops[i]), sharedLoopCall: bytes(useTrace[i]),
      alongCall: bytes(calls[i]), firstWithHelperAvailable: bytes(usage + load + calls[i]),
      firstWithHelperCopied: bytes(along + calls[i]), firstWithSharedLoop: bytes(trace + useTrace[i])
    }
  }
  const both = key => data.stage[key] + data.drift[key]
  data.both = {
    commonArt: both('commonArt'), singleLoops: both('singleLoop'),
    sharedLoop: bytes(trace) + both('sharedLoopCall'), alongCalls: both('alongCall'),
    withHelperAvailable: bytes(usage + load) + both('alongCall'),
    withHelperCopied: bytes(along) + both('alongCall')
  }
  return data
}

function compare(image, reference) {
  const { data, width, height } = PNG.sync.read(image)
  const base = PNG.sync.read(reference)
  if (width !== base.width || height !== base.height) throw Error('Viewport changed')
  let changedPixels = 0, peak = 0, left = width, right = 0, top = height, bottom = 0
  for (let i = 0; i < data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2, 3].map(c => Math.abs(data[i + c] - base.data[i + c])))
    if (!delta) continue
    changedPixels++
    peak = Math.max(peak, delta)
    const x = i / 4 % width, y = Math.floor(i / 4 / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  return { changedPixels, peak, bounds: changedPixels ? [left, top, right, bottom] : null }
}

function placement(svg) {
  return svg.evaluate(el => Array.from(el.querySelector('[data-marks]').children, item => {
    const { a, b, c, d, e, f } = item.getCTM()
    return [item.getAttribute('href'), a, b, c, d, e, f]
  }))
}

async function capture(page, name, revision) {
  const svg = page.locator('#' + name)
  const mode = page.locator('#mode')
  await mode.selectOption({ index: 0 })
  if (revision === 'after') await svg.locator('..').locator('[data-next]').click()
  const key = name + '-' + revision
  const image = await svg.screenshot({ path: path.join(out, key + '.png') })
  const { source, marks, ...details } = await svg.evaluate(el => {
    const line = el.querySelector('defs > path')
    const instances = el.querySelector('[data-marks]')
    const items = Array.from(instances.children)
    function station(item) {
      const matrix = item.transform.baseVal
      return { brush: item.getAttribute('href'), x: matrix.getItem(0).matrix.e,
        y: matrix.getItem(0).matrix.f, deg: matrix.getItem(1).angle, scale: matrix.getItem(2).matrix.a }
    }
    return { source: el.outerHTML, marks: instances.innerHTML, guide: line.getAttribute('d'),
      length: line.getTotalLength(), count: items.length, first: station(items[0]), last: station(items.at(-1)),
      exceptions: (el.id === 'stage' ? [5, 13] : [3, 4, 10]).map(i => station(items[i])) }
  })
  fs.writeFileSync(path.join(out, key + '.svg'), source)
  const reference = await placement(svg)
  async function differences(screenshot) {
    const other = await placement(svg)
    const differentMarks = Math.abs(other.length - reference.length) +
      other.slice(0, reference.length).filter((row, i) => row.some((v, j) => v !== reference[i][j])).length
    return { differentMarks, ...compare(image, screenshot) }
  }
  await mode.selectOption({ index: 1 })
  const loop = await differences(await svg.screenshot({ path: path.join(out, key + '-loop.png') }))
  await mode.selectOption({ index: 2 })
  const shared = await differences(await svg.screenshot({ path: path.join(out, key + '-shared.png') }))
  return { ...details, svgBytes: bytes(source), expandedUseBytes: bytes(marks), loop, shared }
}

async function run() {
  fs.mkdirSync(out, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1120, height: 1080 } })
    const result = { browser: browser.version(), cost: costs(), frames: {}, errors: [] }
    page.on('pageerror', error => result.errors.push(error.message))
    page.on('console', msg => { if (msg.type() === 'error') result.errors.push(msg.text()) })
    await page.goto(pathToFileURL(path.join(__dirname, 'index.html')).href)
    for (const name of ['stage', 'drift']) {
      for (const revision of ['before', 'after']) {
        result.frames[name + '-' + revision] = await capture(page, name, revision)
      }
    }
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(result.cost)
    console.table(Object.entries(result.frames).map(([name, f]) => ({
      name, length: f.length, count: f.count, loop: f.loop.changedPixels, shared: f.shared.changedPixels,
      differentMarks: f.loop.differentMarks + f.shared.differentMarks, expanded: f.expandedUseBytes, svg: f.svgBytes
    })))
    if (result.errors.length) throw Error(result.errors.join('\n'))
  } finally {
    await browser.close()
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
