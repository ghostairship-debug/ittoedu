import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

// Read-only consumer of the model's exact export. Plans contain observed user
// actions only; no author-DOM mutation, navigation API action, model or exporter.
const [sourceArg, expectedHash, planArg] = process.argv.slice(2)
if (!sourceArg || !/^[a-f0-9]{64}$/.test(expectedHash ?? '')) throw new Error('inspect-export.mjs actual-html sha256 [observed-plan.json]')
const source = path.resolve(sourceArg), bytes = fs.readFileSync(source)
const sha = value => createHash('sha256').update(value).digest('hex')
assert.equal(sha(bytes), expectedHash)
const plan = planArg ? JSON.parse(fs.readFileSync(planArg, 'utf8')) : { steps: [] }
const payload = /<script id="course-data" type="application\/json">([\s\S]*?)<\/script>/.exec(bytes.toString('utf8'))?.[1]
assert.ok(payload, 'Actual exported product payload')
const project = JSON.parse(payload).course, rootIds = project.rootIds
const directory = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'consumer-'))
const facts = { status: 'running', source, sourceSha256: expectedHash, projectId: project.id, rootIds,
  startedAt: new Date().toISOString(), planPath: planArg ?? null, observations: [], steps: [], errors: [], externalRequests: [] }
const persist = () => fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n')
persist(); console.log(JSON.stringify({ directory, source }))
const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
try {
  const context = await browser.newContext({ offline: true, viewport: { width: 1280, height: 720 } })
  await context.route(/^https?:/, route => route.abort())
  const page = await context.newPage()
  page.on('pageerror', error => facts.errors.push(error.message))
  page.on('request', request => { if (/^https?:/.test(request.url())) facts.externalRequests.push(request.url()) })
  const authorNode = element => {
    for (let node = element; node; node = node.parentElement ?? node.getRootNode().host ?? null)
      if (node.matches('[data-playback-chrome],.scene-thumbnail,.bottom-scene-card,.workspace-document-tabs')) return false
    return true
  }
  const visibleFrame = async frame => {
    if (frame.isDetached()) return false
    for (let current = frame; current.parentFrame(); current = current.parentFrame()) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || !await owner.evaluate(authorNode)) return false
    }
    return true
  }
  const roots = () => page.locator('[data-compiled-surface],[data-compiled-program-root]').evaluateAll((elements, ids) => elements
    .filter(element => ids.includes(element.getAttribute('data-compiled-surface') ?? element.getAttribute('data-compiled-program-root'))
      && element.getClientRects().length && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden')
    .map(element => element.getAttribute('data-compiled-surface') ?? element.getAttribute('data-compiled-program-root')), rootIds)
  async function find(match) {
    const matches = []
    for (const frame of page.frames()) {
      if (!await visibleFrame(frame)) continue
      const list = match.selector ? frame.locator(match.selector) : match.role ? frame.getByRole(match.role, { name: match.name, exact: true })
        : match.label ? frame.getByLabel(match.label, { exact: true }) : frame.getByText(match.text, { exact: true })
      for (const item of await list.all()) if (await item.isVisible() && await item.evaluate(authorNode)) matches.push(item)
    }
    assert.equal(matches.length, 1, 'One actual observed authored target: ' + JSON.stringify(match))
    return matches[0]
  }
  async function observe(label) {
    const visibleRoots = await roots()
    assert.equal(visibleRoots.length, 1)
    if (!facts.observations.some(item => item.roots[0] === visibleRoots[0])) await page.waitForTimeout(2200)
    assert.deepEqual(await roots(), visibleRoots)
    const controls = [], texts = []
    for (const frame of page.frames()) {
      if (!await visibleFrame(frame)) continue
      // Exported Source islands can contain open-shadow html/body elements.
      // This is inventory text, not a unique business-result assertion.
      texts.push((await frame.locator('body').allInnerTexts()).join('\n').slice(0,8000))
      for (const item of await frame.locator('button,a,input,select,textarea,[role="button"],[role="link"],[tabindex],[data-navigation]').all()) {
        if (!await item.isVisible() || !await item.evaluate(authorNode)) continue
        controls.push(await item.evaluate(element => ({ tag: element.tagName, id: element.id, role: element.getAttribute('role'),
          text: (element.textContent ?? '').trim().slice(0,240), label: element.getAttribute('aria-label'),
          type: element.getAttribute('type'), name: element.getAttribute('name'),
          attributes: Object.fromEntries([...element.attributes].filter(attribute => attribute.name.startsWith('data-')).map(attribute => [attribute.name,attribute.value])),
          value: 'value' in element ? element.value : null })))
      }
    }
    const screenshot = path.join(directory, String(facts.observations.length).padStart(2,'0') + '-' + label.replace(/[^a-z0-9-]/gi,'-') + '.png')
    await page.screenshot({ path: screenshot })
    const observation = { label, at: Date.now(), roots: visibleRoots, controls, texts, screenshot,
      fallbackCount: await page.locator('[data-playback-chrome="navigation"]').count(),
      navigation: await page.evaluate(() => window.coursePlayer.navigation.read()) }
    facts.observations.push(observation); persist()
    return observation
  }
  await page.goto(pathToFileURL(source).href)
  await page.evaluate(async () => { await window.coursePlayerReady })
  const entry = project.entry?.rootInstanceId ?? rootIds[0]
  assert.deepEqual(await roots(), [entry])
  await observe('entry')
  for (const step of plan.steps) {
    let value
    if (step.action) {
      const target = await find(step.target)
      if (step.action === 'click') await target.click()
      else if (step.action === 'fill') { await target.fill(step.value); value = await target.inputValue(); assert.equal(value, step.value) }
      else if (step.action === 'select') await target.selectOption(step.value)
      else throw new Error('Unsupported user action')
    }
    if (step.expectRootIndex !== undefined) {
      const id = rootIds[step.expectRootIndex]; assert.ok(id)
      await page.waitForFunction(id => window.coursePlayer.navigation.read().locationId === id, id, { timeout: 10000 })
      assert.deepEqual(await roots(), [id])
    }
    for (const text of step.expectText ?? []) await find({ text })
    if (step.expectTarget) await find(step.expectTarget)
    const observed = await observe(step.label)
    if (plan.requireFallbackAbsent) assert.equal(observed.fallbackCount, 0)
    facts.steps.push({ ...step, inputValue: value, observedAt: observed.at, roots: observed.roots }); persist()
  }
  if (plan.terminal?.requiredVisited) for (const index of plan.terminal.requiredVisited)
    assert.ok(facts.observations.some(item => item.roots[0] === rootIds[index]))
  if (plan.terminal?.requireReturn) {
    const sequence = facts.observations.map(item => item.roots[0]).filter((id,index,all) => index === 0 || id !== all[index-1])
    assert.ok(new Set(sequence).size < sequence.length, 'Actual authored return path')
  }
  assert.deepEqual(facts.errors, [])
  assert.deepEqual(facts.externalRequests, [])
  facts.status = plan.steps.length ? 'observed-plan-passed' : 'entry-inspected'
} catch (error) { facts.status = 'failed'; facts.failure = String(error); process.exitCode = 1 }
finally {
  facts.sourceSha256After = sha(fs.readFileSync(source)); assert.equal(facts.sourceSha256After, expectedHash)
  facts.finishedAt = new Date().toISOString(); persist(); await browser.close()
  console.log(JSON.stringify({ directory, status: facts.status, steps: facts.steps.length, failure: facts.failure }))
}
