// node scripts/check-html-source-identity.mjs
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM, VirtualConsole } from 'jsdom'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    contents: `
      export { HtmlTextDrafts } from './src/renderer/documentFiles/html/htmlTextDrafts'
      export { replayScriptBytes } from './src/shared/html/v2/organizeRemapVerify'
      export { createDomAuthoring } from './src/shared/html/preview/authoringDom'
      export { markTextOrigins } from './src/shared/html/htmlTextOrigin'
      export { patchHtmlAuthoringRecords } from './src/shared/html/htmlAuthoringRecords'
      export { reconcileHtmlRewrite } from './src/shared/html/htmlRewrite'
    `,
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const { HtmlTextDrafts, replayScriptBytes, createDomAuthoring, markTextOrigins, patchHtmlAuthoringRecords, reconcileHtmlRewrite } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const stage = 'document.getElementById("stage")'
const literal = '"<p class=event>Morning / East</p>"'
const hand = 'Morning / South', merged = 'Afternoon / South', other = 'Afternoon / East'

// Run only these fixed fixtures. The source opened for reading has no editor attached.
async function open(source, visit) {
  const errors = []
  const virtualConsole = new VirtualConsole().on('jsdomError', error => errors.push(error))
  const { window } = new JSDOM(source, { runScripts: 'dangerously', virtualConsole })
  try {
    const result = await visit(window)
    if (errors.length) throw errors[0]
    return result
  } finally { window.close() }
}

const page = script => `<!doctype html><body><main id="stage"></main><script>${script}</script></body>`

function observe(html) {
  return open(markTextOrigins(html), ({ document }) => {
    const author = createDomAuthoring(document.documentElement, { records: () => ({}) })
    try {
      const node = document.querySelector('#stage .event')
      assert.equal(node.textContent, 'Morning / East')
      const hit = author.describe(node.firstChild)
      assert.ok(hit, 'Could not select the rendered text')
      return { authorKey: hit.authorKey, record: hit.record }
    } finally { author.dispose() }
  })
}

async function edit(source, value) {
  const { authorKey, record } = await observe(source)
  const result = patchHtmlAuthoringRecords(source, {
    [authorKey]: { ...record, overrides: { text: value } },
  })
  assert.equal(replayScriptBytes(result), 0)
  return result
}

function rewrite(source, before, after) {
  // The hand edit is already in the authored literal. Keep its South suffix.
  const marker = literal.replace('Morning', before).replace('East', 'South')
  const at = source.indexOf(marker)
  assert.ok(at >= 0, 'Missing authored literal')
  const from = at + marker.indexOf(before), to = from + before.length
  return reconcileHtmlRewrite(source, source.slice(0, from) + after + source.slice(to), { from, to })
}

function play(source, redraw) {
  return open(source, async window => {
    const values = []
    for (const scene of [0, 1, 0]) {
      if (values.length) redraw(window, scene)
      await setImmediate() // Allow mutation observers and their queued refresh to run.
      values.push(window.document.querySelector('#stage .event').textContent)
    }
    return values
  })
}

const results = {}
async function check(name, script, redraw, initial, expected) {
  const result = results[name] = { passed: false, expected }
  try {
    const first = await edit(page(script), hand)
    result.before = await play(first, redraw)
    assert.deepEqual(result.before, initial, 'Hand edit already incorrect before the source patch')
    const { source, notice } = rewrite(first, 'Morning', 'Afternoon')
    const actual = await play(source, redraw)
    result.after = actual
    result.notice = notice ?? null
    assert.equal(replayScriptBytes(source), 0)
    assert.deepEqual(actual, expected)
    const restored = rewrite(source, 'Afternoon', 'Morning').source
    assert.deepEqual(await play(restored, redraw), initial)
    result.passed = true
  } catch (error) {
    result.error = error.message
  }
}

await check('singleWriter',
  `function render(){${stage}.innerHTML=${literal}}render();`,
  window => window.render(), [hand, hand, hand], [merged, merged, merged])

await check('sharedAddress',
  `function render(scene,d=${stage}){if(scene===0){${stage}.innerHTML=${literal};}else{
    d.innerHTML="<p class=event>"+["Morning","Afternoon"][scene]+" / East</p>"}}render(0);`,
  (window, scene) => window.render(scene), [hand, other, hand], [merged, other, merged])

// A repeated dynamic producer and an unused matching literal do not identify
// a writable scene. Keep the hand draft until the writer is separated, then
// prove changing the unused literal cannot steal the recovered edit.
const unused = results.unusedField = { passed: false, expected: [hand, other, hand] }
try {
  const writer = 'd.innerHTML="<p class=event>"+time+" / East</p>"'
  const original = page(`const unused={label:${literal}};
    function draw(time,d=${stage}){${writer}}draw("Morning");`)
  const drafts = new HtmlTextDrafts()
  drafts.restore([{ original: 'Morning / East', value: hand, source: original,
    from: 0, to: 0, authoring: await observe(original) }])
  assert.deepEqual(drafts.prepare(original), { ready: false, source: original })
  const [draft] = drafts.read()
  assert.equal(draft.value, hand)
  assert.ok(draft.issue)
  const redraw = (window, scene) => window.draw(scene ? 'Afternoon' : 'Morning')
  assert.deepEqual(await play(original, redraw), ['Morning / East', other, 'Morning / East'])
  const split = original.replace(writer, `if(time==="Morning"){${stage}.innerHTML=${literal}}else{${writer}}`)
  const first = await edit(split, draft.value)
  unused.before = await play(first, redraw)
  assert.deepEqual(unused.before, unused.expected)
  const from = first.indexOf(literal)
  assert.ok(from >= 0)
  const next = first.replace(literal, literal.replace('Morning', 'Afternoon'))
  const { source } = reconcileHtmlRewrite(first, next, { from, to: from + literal.length })
  assert.equal(replayScriptBytes(source), 0)
  unused.after = await play(source, redraw)
  assert.deepEqual(unused.after, unused.expected)
  unused.passed = true
} catch (error) {
  unused.error = error.message
}

const sourceIdentityPassed = Object.values(results).every(result => result.passed)
console.log(JSON.stringify({ sourceIdentityPassed, ...results }))
if (!sourceIdentityPassed) process.exitCode = 1
