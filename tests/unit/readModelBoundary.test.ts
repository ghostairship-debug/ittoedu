import { parse } from '@babel/parser'
import { act, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { LEGACY_QUERY_CATALOG_DIGEST, LEGACY_RECORD_STATUSES, LEGACY_SCAN_SCOPE, LEGACY_SCANNER_VERSION, LEGACY_SCOPE_DIGEST } from '../../scripts/check-legacy-consumers'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

describe('current read models and authoring ownership boundaries', () => {
  it('keeps the GLX canvas and document views independent of archive writers and private editor stores', () => {
    const views = ['lessonWorkspace/view/WorkspaceContentHost', 'documentFiles/LessonDocumentEditor',
      'glx/GlxWorkspace', 'glx/GlxSurface', 'glx/GlxInspector', 'glx/GlxPageRail',
      'glx/GlxSourceEditor', 'glx/GlxOfficeEditor', 'glx/GlxBindingsDialog', 'glx/GlxDeliveryDialog']
    for (const view of views) {
      const code = readFileSync(join(root, 'src/renderer', view + '.tsx'), 'utf8')
      // Check imports, not text containing "getState" in an unrelated callback.
      const { program } = parse(code, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
      const refs = program.body.flatMap(item => item.type === 'ImportDeclaration' ? [item.source.value] : [])
      expect(refs.filter(path => /(?:^|\/)(?:store\/editorStore|core\/(?:glx\/container|drivers|delivery)|shared\/contracts\/component-platform)(?:\/|$)|^(?:node:)?fs(?:\/|$)/.test(path)), view).toEqual([])
    }
  })

  it('only reveals a target in its active GLX session and keeps a newer selection when the prior one completes', ({ onTestFinished }) => {
    // GLX models contain Node Buffers. Use the same typed-array realm as the file host.
    vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const documentPort = { openDocument: vi.fn(), saveDocument: vi.fn(), watchDocument: vi.fn() }
    const { result, unmount } = renderHook(() => useDocumentTabsController({ documentPort }))
    onTestFinished(unmount)
    const snapshot = (id: string): DocumentSnapshot => ({
      documentId: id, epoch: 'open-' + id, revision: 0,
      binding: { kind: 'file', path: '/' + id + '/same.glx', bindingVersion: 1, version: 'saved' },
      model: createGlxModel({ title: 'same' }), dirty: false, saving: false,
      recoverable: true, undoDepth: 0, redoDepth: 0,
    })
    const first = snapshot('first'), second = snapshot('second')
    act(() => {
      result.current.attachGlx(first, true)
      result.current.attachGlx(second, false)
      result.current.attachGlx(first, true)
    })
    expect(result.current.tabs.map(tab => [tab.documentId, tab.glx])).toEqual([['first', true], ['second', true]])
    const a = { projectId: 'first', instanceId: 'photo' }, b = { sheet: '统计', cell: 'A2', version: 'v2' }
    act(() => result.current.revealGlx('/second/same.glx', b))
    expect(result.current.glxTarget).toBeUndefined()
    act(() => result.current.revealGlx('/first/same.glx', a))
    const previous = result.current.glxTarget!
    expect(previous).toMatchObject({ tabId: 'first', target: a })
    act(() => result.current.revealGlx('/first/same.glx', b))
    act(() => previous.handled())
    expect(result.current.glxTarget).toMatchObject({ tabId: 'first', target: b })
    act(() => result.current.setActiveTab('second'))
    expect(result.current.glxTarget).toBeUndefined()
    // A .glx filename does not turn a plain text document into a project.
    expect(() => result.current.attachGlx({ ...snapshot('plain'),
      model: { kind: 'text', source: 'plain', resources: { assets: {}, components: {} } } }, true)).toThrow(/GLX v2/)
    expect(result.current.activeTab).toBe('second')
    expect(result.current.tabs).toHaveLength(2)
    expect(documentPort.saveDocument).not.toHaveBeenCalled()
  })

  it('reads the unique legacy inventory structure and status enum', () => {
    const inventoryPath = join(
      dirname(fileURLToPath(import.meta.url)),
      '../../docs/development-plan/inventories/legacy-consumers.json',
    )
    const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8')) as {
      schemaVersion: number
      scannerContract: {
        version: string
        scope: unknown
        scopeDigest: string
        queryCatalogDigest: string
      }
      baseline: {
        reconciledProductCommit?: string
        reconciledProductTreeDigest?: string
      }
      records: Array<{
        id: string
        status: string
        legacyTargets: Array<{
          expectationId: string
          path: string
          expectation: string
          symbols?: string[]
        }>
        consumerCategories: Record<string, { confirmed: unknown[]; unknowns: unknown[] }>
      }>
    }
    expect(inventory.schemaVersion).toBe(2)
    expect(inventory.scannerContract).toEqual({
      version: LEGACY_SCANNER_VERSION,
      scope: LEGACY_SCAN_SCOPE,
      scopeDigest: LEGACY_SCOPE_DIGEST,
      queryCatalogDigest: LEGACY_QUERY_CATALOG_DIGEST,
    })
    expect(inventory.baseline.reconciledProductCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(inventory.baseline.reconciledProductTreeDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(inventory.records.length).toBeGreaterThan(0)
    for (const record of inventory.records) {
      expect(LEGACY_RECORD_STATUSES).toContain(record.status)
      expect(record.legacyTargets.length).toBeGreaterThan(0)
      for (const target of record.legacyTargets) {
        expect(target.expectationId).toMatch(/^LEG-\d{3}-/)
        expect(['file-absent', 'symbol-absent']).toContain(target.expectation)
        if (target.expectation === 'symbol-absent') expect(target.symbols?.length).toBeGreaterThan(0)
      }
      expect(record.consumerCategories.staticImportsOrReferences.confirmed).toBeInstanceOf(Array)
    }
  })

})
