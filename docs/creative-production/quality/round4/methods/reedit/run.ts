// node --import tsx output/q16/reedit/run.ts <input.glx> <fresh-output-directory>
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { textComponentDataSchema } from '../../../src/components/text/data'
import { composeMatrices, frameCorners, IDENTITY_MATRIX, type AffineMatrix } from '../../../src/core/components/geometry'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { componentContainerForInstance, componentDefinitionBuiltinKey, componentIsLocked,
  type CourseProjectV10 } from '../../../src/shared/contracts/component-platform/project'
import { plainDocumentText } from '../../../src/shared/document/content'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'

const original = '灯熄以后', rename = '灯熄之后', note = '先关掉手电，再看白布上停了几只蛾。'
const resize = { width: 732, height: 202 }

function project(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') throw Error('输入需要是 GLX 工程')
  return snapshot.model.project
}

function historyHead({ revision, undoDepth, redoDepth, dirty }: DocumentSnapshot) {
  return { revision, undoDepth, redoDepth, dirty }
}

function changedObjects(a: DocumentSnapshot, b: DocumentSnapshot) {
  const left = project(a).instances, right = project(b).instances
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(id => !equal(left[id], right[id]))
}

// Compare authored state, allowing only the normal increment in document history revision.
function sameContent(a: DocumentSnapshot, b: DocumentSnapshot) {
  return equal({ ...project(a), revision: project(b).revision }, project(b))
}

function inspect(snapshot: DocumentSnapshot) {
  const p = project(snapshot), page = p.rootIds[0]
  // Use stored frames. Recomputing links here would hide a failed save or mutation.
  function describe(id: string, parent: string, parentTransform: AffineMatrix) {
    const object = p.instances[id], definition = p.definitions[object.definitionId]
    const key = componentDefinitionBuiltinKey(definition)
    const implementation = object.implementationOverride ?? definition.implementation
    const parsed = key === 'guoling.text' ? textComponentDataSchema.safeParse(object.data) : null
    const text = parsed?.success ? plainDocumentText(parsed.data.content) : null
    const frame = object.frame
    const corners = frame && frameCorners(frame, parentTransform)
    const xs = corners?.map(point => point.x), ys = corners?.map(point => point.y)
    const bounds = xs && ys ? { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) } : null
    return { id, name: object.name, parent, key, definitionId: object.definitionId,
      implementation: implementation.kind, nativeText: text !== null, text,
      locked: componentIsLocked(p, id), visible: object.visible !== false,
      playbackInitialVisibility: object.playbackInitialVisibility ?? 'inherit', frame, bounds, frameLink: object.frameLink ?? null }
  }
  const layers: ReturnType<typeof describe>[] = []
  function walk(ids: string[], parent: string, transform: AffineMatrix = IDENTITY_MATRIX) {
    for (const id of ids) {
      const layer = describe(id, parent, transform)
      layers.push(layer)
      const children = p.instances[id].childIds
      if (children) walk(children, id, layer.frame ? composeMatrices(transform, layer.frame.transform) : transform)
    }
  }
  walk(p.global.underlay, 'underlay')
  walk(p.instances[page].childIds ?? [], page)
  walk(p.global.overlay, 'overlay')
  const title = layers.find(item => item.id === 'title') ?? null
  const stamp = layers.find(item => item.id === 'stamp') ?? null
  const t = title?.bounds
  const notes = layers.filter(item => item.id !== 'title' && item.text?.includes('先关掉手电')).map(item => ({
    ...item, exact: item.text === note, gap: t && item.bounds ? item.bounds.top - t.bottom : null,
    centerOffsetX: t && item.bounds ? (item.bounds.left + item.bounds.right - t.left - t.right) / 2 : null,
  }))
  // Overlap alone does not identify an artistic role. Retain all overlapping lower siblings
  // (including full-page graphics) for the reviewer, with the actual link and coverage.
  const behind = title && t ? layers.slice(0, layers.indexOf(title)).flatMap(item => {
    const b = item.bounds
    if (!b || item.parent !== title.parent && item.parent !== 'underlay') return []
    const w = Math.min(t.right, b.right) - Math.max(t.left, b.left)
    const h = Math.min(t.bottom, b.bottom) - Math.max(t.top, b.top)
    if (w <= 0 || h <= 0) return []
    return [{ id: item.id, name: item.name, coversTitleFraction: w * h / ((t.right - t.left) * (t.bottom - t.top)),
      margins: { left: t.left - b.left, top: t.top - b.top, right: b.right - t.right, bottom: b.bottom - t.bottom },
      linkedBehind: item.frameLink?.anchorId === 'title' && item.frameLink.relation === 'behind' }]
  }) : []
  return { ...historyHead(snapshot), pages: p.rootIds.length, page, title, stamp, notes, behind, layers }
}

