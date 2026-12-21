// @vitest-environment node
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cssLanguage } from '@codemirror/lang-css'
import { organizeFilm } from '../../fixtures/glx-v2/film/organize'
import { JSDOM, VirtualConsole } from 'jsdom'
import { expect, it } from 'vitest'
import { scripts, syntax } from '../../../src/shared/html/programRouteSyntax'
import { applyProgramRouteEdit, inspectProgramRoutes } from '../../../src/shared/html/programRoutes'
import { mapDirectEdit } from '../../../src/shared/html/v2/directEditFacade'
import { markTextOrigins } from '../../../src/shared/html/htmlTextOrigin'
import { createDomAuthoring } from '../../../src/shared/html/preview/authoringDom'
import { programTextField, replaceProgramText } from '../../../src/shared/html/programTextBindings'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { organizeRemapVerify, replayScriptBytes } from '../../../src/shared/html/v2/organizeRemapVerify'
import type { TemplateStringHit } from '../../../src/shared/html/v2/templateStringSourceMap'

function hint(element: Element) {
  return { tag: element.localName, id: element.id || undefined, className: element.getAttribute('class') || undefined }
}

// Count authored declarations once (CSSOM expands shorthand into multiple longhands).
function declarations(css: string, offset = 0) {
  const result: { selector: string; property: string; value: string; start: number }[] = []
  cssLanguage.parser.parse(css).iterate({
    enter(ref) {
      if (ref.name !== 'Declaration') return
      const key = ref.node.firstChild!, block = ref.node.parent!, rule = block.parent!
      const value = css.slice(key.nextSibling!.to, ref.to).trim()
      result.push({ selector: css.slice(rule.from, block.from).trim(), property: css.slice(key.from, key.to),
        value, start: offset + css.indexOf(value, key.nextSibling!.to) })
    },
  })
  return result
}

// Observe all 22 pages through the original controls. One film mounts
// sections lazily, while the other keeps its inactive sections in the DOM.
function openFilm(file: string, independent = false) {
  const source = readFileSync(file, 'utf8')
  expect(replayScriptBytes(source)).toBe(0)
  expect(source).not.toMatch(/domTextOverrides|cw-html-authoring-(?:records|consumer)|cw-html-frame-bootstrap/i)
  const errors: unknown[] = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => errors.push(error))
  const { window } = new JSDOM(source, { url: pathToFileURL(file).href, runScripts: 'dangerously', virtualConsole })
  try {
    const doc = window.document
    expect(doc.scripts).toHaveLength(1)
    const root = independent ? '#deck' : '#film'
    expect(doc.querySelectorAll(root + ' > section')).toHaveLength(22)
    const hits: TemplateStringHit[] = []
    const inline: string[] = []
    const labels: string[] = []
    const styles = Array.from(doc.querySelectorAll('style')).flatMap(el => {
      const css = el.textContent!
      return declarations(css, source.indexOf(css))
    })
    // Shared chrome once, page-specific numbers and labels on each visit.
    function collect(root: Element, pageIndex?: number) {
      const walker = doc.createTreeWalker(root, window.NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement!, rawText = node.textContent!
        if (!rawText.trim() || pageIndex === undefined && ['num', 'part', 'page'].includes(element.id)) continue
        const ancestors = []
        for (let p = element.parentElement; p && p !== root && root !== element; p = p.parentElement)
          ancestors.unshift(hint(p))
        // Only the lazy film has a program-supplied route label. A static
        // heading is ordinary editable content, not navigation metadata.
        hits.push({ ...hint(element), rawText, ancestors, pageIndex,
          routeLabel: independent || pageIndex === undefined ? undefined : labels[pageIndex] })
      }
    }
    if (independent) collect(doc.querySelector('nav')!)
    else {
      collect(doc.querySelector('header')!)
      collect(doc.querySelector('footer')!)
    }
    for (let pageIndex = 0; pageIndex < 22; pageIndex++) {
      const section = doc.querySelector(independent ? '#deck > section.on' : '#film > section:not([hidden])')!
      if (independent) {
        const num = doc.querySelector('#page')!
        expect(num.textContent).toBe(String(pageIndex + 1).padStart(2, '0') + ' / 22')
        labels.push(section.querySelector('h1,h2')?.textContent ?? '')
        collect(num, pageIndex)
      } else {
        expect(section.getAttribute('data-page')).toBe(String(pageIndex + 1))
        const part = doc.querySelector('#part')!, num = doc.querySelector('#num')!
        labels.push(part.textContent!)
        collect(part, pageIndex)
        collect(num, pageIndex)
      }
      collect(section, pageIndex)
      for (const el of doc.querySelectorAll('[style]')) {
        if (el.closest('section') ? !section.contains(el) : pageIndex !== 0) continue
        inline.push(...declarations('*{' + el.getAttribute('style') + '}').map(item => item.property))
      }
      const next = doc.querySelector<HTMLButtonElement>('#next')!
      expect(next.disabled).toBe(pageIndex === 21)
      if (!next.disabled) next.click()
    }
    expect(errors).toEqual([])
    return { source, hits, labels, styles, inline, independent }
  } finally {
    window.close()
  }
}

