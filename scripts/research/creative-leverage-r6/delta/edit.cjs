// Run in the isolated worktree. See docs/development-plan/creative-leverage-r6/delta.md.
const fs = require('node:fs')
const { resolve, join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual: equal } = require('node:util')
const recipes = require('./recipes.cjs')
const root = resolve(__dirname, '../../../../output/amp-r6')
const { DocumentHostService } = require(join(root, 'base/src/main/workbench/DocumentHostService.ts'))
const { CourseV10Driver } = require(join(root, 'base/src/core/drivers/CourseV10Driver.ts'))
const { equalComponentValue } = require(join(root, 'base/src/shared/componentValue.ts'))
const out = join(root, 'delta')
const jsonBytes = input => Buffer.byteLength(JSON.stringify(input))
const read = file => fs.readFileSync(file, 'utf8')
const write = (name, data) => fs.writeFileSync(join(out, name + '.json'), JSON.stringify(data, null, 2) + '\n')
const makeHost = () => new DocumentHostService(fs.mkdtempSync(join(process.env.AI_SCRATCH, 'host-')))
const nodes = p => p.instances[p.rootIds[0]].childIds.map(id => p.instances[id])
function byName(p, name) {
  const hits = nodes(p).filter(n => n.name === name)
  if (hits.length !== 1) throw Error('未找到唯一对象 ' + name)
  return hits[0]
}
// Session snapshots clone records to plain objects. Compare author data independently of JS prototypes.
const omitId = ({ id, ...content }) => content
const head = ({ revision, dirty, undoDepth }) => ({ revision, dirty, undoDepth })
const shell = ({ instances, revision, ...project }) => project
function inspect(before, after, final, chosen) {
  const a = before.project, b = after.project
  const unchanged = nodes(a).filter(n => equal(n, b.instances[n.id])).map(n => n.name)
  const changes = nodes(a).filter(n => !unchanged.includes(n.name)).map(n => {
    const next = byName(b, n.name), target = byName(final, n.name)
    const fields = [...new Set([...Object.keys(n), ...Object.keys(next)])].filter(k => !equal(n[k], next[k]))
    const describe = v => ({ id: v.id, frame: v.frame, link: v.frameLink ?? null,
      fontSize: v.data.appearance?.fontSize, textIndent: v.style?.textIndent, htmlBytes: v.data.html && Buffer.byteLength(v.data.html) })
    return { name: n.name, fields, first: describe(n), cold: describe(next), goal: describe(target),
      sameContentAsFinalExceptId: equalComponentValue(omitId(next), omitId(target)) }
  })
  const [{ childIds: l, ...pageA }, { childIds: r, ...pageB }] = [a, b].map(p => p.instances[p.rootIds[0]])
  return {
    changed: changes, unchangedByIdAndContent: unchanged, otherObjectsRetained: unchanged.length === nodes(a).length - chosen.length
      && changes.every(row => chosen.includes(row.name)), sameLayerOrder: equal(l.map(id => a.instances[id].name), r.map(id => b.instances[id].name)),
    samePageOtherFields: equal(pageA, pageB), sameProjectOutsideInstancesAndRevision: equal(shell(a), shell(b)),
    sameResources: equal(before.resources, after.resources),
    sameTargetContentAsFinalExceptId: chosen.every(name => equalComponentValue(omitId(byName(b, name)), omitId(byName(final, name)))),
  }
}
async function issue(host, snapshot, recipe, layer) {
  const { documentId, model: { project } } = snapshot, runId = randomUUID()
  const gateway = host.tools, targets = []
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  try {
    gateway.setInitialToolProfile(runId, 'content-edit', { capabilityProfile: 'glx' })
    const request = await recipe(async name => {
      const instanceId = byName(project, name).id
      const target = await gateway.issueTarget(runId, documentId, { kind: 'course-instance', surfaceId: project.rootIds[0], instanceId })
      targets.push({ name, instanceId, target })
      return target
    }, layer)
    const result = await gateway.execute(runId, randomUUID(), request)
    return { targets, request, result }
  } finally { await gateway.stop(runId) }
}