type State = ReturnType<typeof inspect>
function compare(before: State, after: State) {
  const oldTitle = before.title?.frame, newTitle = after.title?.frame
  const dw = oldTitle && newTitle ? newTitle.width - oldTitle.width : 0
  const dh = oldTitle && newTitle ? newTitle.height - oldTitle.height : 0
  const behind = before.behind.map(item => {
    const from = before.layers.find(obj => obj.id === item.id)!.frame!
    const to = after.layers.find(obj => obj.id === item.id)?.frame
    const next = after.behind.find(obj => obj.id === item.id)
    return { id: item.id, name: item.name, linkedBehind: item.linkedBehind, from, to,
      delta: to && { width: to.width - from.width, height: to.height - from.height },
      growthRelativeToTitle: to && { width: dw ? (to.width - from.width) / dw : null, height: dh ? (to.height - from.height) / dh : null },
      marginsPreserved: !!next && equal(item.margins, next.margins) }
  })
  return { titleNative: !!before.title?.nativeText, titleOriginalCorrect: before.title?.text === original,
    originalFrameCorrect: oldTitle?.width === 700 && oldTitle.height === 170 && equal(oldTitle.transform, [1, 0, 0, 1, 290, 230]),
    renamed: after.title?.text === rename, resized: newTitle?.width === resize.width && newTitle.height === resize.height,
    preservedTransform: !!oldTitle && equal(oldTitle.transform, newTitle?.transform),
    stampPreserved: !!before.stamp && equal(before.stamp, after.stamp),
    nativeNoteCount: before.notes.length, exactNoteCount: before.notes.filter(item => item.exact).length,
    gaps: before.notes.map(item => {
      const next = after.notes.find(candidate => candidate.id === item.id)
      return { id: item.id, before: item.gap, after: next?.gap ?? null, kept16: item.gap === 16 && next?.gap === 16,
        textPreserved: item.text === next?.text, frameLink: item.frameLink }
    }), behind }
}

function targetSpec(p: CourseProjectV10, id: string) {
  return { kind: 'course-instance' as const, instanceId: id, surfaceId: componentContainerForInstance(p, id)?.id ?? p.rootIds[0] }
}

async function edit(host: DocumentHostService, snapshot: DocumentSnapshot, id: string, change: string | typeof resize) {
  const { documentId } = snapshot, runId = randomUUID(), gateway = host.tools
  const request = typeof change === 'string' ? { name: 'text.replace', content: change } : { name: 'object.update', frame: change }
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  try {
    const target = await gateway.issueTarget(runId, documentId, targetSpec(project(snapshot), id))
    const result = await gateway.execute(runId, randomUUID(), typeof change === 'string'
      ? { name: 'text.replace', input: { target, content: change } }
      : { name: 'object.update', input: { target, properties: { frame: change } } })
    const applied = result.kind === 'document-operation' && result.result.status === 'applied'
    return { id, request, applied, result: applied ? { status: 'applied' } : result }
  } catch (error) {
    return { id, request, applied: false, error: String(error) }
  } finally {
    await gateway.stop(runId)
  }
}

async function history(host: DocumentHostService, type: 'undo' | 'redo', expected: DocumentSnapshot) {
  const current = await host.internalAPI.read(expected.documentId)
  const result = await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch,
    baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type } })
  const actual = await host.internalAPI.read(current.documentId)
  return { type, status: result.status, ...historyHead(actual), restored: sameContent(actual, expected),
    unexpectedObjects: changedObjects(actual, expected) }
}

