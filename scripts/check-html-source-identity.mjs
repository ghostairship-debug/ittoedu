// node scripts/check-html-source-identity.mjs
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { build } from 'esbuild'
import { JSDOM, VirtualConsole } from 'jsdom'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    contents: `
      export { createDomAuthoring } from './src/components/web/authoringDom'
      export { patchHtmlAuthoringRecords } from './src/shared/html/htmlAuthoringRecords'
      export { reconcileHtmlRewrite } from './src/shared/html/htmlRewrite'
    `,
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const { createDomAuthoring, patchHtmlAuthoringRecords, reconcileHtmlRewrite } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const stage = 'document.getElementById("stage")'
const literal = '"<p class=event>Morning / East</p>"'
const hand = 'Morning / South', merged = 'Afternoon / South', other = 'Afternoon / East'

// Execute only the fixed pages below and their actual saved playback scripts.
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

function edit(script) {
  const html = `<!doctype html><body><main id="stage"></main><script>${script}</script></body>`
  return open(html, ({ document }) => {
    const author = createDomAuthoring(document.documentElement, { records: () => ({}) })
    try {
      const node = document.querySelector('#stage .event')
      assert.equal(node.textContent, 'Morning / East')
      const hit = author.describe(node.firstChild)
      assert.ok(hit, 'Could not select the rendered text')
      return patchHtmlAuthoringRecords(html, {
        [hit.authorKey]: { ...hit.record, overrides: { text: hand } },
      })
    } finally { author.dispose() }
  })
}

function rewrite(source, before, after) {
  // Select the authored literal, never a copy in the saved hand edit or the other scene.
  const marker = literal.replace('Morning', before)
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
async function check(name, script, redraw, initial, expected, allowConflict = false) {
  const result = results[name] = { passed: false, expected }
  try {
    const first = await edit(script)
    result.before = await play(first, redraw)
    assert.deepEqual(result.before, initial, 'Hand edit already incorrect before the source patch')
    const { source, notice } = rewrite(first, 'Morning', 'Afternoon')
    const actual = await play(source, redraw)
    result.after = actual
    result.notice = notice ?? null
    result.passed = isDeepStrictEqual(actual, expected)
    // Only one edited field exists here. A notice alone cannot excuse a spill to scene 1
    // or loss of the hand edit. Revert just the author's word and replay the saved result.
    if (!result.passed && allowConflict && notice?.trim() && actual[1] === other && actual[0] === actual[2]
      && [hand, other].includes(actual[0])) {
      const restored = actual[0] === hand ? source : rewrite(source, 'Afternoon', 'Morning').source
      result.recovered = await play(restored, redraw)
      result.passed = isDeepStrictEqual(result.recovered, initial)
    }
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
  (window, scene) => window.render(scene), [hand, other, hand], [merged, other, merged], true)

await check('unusedField',
  `const unused={label:${literal}};
   function draw(time,d=${stage}){d.innerHTML="<p class=event>"+time+" / East</p>"}draw("Morning");`,
  (window, scene) => window.draw(scene ? 'Afternoon' : 'Morning'), [hand, other, hand], [hand, other, hand])

const sourceIdentityPassed = Object.values(results).every(result => result.passed)
console.log(JSON.stringify({ sourceIdentityPassed, ...results }))
if (!sourceIdentityPassed) process.exitCode = 1