type Film = ReturnType<typeof openFilm>
type Level = 'L1' | 'L2' | 'L3'

function coverage(film: Film, probe: string) {
  const { source, hits, styles, inline } = film
  const counts = { L1: 0, L2: 0, L3: 0 }
  const groups: Record<string, typeof counts> = {}
  function count(group: string, level: Level) {
    counts[level]++
    const bucket = groups[group] ??= { L1: 0, L2: 0, L3: 0 }
    bucket[level]++
  }
  // No literal keyed row array in this film. CSV calculations and unkeyed
  // map() loops are still in the denominator, with no invented L2 identity.
  const arrays = syntax(scripts(source).inputs).nodes.filter(node => node.type === 'ArrayExpression'
    && node.elements.length && node.elements.every(el => el?.type === 'ObjectExpression'))
  expect(arrays).toHaveLength(0)
  const edits: { start: number; end: number; value: string }[] = []
  const expected = hits.map((hit, i) => {
    const mapped = mapDirectEdit(source, { kind: 'text', hit })
    count(hit.pageIndex === undefined ? 'sharedText' : 'pageTextAndTemplates', mapped.level)
    if (mapped.status === 'rejected') return hit.rawText
    const value = 'Probe' + i
    edits.push({ start: mapped.start, end: mapped.end, value })
    return value
  })
  for (const { selector, property, value, start } of styles) {
    const mapped = mapDirectEdit(source, { kind: 'css', selector, property })
    count(property.startsWith('--') ? 'variables' : 'otherDeclarations', mapped.level)
    if (mapped.status !== 'rejected') {
      expect(mapped.start).toBe(start)
      expect(source.slice(mapped.start, mapped.end)).toBe(value)
    }
  }
  // Include all inline declarations. Editing a raw style attribute doesn't
  // count as a mapped CSS declaration in this benchmark.
  for (const _ of inline) count('inlineDeclarations', 'L3')
  // Prove every positive text mapping in one disposable render. A collision,
  // detached literal, or a second affected instance changes this ordered vector.
  let marked = source
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start))
    marked = marked.slice(0, start) + value + marked.slice(end)
  writeFileSync(probe, marked)
  expect(openFilm(probe, film.independent).hits.map(hit => hit.rawText)).toEqual(expected)
  const total = hits.length + styles.length + inline.length
  expect(counts.L1 + counts.L2 + counts.L3).toBe(total)
  const percent = (n: number) => (100 * n / total).toFixed(2) + '%'
  return { total, ...counts, L1Rate: percent(counts.L1), L2Rate: percent(counts.L2),
    L3Rate: percent(counts.L3), direct: percent(counts.L1 + counts.L2), groups }
}

// Use the product's route resolver again on each saved revision.
function swapPages(source: string) {
  const plan = inspectProgramRoutes(source)
  expect(plan?.pages).toHaveLength(22)
  const ids = plan!.pages.map(page => page.id)
  ids.splice(13, 2, ids[14]!, ids[13]!)
  const next = applyProgramRouteEdit(source, { kind: 'order', ids })
  if (!next) throw Error(plan?.orderIssue ?? '无法调序')
  return next
}

function question(film: Film) {
  return film.hits.find(hit => hit.routeLabel === '回到值班表' && hit.className === 'ask')!
}

