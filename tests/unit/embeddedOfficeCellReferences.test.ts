import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createComponentReferenceCapture, extractComponentLibraryEntry, lockedAssetReader,
  prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../../src/core/components/library/archive'
import { prepareCourseObjectPaste } from '../../src/core/course/courseObjectEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyComponentOperation, captureComponentOperation, checkComponentExpectations } from '../../src/core/drivers/courseV10Operations'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { ComponentInstance } from '../../src/shared/contracts/component-platform/project'

function source() {
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const view = (id: string, authoring: ComponentInstance['authoring']): ComponentInstance => ({
    id, definitionId: WEB_DEFINITION.id, data: { html: '<p>总计</p>' }, authoring,
    frame: { width: 260, height: 180, transform: [1, 0, 0, 1, 80, 80] },
  })
  const instances = [
    view('summary', { officeView: { format: 'docx', assetId: 'word' } }),
    view('slide', { officeView: { format: 'pptx', assetId: 'deck', slidePart: 'ppt/slides/slide1.xml' } }),
    view('table', { workbook: { assetId: 'book', sheet: '汇总', range: 'A1:C3' } }),
  ]
  for (const item of instances) project.instances[item.id] = item
  project.instances[project.rootIds[0]].childIds = instances.map(item => item.id)
  project.assets = {
    book: { id: 'book', workbookVersion: 'v1', path: 'workbooks/book.xlsx' },
    word: { id: 'word', officeVersion: 'w1', path: 'office/word.docx', officeCells: {
      title: { assetId: 'book', sheet: '汇总', cell: 'A1' },
    } },
    deck: { id: 'deck', officeVersion: 'p1', path: 'office/deck.pptx', officeCells: {
      title: { assetId: 'book', sheet: '汇总', cell: 'B2' },
    } },
  }
  // The library and project driver own the dependencies. Office contents are
  // opaque here, and the destination deliberately has a different "book".
  const resources = { assets: { book: Uint8Array.of(1), word: Uint8Array.of(2), deck: Uint8Array.of(3) }, components: {} }
  return { project, resources }
}

it.each(['library', 'clipboard'])('preserves a single shared workbook when copying Word and PPT fields through %s', mode => {
  const { project, resources } = source(), roots = ['summary', 'slide']
  const destination = createBlankCourseProjectV10(), surfaceId = destination.rootIds[0]
  destination.assets.book = { ...project.assets.book, workbookVersion: 'other' }
  const target = { documentId: 'destination', project: destination, surfaceId, resources: { assets: { book: Uint8Array.of(9) }, components: {} } }
  const options = { container: { kind: 'surface' as const, surfaceId }, index: 0 }
  const command = () => {
    if (mode === 'clipboard') {
      const paste = prepareCourseObjectPaste({ documentId: 'source', project, resources, roots }, { ...options, capturedTarget: target })
      return captureComponentOperation(destination, paste.edits, paste.readPaths)
    }
    const { entry } = extractComponentLibraryEntry(project, resources, { id: 'reports', title: '汇报', rootIds: roots })
    const archive = importComponentLibraryArchive(exportComponentLibraryArchive(entry))
    return prepareComponentLibraryInsertion(destination, archive.entry, options).command
  }
  const driver = new CourseV10Driver()
  const applied = driver.apply({ kind: 'course-v10', project: destination, resources: target.resources }, command())
  const reopened = driver.load(driver.serialize(applied))
  if (reopened.kind !== 'course-v10') throw new Error('Expected GLX')
  const cells = reopened.project.instances[surfaceId].childIds!.map(id => {
    const assetId = reopened.project.instances[id].authoring!.officeView!.assetId
    return reopened.project.assets[assetId].officeCells!.title
  })
  const book = cells[0].assetId
  expect(book).not.toBe('book')
  expect(cells).toEqual([{ assetId: book, sheet: '汇总', cell: 'A1' }, { assetId: book, sheet: '汇总', cell: 'B2' }])
  expect(reopened.project.assets[book].workbookVersion).toBe('v1')
  expect(reopened.resources.assets[book]).toEqual(resources.assets.book)
  expect(reopened.project.assets.book.workbookVersion).toBe('other')
  expect(project.assets.word.officeCells!.title.assetId).toBe('book')
})

