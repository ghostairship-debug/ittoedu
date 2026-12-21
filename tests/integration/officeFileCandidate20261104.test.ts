// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Document, Header, Packer, Paragraph } from 'docx'
import { strToU8, zipSync } from 'fflate'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { prepareOfficeFileCandidate, validateOfficeFileCandidate } from '../../src/main/workbench/office/officeFileCandidate'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { OfficeCandidateContent } from '../../src/shared/workbench/officeCandidate'
import { DOMParser } from '@xmldom/xmldom'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
async function word() {
  return new Uint8Array(await Packer.toBuffer(new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph('Original header')] }) },
    children: [new Paragraph('First paragraph'), new Paragraph('Human paragraph')],
  }] })))
}
function plan(bytes: Uint8Array, format: OfficeCandidateContent['format'], parts: string[]): OfficeCandidateContent {
  const pkg = new OfficePackage(bytes)
  return { format, changes: parts.map(part => ({ part, partVersion: pkg.parts[part] ? pkg.partVersion(part) : null })) }
}

it('accepts explicit header changes, preserves other parts and rejects undeclared or broken package changes', async () => {
  const original = await word(), pkg = new OfficePackage(original)
  const header = Object.keys(pkg.parts).find(part => /^word\/header\d+\.xml$/.test(part))!
  descendants(pkg.xml(header), NS.word, 't')[0]!.textContent = 'Candidate header'; pkg.write(header)
  const candidate = pkg.save(), content = plan(original, 'docx', [header])
  const accepted = validateOfficeFileCandidate(original, candidate, content)
  expect(accepted.changedParts).toEqual([header])
  const before = new OfficePackage(original), after = new OfficePackage(accepted.bytes)
  for (const part of Object.keys(before.parts)) if (part !== header) expect(after.parts[part]).toEqual(before.parts[part])
  const extra = new OfficePackage(candidate)
  descendants(extra.xml(extra.main()), NS.word, 't')[0]!.textContent = 'Undeclared'; extra.write(extra.main())
  expect(() => validateOfficeFileCandidate(original, extra.save(), content)).toThrow('未声明的部件变化')
  expect(() => validateOfficeFileCandidate(original, candidate, { ...content, changes: [{ part: header, partVersion: '0'.repeat(64) }] })).toThrow('版本不符')
  const broken = new OfficePackage(candidate), rels = 'word/_rels/document.xml.rels'
  const relation = descendants(broken.xml(rels), NS.relationship, 'Relationship').find(node => node.getAttribute('Type')?.endsWith('/header'))!
  relation.setAttribute('Target', 'missing-header.xml'); broken.write(rels)
  expect(() => validateOfficeFileCandidate(original, broken.save(), plan(original, 'docx', [header, rels]))).toThrow('缺少目标部件')
  const traversal = zipSync({ ...before.parts, '../escape.xml': strToU8('<escape/>') })
  expect(() => validateOfficeFileCandidate(original, traversal, content)).toThrow('路径无效')
})

it('proves XML subtrees and frozen selections from actual bytes, not the candidate declaration', async () => {
  const original = await word(), source = new OfficePackage(original), main = source.main()
  const first = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'Changed first' }] })
  const content: OfficeCandidateContent = { format: 'docx', changes: [{ part: main, partVersion: source.partVersion(main),
    paths: [[{ name: 'w:body', index: 0 }, { name: 'w:p', index: 0 }]] }] }
  expect(validateOfficeFileCandidate(original, first.bytes, content).changedParts).toEqual([main])
  expect(() => validateOfficeFileCandidate(original, first.bytes, { ...content, changes: [{ ...content.changes[0]!,
    paths: [[{ name: 'w:document', index: 0 }, ...content.changes[0]!.paths![0]!]] }] })).toThrow('不要重复根元素名称')
  const both = await applyOfficeContent(first.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 1, text: 'Changed neighbor' }] })
  expect(() => validateOfficeFileCandidate(original, both.bytes, content)).toThrow('子树范围外')
  const selection = { format: 'docx' as const, start: { paragraph: 0, offset: 0 }, end: { paragraph: 0, offset: 15 }, wholeParagraphs: [0] }
  expect(validateOfficeFileCandidate(original, first.bytes, plan(original, 'docx', [main]), selection).changedParts).toEqual([main])
  expect(() => validateOfficeFileCandidate(original, both.bytes, plan(original, 'docx', [main]), selection)).toThrow('所选段落之外')
  expect(() => validateOfficeFileCandidate(original, first.bytes, content, { ...selection, wholeParagraphs: undefined })).toThrow('精确文字选区')
  const withPart = new OfficePackage(original)
  withPart.setBinary('customXml/range.xml', strToU8('<root><child>Keep</child></root>'))
  const hasPart = withPart.save(), removed = new OfficePackage(hasPart)
  removed.remove('customXml/range.xml')
  const deletion: OfficeCandidateContent = { format: 'docx', changes: [{ part: 'customXml/range.xml',
    partVersion: withPart.partVersion('customXml/range.xml'), paths: [[{ name: 'child', index: 0 }]] }] }
  expect(() => validateOfficeFileCandidate(hasPart, removed.save(), deletion)).toThrow('不能删除整个部件')
  expect(validateOfficeFileCandidate(hasPart, removed.save(), { ...deletion, changes: [{ ...deletion.changes[0]!, paths: [[]] }] }).changedParts)
    .toEqual(['customXml/range.xml'])
})

