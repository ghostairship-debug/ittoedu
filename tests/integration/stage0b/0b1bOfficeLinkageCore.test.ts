// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import {
  adoptSource, applyLinkagePlan, embeddedOfficeSource, embeddedSource, LinkageConflictError,
  originalReferenceCounts, planEmbeddedWorkbookEdit, planProgramCell, planSourceLink, SourceLinkConflict, type LinkageProjectSnapshot,
  type OfficeRunner, type WorkbookRunner,
} from '../../../src/core/office/linkage'

it('keeps all linkage imports and re-exports independent of the course and web component model', () => {
  const root = resolve('src/core/office/linkage')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.[cm]?[jt]sx?$/.test(file))
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) {
    const path = resolve(root, file), source = readFileSync(path, 'utf8')
    expect(source, file).not.toMatch(/\b(CourseProjectV10|ComponentEdit)\b/)
    const imports = /\b(?:from|import|require)\s*(?:\(\s*)?['"`]([^'"`]+)['"`]/g
    for (const [, fileName] of source.matchAll(imports)) {
      const target = (fileName.startsWith('.') ? resolve(dirname(path), fileName) : fileName).replaceAll('\\', '/')
      expect(target, file).not.toMatch(/(?:^|\/)(?:component-platform|components\/web|core\/course)(?:\/|$)/)
    }
  }
})

const cell = { assetId: 'book', sheet: '报名', cell: 'B2' }
const slide = { assetId: 'deck', format: 'pptx', slidePart: 'slide1' } as const
const insert = { type: 'insertRows', sheet: '报名', index: 2, count: 1 } as const

function fixture(): LinkageProjectSnapshot {
  return {
    // Deliberately enumerate PPT first. The Word original has no placement.
    assets: {
      deck: { id: 'deck', path: 'deck.pptx', officeVersion: 'p1', officeCells: {
        total: cell, caption: { assetId: 'word', target: { kind: 'paragraph', paraId: 'line' } },
      } },
      word: { id: 'word', path: 'word.docx', officeVersion: 'w1', officeCells: { count: cell } },
      book: { id: 'book', path: 'book.xlsx', workbookVersion: 'b1' },
      unused: { id: 'unused', path: 'old.docx', officeVersion: 'old', officeCells: { count: cell } },
    },
    bytes: { book: Uint8Array.of(1), word: Uint8Array.of(2), deck: Uint8Array.of(3) },
    placements: {
      first: { id: 'first', officeView: slide, html: '旧演示' },
      second: { id: 'second', officeView: slide, html: '旧演示' },
      grid: { id: 'grid', workbook: { assetId: 'book', sheet: '报名', range: 'A2:B2' }, html: '旧表格' },
      web: { id: 'web', programs: [{ assetId: 'book', sheet: '报名', read: ['B2'],
        values: JSON.stringify({ name: '报名', cells: { B2: 5 } }) }],
        fields: { count: { text: '共5人', reference: { ...cell, text: { prefix: '共', lastValue: '5', suffix: '人' } } } } },
    },
  }
}

function revision(fileVersion: string, byte: number) {
  return { bytes: Uint8Array.of(byte), binding: { path: fileVersion, fileVersion, bindingVersion: 1 },
    history: { entries: [], undoDepth: 0, redoDepth: 0 } }
}

const workbook: WorkbookRunner = async () => ({ snapshot: { ...revision('b2', 4),
  inspection: { format: 'xlsx', sheets: [{ name: '报名', cells: [{ cell: 'B3', value: 9 }] }] } } })

it('resolves shared and indirect originals once per owner, ignoring unplaced readers', () => {
  const base = fixture()
  const shared = { ...base, placements: { first: base.placements.first, second: base.placements.second } }
  expect(Object.fromEntries(originalReferenceCounts(shared))).toEqual({ deck: 2, word: 1, book: 2 })
  expect(embeddedOfficeSource(shared, 'first').bytes).toBe(embeddedOfficeSource(shared, 'second').bytes)
  expect(embeddedOfficeSource(shared, { assetId: 'word' }).version).toBe('w1')
  expect(embeddedSource(shared, { assetId: 'book' }).bytes).toBe(base.bytes.book)
  expect(() => embeddedOfficeSource(shared, { assetId: 'unused' })).toThrow('已无使用位置')
})

it('moves a crop, program and fields together, refreshes Word before a single combined PPT update and undoes once', async () => {
  const base = fixture(), before = structuredClone(base)
  const calls: unknown[] = []
  const office: OfficeRunner = async ({ id, expectedVersion, fieldEdit }) => {
    if (fieldEdit?.type !== 'refresh') throw new Error('Expected a field refresh')
    calls.push([id, expectedVersion, fieldEdit.values])
    if (id === 'word') return { ...revision('w2', 5), inspection: { format: 'docx', tables: [],
      paragraphs: [{ index: 0, paraId: 'line', text: '共' + fieldEdit.values.count + '人' }] } }
    return { ...revision('p2', 6), inspection: { format: 'pptx', width: 800, height: 600,
      slides: [{ index: 0, part: 'slide1', partVersion: 's2', shapes: [] }] } }
  }
  const { edits } = await planEmbeddedWorkbookEdit(base, 'grid', { format: 'xlsx', edits: [insert] }, workbook,
    'b1', { embeddedOffice: office, renderOffice: async doc => doc.binding.fileVersion })
  expect(calls).toEqual([['word', 'w1', { count: '9' }], ['deck', 'p1', { total: '9', caption: '共9人' }]])
  const { snapshot, undo } = applyLinkagePlan(base, edits)
  expect(snapshot.placements.grid.workbook?.range).toBe('A3:B3')
  expect(snapshot.placements.grid.html).toContain('data-cell="B3">9')
  const program = snapshot.placements.web.programs![0]
  expect(program).toMatchObject({ read: ['B3'], aliases: { B3: 'B2' } })
  expect(JSON.parse(program.values).cells).toEqual({ B2: 9 })
  expect(snapshot.placements.web.fields?.count).toMatchObject({ reference: { cell: 'B3' }, text: '共9人' })
  expect(snapshot.assets.word.officeCells?.count).toMatchObject({ cell: 'B3' })
  expect(snapshot.assets.deck.officeCells?.total).toMatchObject({ cell: 'B3' })
  expect([snapshot.placements.first.html, snapshot.placements.second.html]).toEqual(['p2', 'p2'])
  expect(snapshot.bytes).toEqual({ book: Uint8Array.of(4), word: Uint8Array.of(5), deck: Uint8Array.of(6) })
  expect(base).toEqual(before)
  expect(undo(snapshot)).toEqual(before)
  expect(() => applyLinkagePlan(snapshot, edits)).toThrow(LinkageConflictError)
  const moved = { ...base, placements: { ...base.placements, second: { ...base.placements.second, html: '手改' } } }
  expect(() => applyLinkagePlan(moved, edits)).toThrow(LinkageConflictError)
  expect(moved.bytes).toEqual(before.bytes)
})

it('rejects a first program binding and a concurrent cell edit in either application order', async () => {
  const base = fixture()
  base.placements = { grid: base.placements.grid, web: { id: 'web' } }
  const run: WorkbookRunner = async ({ content }) => ({ snapshot: {
    ...(content ? revision('b2', 9) : revision('b1', 5)),
    inspection: { format: 'xlsx', sheets: [{ name: cell.sheet, cells: [{ cell: cell.cell, value: content ? 9 : 5 }] }] },
  } })
  const binding = await planProgramCell(base, {
    canBind: () => true, validate: () => {}, hasSheet: () => false, remaining: () => undefined, freeze: () => '',
  }, 'web', cell, 'b1', run)
  const change = await planEmbeddedWorkbookEdit(base, 'grid', {
    format: 'xlsx', edits: [{ sheet: cell.sheet, cell: cell.cell, value: 9 }],
  }, run, 'b1')

  const edited = applyLinkagePlan(base, change.edits).snapshot
  expect(edited.placements.grid.html).toContain('data-cell="B2">9')
  expect.soft(() => applyLinkagePlan(edited, binding.edits)).toThrow(LinkageConflictError)
  const bound = applyLinkagePlan(base, binding.edits).snapshot
  expect(JSON.parse(bound.placements.web.programs![0].values).cells).toEqual({ B2: 5 })
  expect.soft(() => applyLinkagePlan(bound, change.edits)).toThrow(LinkageConflictError)
})

it('rejects stale workbooks and divergent linked revisions without replacing the local original', async () => {
  const base = fixture()
  await expect(planEmbeddedWorkbookEdit(base, 'grid', { format: 'xlsx', edits: [insert] }, workbook, 'stale'))
    .rejects.toThrow(LinkageConflictError)
  const link = { path: 'book.xlsx', mode: 'live' } as const
  expect(() => adoptSource({ ...base.assets.book, workspaceLink: { ...link, version: 'earlier' } },
    base.bytes.book, { link, bytes: Uint8Array.of(7) }, 'incoming')).toThrow(SourceLinkConflict)
  expect(base.bytes.book).toEqual(Uint8Array.of(1))
})

it('does not reconnect a detached original by applying a stale mode change to identical bytes', () => {
  const base = fixture()
  const book = base.assets.book
  book.workspaceLink = { path: book.path, mode: 'live', version: 'b1' }
  const mode = planSourceLink(book, base.bytes.book, { action: 'mode', mode: 'manual' })
  const unlink = planSourceLink(book, base.bytes.book, { action: 'unlink' })
  if (!('edits' in mode && 'edits' in unlink)) throw new Error('Expected metadata operations')
  const { snapshot } = applyLinkagePlan(base, unlink.edits)
  expect(snapshot.bytes.book).toBe(base.bytes.book)
  expect(() => applyLinkagePlan(snapshot, mode.edits)).toThrow(LinkageConflictError)
  expect(snapshot.assets.book.workspaceLink).toBeUndefined()
})

it('moves design field anchors on column insertion but preserves a manually changed layer', async () => {
  const base = fixture()
  const layer = { name: '人数', type: 'text', x: 0, y: 0, width: 80, height: 32, rotation: 0, opacity: 1,
    hidden: false, locked: false, flip: false, color: '#000000', radius: 0, fontSize: 16,
    bold: false, align: 'left', fit: 'contain' }
  const board = { id: 'poster', name: '海报', width: 100, height: 100, background: '#ffffff', transparent: false,
    layers: [{ ...layer, id: 'bound', text: '共5人' }, { ...layer, id: 'local', text: '共6人' }] }
  const ref = base.placements.web.fields!.count.reference
  base.assets.poster = { id: 'poster', path: 'poster.design.json', designVersion: 'd1',
    officeCells: { bound: ref, local: ref } }
  base.bytes.poster = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }))
  base.placements = { poster: { id: 'poster', designId: 'poster' } }
  const run: WorkbookRunner = async () => ({ snapshot: { ...revision('b2', 4),
    inspection: { format: 'xlsx', sheets: [{ name: '报名', cells: [{ cell: 'C2', value: 9 }] }] } } })
  const { edits, notices } = await planEmbeddedWorkbookEdit(base, { assetId: 'book' }, {
    format: 'xlsx', edits: [{ type: 'insertColumns', sheet: '报名', index: 2, count: 1 }],
  }, run, 'b1', { renderDesign: async bytes => JSON.parse(new TextDecoder().decode(bytes)).board.layers
    .map((item: { text: string }) => item.text).join('/') })
  const { snapshot } = applyLinkagePlan(base, edits)
  expect(snapshot.placements.poster.html).toBe('共9人/共6人')
  expect(snapshot.assets.poster.officeCells).toMatchObject({ bound: { cell: 'C2' }, local: { cell: 'C2' } })
  expect(notices?.join('')).toContain('已手改')
})