function probeMeasurements(code, title, tracked, note) {
  const [x, y] = title.transform.slice(4), [u, v] = tracked.transform.slice(4)
  return {
    ...(code === 'flint' ? { aboveGap: y - v - tracked.height }
      : { margins: { left: x - u, top: y - v, right: u + tracked.width - x - title.width, bottom: v + tracked.height - y - title.height } }),
    noteGap: note.transform[5] - y - title.height,
  }
}
async function run(name) {
  const [code, variant] = name.split('-')
  const src = join(root, 'fixtures/round5/evidence', code)
  const logs = read(join(src, 'source/calls.jsonl')).trim().split(/\r?\n/).map(JSON.parse)
    .filter(row => row.stage === 'final' && row.input)
  const ground = name === 'bay-linked' ? logs.find(row => row.name === 'object.compose')
    .input.add.find(item => item.name === '独立衬底 · 双翅暗纹').html : undefined
  const final = new CourseV10Driver().load(fs.readFileSync(join(src, 'original.glx'))).project
  const historical = { scriptBytes: fs.statSync(join(src, 'source/final.cjs')).size,
    calls: logs.length, sumInputBytes: logs.reduce((v, row) => v + jsonBytes(row.input), 0) }
  const copy = join(out, name + '.glx'), host = makeHost()
  fs.copyFileSync(join(src, 'source/first.glx'), copy)
  const first = await host.open(copy)
  const main = await issue(host, first, recipes[name], ground)
  write(name + '-request', main)
  if (main.result.result?.status !== 'applied') throw Error(name + ': ' + JSON.stringify(main.result).slice(0, 1000))
  const edited = await host.internalAPI.read(first.documentId)
  const saved = await host.saveToPath(first.documentId)
  await host.settleSaveObservations()
  const coldHost = makeHost(), cold = await coldHost.open(copy)
  const chosen = code === 'flint' ? ['点击提示'] : variant === 'style' ? ['标题'] : ['标题', '独立衬底 · 双翅暗纹']
  const report = { name, historical, edit: { tool: main.request.name, targets: main.targets.length, calls: 1,
    operations: main.request.input.operations?.length ?? 1, inputBytes: jsonBytes(main.request.input),
    suppliedSvgBytes: ground && Buffer.byteLength(ground), resultBytes: jsonBytes(main.result) },
    first: head(first), edited: head(edited), saved: head(saved), cold: head(cold),
    retainedOnSave: equal(edited.model, saved.model), retainedOnColdOpen: equal(saved.model, cold.model),
    ...inspect(first.model, cold.model, final, chosen) }
  // Separate unsaved edit after reopening. No later edits enter the saved specimen or the request metric.
  if (variant !== 'style') {
    const probe = await issue(coldHost, cold, async ref => ({ name: 'object.update', input: {
      target: await ref('标题'), properties: { frame: { y: 262, width: 732, height: 202 } },
    } }))
    const p = (await coldHost.internalAPI.read(cold.documentId)).model.project
    const title = byName(p, '标题').frame
    const tracked = byName(p, chosen.at(-1))
    const note = byName(p, code === 'flint' ? '观察任务' : '白布观察任务')
    report.unsavedProbe = { status: probe.result.result?.status ?? probe.result, title, tracked: tracked.frame, link: tracked.frameLink ?? null,
      ...probeMeasurements(code, title, tracked.frame, note.frame) }
  }
  write(name, report)
  console.log(JSON.stringify({ ...report, changed: report.changed.map(c => [c.name, c.fields]) }))
}
async function main() {
  fs.mkdirSync(out, { recursive: true })
  const names = process.argv.slice(2)
  for (const name of names.length ? names : Object.keys(recipes)) {
    if (!Object.hasOwn(recipes, name)) throw Error('无此案例 ' + name)
    try { await run(name) } catch (error) { console.error(error); process.exitCode = 1 }
  }
}
module.exports = { inspect, probeMeasurements }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