// Capture the actual run and producer, without handing the editor a class,
// route label or hard-coded position in the page array.
function observeQuestion(source: string) {
  const { window } = new JSDOM(markTextOrigins(source), { runScripts: 'dangerously' })
  const doc = window.document
  const adapter = createDomAuthoring(doc.documentElement, { records: () => ({}) })
  try {
    for (let i = 0; i < 22 && doc.querySelector('#part')?.textContent !== '回到值班表'; i++)
      doc.querySelector<HTMLButtonElement>('#next')!.click()
    const node = doc.querySelector('section:not([hidden]) .ask')!.firstChild!
    const { authorKey, record, bindingStatus } = adapter.describe(node)!
    const domPath = []
    for (let el = node.parentElement; el; el = el.parentElement)
      domPath.unshift({ name: el.localName, index: el.parentElement ? [...el.parentElement.children].indexOf(el) : 0 })
    return { handle: 'question', kind: 'text' as const, rawText: node.textContent!, sectionOrder: null, domPath,
      scriptCreated: true, attributeName: null, rect: { x: 0, y: 0, width: 100, height: 24 },
      bindingStatus, authoring: { authorKey, record } }
  } finally { adapter.dispose(); window.close() }
}

async function editFilm(dir: string, file: string, round: number, value: string) {
  const host = new DocumentHostService(join(dir, 'journal-' + round))
  const snapshot = await host.open(file)
  if (snapshot.model.kind !== 'text' || snapshot.binding.kind !== 'file') throw Error('Expected HTML file')
  const { documentId, epoch, revision } = snapshot
  const lease = { documentId, epoch, revision, leaseId: 'film', loadId: 'load', bindingVersion: snapshot.binding.bindingVersion, url: 'preview://film' }
  const context = { lease, tabId: 'film', rootRealPath: dir, bindingPath: file, entryRealPath: file, snapshot }
  const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
    execute: operation => host.internalAPI.dispatch(operation), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
  const report = observeQuestion(snapshot.model.source)
  const field = programTextField(snapshot.model.source, [], report)
  expect(field).toBeDefined()
  const resolved = await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: lease.leaseId,
    loadId: lease.loadId, revision, targets: [report] }, context)
  expect(resolved.targets[0]?.status).toBe('editable')
  const result = await service.edit({ ...lease, type: 'html-preview.edit', baseRevision: revision, operationId: 'edit',
    target: report.handle, change: { kind: 'text', value } }, context)
  expect(result.status).toBe('applied')
  const edited = await host.internalAPI.read(documentId)
  if (edited.model.kind !== 'text') throw Error('Expected text')
  expect(edited.model.source).toBe(replaceProgramText(field!, value))
  expect(edited.undoDepth).toBe(1)
  const mutate = async (operationId: string, mutation: Parameters<typeof host.internalAPI.dispatch>[0]['mutation']) => {
    const current = await host.internalAPI.read(documentId)
    expect((await host.internalAPI.dispatch({ documentId, epoch, operationId, actor: 'human', baseRevision: current.revision, mutation })).status)
      .toBe('applied')
  }
  // The reorder here is an explicit edit of two rows in the author's JS.
  await mutate('swap', { type: 'command', command: { type: 'markdown.replace', source: swapPages(edited.model.source) } })
  await host.internalAPI.save(documentId)
  return async () => {
    await mutate('undo-swap', { type: 'undo' })
    await mutate('undo-text', { type: 'undo' })
    expect((await host.internalAPI.read(documentId)).model).toEqual(snapshot.model)
    await mutate('redo-text', { type: 'redo' })
    await mutate('redo-swap', { type: 'redo' })
    expect((await host.internalAPI.read(documentId)).model).toMatchObject({ source: readFileSync(file, 'utf8') })
  }
}