it('explains a wrong animation path without accepting a broader scope or changing the ready candidate', async () => {
  const created = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: 'Keep title' }] })
  const pkg = new OfficePackage(created.bytes), part = 'ppt/slides/slide1.xml', xml = pkg.xml(part)
  const timing = new DOMParser().parseFromString(`<p:timing xmlns:p="${NS.slide}"><p:tnLst><p:par><p:cTn id="1"><p:childTnLst><p:seq><p:cTn id="2"><p:childTnLst><p:par><p:cTn id="3"><p:childTnLst><p:animEffect><p:cBhvr><p:cTn id="7" dur="500"/></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq><p:animEffect><p:cBhvr><p:cTn id="8" dur="500"/></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`, 'text/xml').documentElement
  xml.documentElement.appendChild(xml.importNode(timing, true)); pkg.write(part)
  const original = pkg.save(), next = new OfficePackage(original)
  for (const node of descendants(next.xml(part), NS.slide, 'cTn').filter(node => ['7', '8'].includes(node.getAttribute('id')!))) node.setAttribute('dur', '1250')
  next.write(part); const candidate = next.save(), frozen = Uint8Array.from(candidate)
  const steps = (names: string) => names.split('/').map(name => ({ name: `p:${name}`, index: 0 }))
  const prefix = 'timing/tnLst/par/cTn/childTnLst/'
  const correct = [steps(prefix + 'seq/cTn/childTnLst/par/cTn/childTnLst/animEffect/cBhvr/cTn'), steps(prefix + 'animEffect/cBhvr/cTn')]
  const content: OfficeCandidateContent = { format: 'pptx', changes: [{ part, partVersion: pkg.partVersion(part), paths: correct }] }
  const wrong = { ...content, changes: [{ ...content.changes[0]!, paths: [correct[0], steps(prefix + 'seq/cTn/childTnLst/animEffect/cBhvr/cTn')] }] }
  let message = ''
  try { validateOfficeFileCandidate(original, candidate, wrong) } catch (error) { message = String(error) }
  expect(message).toContain('无法证明 XML 修改范围：p:animEffect[0]')
  expect(message).toContain(`${part} paths[1] 原稿，step[8]`)
  expect(message).toContain('已解析父路径 /p:sld/p:timing[0]/p:tnLst[0]/p:par[0]/p:cTn[0]/p:childTnLst[0]/p:seq[0]/p:cTn[0]/p:childTnLst[0]')
  expect(message).toContain('实际直接子级及数量：p:par (1)')
  expect(message).toContain('重试同一ready候选'); expect(message).toContain('原件与当前草稿未修改')
  expect(candidate).toEqual(frozen)
  expect(validateOfficeFileCandidate(original, candidate, content).changedParts).toEqual([part])
  const outside = new OfficePackage(candidate); descendants(outside.xml(part), NS.drawing, 't')[0]!.textContent = 'Unrequested title'; outside.write(part)
  expect(() => validateOfficeFileCandidate(original, outside.save(), content)).toThrow('子树范围外')
})