it('copies a single PPT with its invisible Word and workbook, and detects a concurrent Word field change', () => {
  const { project, resources } = source()
  project.assets.deck.officeCells = { sentence: { assetId: 'word', target: { kind: 'field', id: 'title' } } }
  const destination = createBlankCourseProjectV10(), surfaceId = destination.rootIds[0]
  const target = { documentId: 'destination', project: destination, surfaceId, resources: { assets: {}, components: {} } }
  const paste = prepareCourseObjectPaste({ documentId: 'source', project, resources, roots: ['slide'] },
    { container: { kind: 'surface', surfaceId }, index: 0, capturedTarget: target })
  const driver = new CourseV10Driver()
  const applied = driver.apply({ kind: 'course-v10', project: destination, resources: target.resources },
    captureComponentOperation(destination, paste.edits, paste.readPaths))
  const result = driver.load(driver.serialize(applied))
  if (result.kind !== 'course-v10') throw new Error('Expected GLX')
  const { assets, instances } = result.project
  const visible = instances[surfaceId].childIds!
  expect(visible).toHaveLength(1)
  const deck = assets[instances[visible[0]].authoring!.officeView!.assetId]
  const word = assets[deck.officeCells!.sentence.assetId], book = assets[word.officeCells!.title.assetId]
  expect(word.officeVersion).toBe('w1')
  expect(book.workbookVersion).toBe('v1')
  expect(deck.officeCells!.sentence).toEqual({ assetId: word.id, target: { kind: 'field', id: 'title' } })
  expect(Object.keys(assets)).toHaveLength(3)
  const update = (asset: typeof book) => captureComponentOperation(result.project, [{
    type: 'asset.replace', asset, expectedBytes: result.resources.assets[asset.id], bytes: Uint8Array.of(10),
  }])
  const editSource = update({ ...book, workbookVersion: 'v2' })
  const retarget = update({ ...deck, officeCells: { sentence: { assetId: word.id, target: { kind: 'title' } } } })
  expect(() => checkComponentExpectations(applyComponentOperation(result.project, retarget), editSource)).toThrow('@sourceReaders.')
  instances[visible[0]].locked = true
  expect(lockedAssetReader(result.project, book.id, createComponentReferenceCapture(result.project, result.resources))?.id).toBe(visible[0])
})

it('keeps workbooks used by Office originals after their last visible placements are removed', () => {
  const { project } = source()
  const remove: ComponentEdit = { type: 'asset.remove', assetId: 'book' }
  const remaining = applyComponentOperation(project, captureComponentOperation(project, [
    { type: 'instance.remove', instanceId: 'table' },
    { type: 'instance.remove', instanceId: 'summary' },
    { type: 'instance.remove', instanceId: 'slide' },
  ]))
  expect(() => applyComponentOperation(remaining, captureComponentOperation(remaining, [remove]))).toThrow('仍被工程内容使用')
  const cleanup = captureComponentOperation(remaining, [
    { type: 'asset.remove', assetId: 'word' }, { type: 'asset.remove', assetId: 'deck' }, remove,
  ])
  expect(applyComponentOperation(remaining, cleanup).assets).toEqual({})
})

it('conflicts on a concurrent field retarget or workbook change and respects the locked Office reader', () => {
  const { project, resources } = source()
  const refresh = captureComponentOperation(project, [{ type: 'asset.replace', asset: { ...project.assets.book, workbookVersion: 'v2' },
    expectedBytes: resources.assets.book, bytes: Uint8Array.of(4) }])
  const rebind = captureComponentOperation(project, [{ type: 'asset.replace', asset: { ...project.assets.word,
    officeCells: { title: { assetId: 'book', sheet: '汇总', cell: 'C3' } } }, bytes: resources.assets.word, expectedBytes: resources.assets.word }])
  expect(() => checkComponentExpectations(applyComponentOperation(project, rebind), refresh)).toThrow('@sourceReaders.book')
  expect(() => checkComponentExpectations(applyComponentOperation(project, refresh), rebind)).toThrow('assets.book')
  project.instances.slide.locked = true
  expect(lockedAssetReader(project, 'book', createComponentReferenceCapture(project, resources))?.id).toBe('slide')
  expect(() => applyComponentOperation(project, refresh, resources)).toThrow('锁定')
})