async function run(copy: string, scratch: string) {
  const host = new DocumentHostService(path.join(scratch, 'edit'))
  const start = await host.open(copy), before = inspect(start)
  const read = () => host.internalAPI.read(start.documentId)
  const renameResult = before.title?.nativeText ? await edit(host, start, 'title', rename)
    : { applied: false, skipped: before.title ? 'non-native-title' : 'missing-title' }
  const named = await read()
  const titleChanges = changedObjects(start, named)
  const resizeResult = before.title?.frame ? await edit(host, named, 'title', resize)
    : { applied: false, skipped: 'missing-title-frame' }
  const resized = await read()
  const saved = await host.saveToPath(start.documentId)
  await host.settleSaveObservations()
  // Undo after saving so a history failure cannot alter the specimen used for cold-open or rendering.
  const steps = [
    ...(renameResult.applied ? [{ name: 'rename', from: start, to: named }] : []),
    ...(resizeResult.applied ? [{ name: 'resize', from: named, to: resized }] : []),
  ]
  const historyChecks = []
  for (const step of [...steps].reverse()) historyChecks.push({ step: step.name, ...await history(host, 'undo', step.from) })
  for (const step of steps) historyChecks.push({ step: step.name, ...await history(host, 'redo', step.to) })

  const cold = new DocumentHostService(path.join(scratch, 'cold'))
  const reopened = await cold.open(copy), after = inspect(reopened)
  const noteChecks = []
  for (const item of after.notes) {
    const replacement = item.text!.replace('先关掉手电', '先关闭手电')
    const result = await edit(cold, reopened, item.id, replacement)
    const changed = await cold.internalAPI.read(reopened.documentId)
    const changedIds = changedObjects(reopened, changed)
    const text = inspect(changed).layers.find(obj => obj.id === item.id)?.text
    const undo = result.applied ? await history(cold, 'undo', reopened) : null
    noteChecks.push({ ...result, text, changedIds, independent: result.applied && text === replacement && equal(changedIds, [item.id]), undo })
    if (undo && !undo.restored) break
  }
  return { before, rename: { ...renameResult, ...historyHead(named), changedIds: titleChanges, title: inspect(named).title,
    independent: renameResult.applied && inspect(named).title?.text === rename && equal(titleChanges, ['title']) },
    resize: { ...resizeResult, ...historyHead(resized), changedIds: changedObjects(named, resized), title: inspect(resized).title },
    save: { ...historyHead(saved), retainedEdits: sameContent(resized, saved) }, historyChecks,
    coldOpen: { retainedProject: sameContent(saved, reopened), unexpectedObjects: changedObjects(saved, reopened) },
    after, checks: compare(before, after), noteChecks }
}

async function main() {
  const [source, directory] = process.argv.slice(2)
  if (!source || !directory) throw Error('node --import tsx output/q16/reedit/run.ts <input.glx> <output-directory>')
  const input = path.resolve(source), output = path.resolve(directory)
  const copy = path.join(output, 'changed.glx'), report = path.join(output, 'report.json')
  await fs.mkdir(output, { recursive: true })
  if (existsSync(report)) throw Error('已存在报告，请使用新目录 ' + report)
  await fs.copyFile(input, copy, constants.COPYFILE_EXCL)
  try {
    const tool = path.join(process.env.LOCALAPPDATA ?? '', 'AI-Scratch', 'ai_scratch.py')
    const base = process.env.AI_SCRATCH || (existsSync(tool)
      ? execFileSync('python', ['-I', tool, 'new', 'review'], { encoding: 'utf8' }).trim() : output)
    const data = await run(copy, await fs.mkdtemp(path.join(base, 'reedit-')))
    await fs.writeFile(report, JSON.stringify({ input, copy, ...data }, null, 2) + '\n', { flag: 'wx' })
    console.log(JSON.stringify({ report, checks: data.checks, independentRename: data.rename.independent,
      noteEdits: data.noteChecks.map(item => item.independent), history: data.historyChecks.map(item => item.restored),
      coldOpen: data.coldOpen }))
  } catch (error) {
    await fs.writeFile(report, JSON.stringify({ input, copy, error: error instanceof Error ? error.stack : String(error) }, null, 2), { flag: 'wx' })
    throw error
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