it('merges a delayed candidate with human work, shares undo/redo and saves through the existing owner', async () => {
  const original = await word(), root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-file-candidate-')); roots.push(root)
  const filename = path.join(root, 'document.docx'), owner = path.join(root, 'owner')
  await fs.writeFile(filename, original)
  const host = new DocumentHostService(owner), office = new OfficeFileService(host), files = new AgentFileService(host)
  const binding = await office.bindWorking(filename, true)
  const context = { runId: 'candidate-run', workspaceRoot: root, permission: 'workspace' as const }
  await files.executeOffice(context, 'office.inspect', { path: filename }, 'read-original')
  const first = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'AI candidate' }] })
  const human = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 1, text: 'Human continued' }] }, { actor: 'human' })
  const input = { path: filename, expectedVersion: binding.fileVersion, source: 'compute-owned@candidate.docx',
    content: plan(original, 'docx', [new OfficePackage(original).main()]) }
  const outcome = await files.executeOffice(context, 'office.acceptCandidate', input, 'accept-candidate', first.bytes)
  expect(outcome.data).toMatchObject({ status: 'draft', saved: false, applied: true, inspection: { paragraphs: [
    { text: 'AI candidate' }, { text: 'Human continued' },
  ] } })
  expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
  const latest = await office.bindWorking(filename), undone = await office.moveHistory(latest, 'undo')
  expect(await office.readWorking(undone.binding)).toEqual(human.observedBytes)
  const redone = await office.moveHistory(undone.binding, 'redo')
  await office.saveWorking(redone.binding)
  const cold = new OfficeFileService(new DocumentHostService(owner)), reopened = await cold.bindWorking(filename, true)
  expect(inspectOfficeContent(await cold.readWorking(reopened), 'docx')).toMatchObject({ paragraphs: [{ text: 'AI candidate' }, { text: 'Human continued' }] })
  await expect(files.executeOffice({ ...context, runId: 'unobserved' }, 'office.acceptCandidate', input, 'wrong-run', first.bytes)).rejects.toThrow('无法确定成果所依据的原稿')
  await expect(files.executeOffice({ ...context, assertActive: () => { throw new Error('stopped') } }, 'office.acceptCandidate', input, 'stopped', first.bytes)).rejects.toThrow('stopped')
  expect(inspectOfficeContent(await fs.readFile(filename), 'docx')).toMatchObject({ paragraphs: [
    { text: 'AI candidate' }, { text: 'Human continued' },
  ] })
}, 20_000)

it('recalculates candidate Excel inputs before accepting them while retaining the original formula', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[2, { formula: 'A1*2' }]] }] })
  const pkg = new OfficePackage(initial.bytes), sheet = 'xl/worksheets/sheet1.xml'
  const input = descendants(pkg.xml(sheet), NS.sheet, 'c').find(node => node.getAttribute('r') === 'A1')!
  children(input, NS.sheet, 'v')[0]!.textContent = '9'; pkg.write(sheet)
  const result = await prepareOfficeFileCandidate(initial.bytes, pkg.save(), plan(initial.bytes, 'xlsx', [sheet]), { format: 'xlsx', sheet: 'Data', range: 'A1' })
  expect(result.calculation).toMatchObject({ status: 'complete', values: [{ sheet: 'Data', cell: 'B1', value: 18 }] })
  expect(inspectOfficeContent(result.bytes, 'xlsx')).toMatchObject({ sheets: [{ cells: [{ value: 9 }, { formula: 'A1*2', value: 18 }] }] })
})

it('validates disjoint Excel candidate cells from package bytes and rejects a change in the gap', async () => {
  const original = (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[1, 2, 3], [4, 5, 6]] }] })).bytes
  const sheet = 'xl/worksheets/sheet1.xml', content = plan(original, 'xlsx', [sheet])
  const selection = { format: 'xlsx' as const, sheet: 'Data', ranges: ['A1:A2', 'C1:C2'] }
  const candidate = (edits: Record<string, string>) => {
    const pkg = new OfficePackage(original)
    for (const [address, value] of Object.entries(edits)) {
      const cell = descendants(pkg.xml(sheet), NS.sheet, 'c').find(node => node.getAttribute('r') === address)!
      children(cell, NS.sheet, 'v')[0]!.textContent = value
    }
    pkg.write(sheet); return pkg.save()
  }
  const accepted = validateOfficeFileCandidate(original, candidate({ A1: '10', C2: '60' }), content, selection)
  expect(inspectOfficeContent(accepted.bytes, 'xlsx')).toMatchObject({ sheets: [{ cells: [
    { cell: 'A1', value: 10 }, { cell: 'B1', value: 2 }, { cell: 'C1', value: 3 },
    { cell: 'A2', value: 4 }, { cell: 'B2', value: 5 }, { cell: 'C2', value: 60 },
  ] }] })
  expect(() => validateOfficeFileCandidate(original, candidate({ A1: '10', B2: '50', C2: '60' }), content, selection)).toThrow('所选单元格之外')
})

it('rechecks the physical version before acknowledging a closed-file candidate no-op', async () => {
  const original = await word(), root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-candidate-noop-')); roots.push(root)
  const filename = path.join(root, 'closed.docx'), host = new DocumentHostService(path.join(root, 'owner'))
  await fs.writeFile(filename, original)
  const office = new OfficeFileService(host), binding = await host.artifacts.bind(filename)
  const external = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'External writer' }] })
  const read = host.artifacts.read.bind(host.artifacts); let reads = 0
  const probe = vi.spyOn(host.artifacts, 'read').mockImplementation(async value => {
    if (++reads === 2) await fs.writeFile(filename, external.bytes)
    return read(value)
  })
  try {
    await expect(office.acceptFileCandidate(binding, original, { format: 'docx', changes: [] },
      { operationId: 'candidate-noop', observedBytes: original, expectedVersion: binding.fileVersion })).rejects.toThrow()
    expect(reads).toBe(2)
    expect(await fs.readFile(filename)).toEqual(Buffer.from(external.bytes))
  } finally { probe.mockRestore() }
})