it('benchmark 3 · independent unmodified film → measure, reorganize once, remap the two tables and verify on cold open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage2-independent-'))
  try {
    const file = join(dir, 'independent.html'), probe = join(dir, 'mapping.html')
    copyFileSync(resolve('tests/fixtures/glx-v2/film/independent.html'), file)
    const film = openFilm(file, true)
    const first = coverage(film, probe)
    process.stdout.write('① independent ' + JSON.stringify({ pages: film.labels.length, bytes: statSync(file).size, ...first }) + '\n')
    const showing = film.hits.find(hit => hit.pageIndex === 21 && hit.rawText === '1月17日晚七点　梧桐小厅')
    expect(showing).toBeDefined()
    expect(mapDirectEdit(film.source, { kind: 'text', hit: showing! }).level).toBe('L1')
    const header = (sample: Film, pageIndex: number) => sample.hits.find(hit => hit.pageIndex === pageIndex && hit.tag === 'th')!
    const original = header(film, 6)
    expect(original.rawText).toBe('单号 / 场次')
    const after = organizeFilm(film.source)
    const verified = await organizeRemapVerify({
      before: film.source, after, target: { kind: 'text', hit: original }, nextValue: '场次与单号',
      save(source) { writeFileSync(file, source) },
      coldOpen() {
        const reopened = openFilm(file, true)
        expect(header(reopened, 7).rawText).toBe(original.rawText)
        return { source: reopened.source, renderedValue: header(reopened, 6).rawText }
      },
    })
    expect(verified).toMatchObject({ verified: true, beforeLevel: 'L3', afterLevel: 'L1', replayBytes: 0 })
    const organized = openFilm(file, true)
    expect(organized).toEqual({ ...film, source: after })
    const second = coverage(organized, probe)
    expect(second.total).toBe(first.total)
    expect(second.L1).toBeGreaterThan(first.L1)
    process.stdout.write('② independent ' + JSON.stringify({ ...verified, bytes: statSync(file).size, ...second }) + '\n')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 120_000)

it('internal scripted film → one simulated local reorganization → offline edit, reorder and undo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage2-film-'))
  try {
    const file = join(dir, 'film.html'), probe = join(dir, 'mapping.html')
    copyFileSync(resolve('tests/fixtures/glx-v2/film/internal.html'), file)
    const original = openFilm(file)
    const before = original.source
    const first = coverage(original, probe)
    process.stdout.write('① original ' + JSON.stringify({ pages: original.labels.length, bytes: statSync(file).size, ...first }) + '\n')
    expect(original.labels.at(-1)).toBe('散场')
    expect(original.hits.some(hit => hit.rawText === '1月17日晚七点　·　梧桐小厅')).toBe(true)
    const computed = original.hits.find(hit => hit.pageIndex === 17 && hit.rawText === '选 B')!
    expect(mapDirectEdit(before, { kind: 'text', hit: computed }).level).toBe('L3')

    // Simulate one AI pass: inline a single transparent wrapper whose argument
    // straddles <br>. Leave all expressions, computations and page routes live.
    const old = "${ask('今年不是抽签分发的。<br>拿两张总账直接替下季选，公平吗？')}"
    const replacement = '<div class="ask">今年不是抽签分发的。<br>拿两张总账直接替下季选，公平吗？</div>'
    expect(before.split(old)).toHaveLength(2)
    const after = before.replace(old, replacement)
    const verified = await organizeRemapVerify({
      before, after, target: { kind: 'text', hit: question(original) }, nextValue: '先看看排班记录。',
      save: source => writeFileSync(file, source),
      coldOpen: () => {
        const film = openFilm(file)
        return { source: film.source, renderedValue: question(film).rawText }
      },
    })
    expect(verified).toMatchObject({ verified: true, beforeLevel: 'L3', afterLevel: 'L1', replayBytes: 0 })
    const organized = openFilm(file)
    expect(organized).toEqual({ ...original, source: after })
    const second = coverage(organized, probe)
    expect(second.total).toBe(first.total)
    expect(second.L1 + second.L2).toBeGreaterThan(first.L1 + first.L2)
    process.stdout.write('② remapped ' + JSON.stringify({ simulatedPasses: 1, changedSites: 1, ...verified,
      deltaBytes: Buffer.byteLength(after) - Buffer.byteLength(before), from: first.direct, ...second }) + '\n')

    let current = organized
    for (const [i, value] of ['先查排班。', '没有随机分配。', '看一眼值班表。', '今年由谁值班，又由谁发提醒？'].entries()) {
      const hit = question(current)
      const verifyHistory = await editFilm(dir, file, i, value)
      const reopened = openFilm(file)
      const expected = [...current.labels]
      expected.splice(13, 2, expected[14], expected[13])
      expect(reopened.labels).toEqual(expected)
      expect(question(reopened)).toMatchObject({ pageIndex: expected.indexOf('回到值班表'), rawText: value })
      const bytes = statSync(file).size
      const delta = bytes - Buffer.byteLength(current.source)
      expect(delta).toBe(Buffer.byteLength(value) - Buffer.byteLength(hit.rawText))
      await verifyHistory()
      current = reopened
      process.stdout.write('③ offline ' + JSON.stringify({ round: i + 1, bytes, delta,
        page: question(current).pageIndex! + 1, replayBytes: replayScriptBytes(current.source) }) + '\n')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 120_000)
