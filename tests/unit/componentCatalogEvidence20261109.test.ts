// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../../src/core/components/library/archive'
import { createBuiltInCatalogSource, readCatalogComponentPackage, scanComponentCatalogDirectory } from '../../src/main/componentCatalogScanner'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })

function entry(): ComponentLibraryEntry {
  return { schemaVersion: 2, id: 'test.evidence-program', title: '可改程序', kind: 'objects',
    usage: { kind: 'program', host: 'container', editable: ['parameters', 'source'], description: '局部动态读数' },
    inputs: [{ instanceId: 'first', path: ['title'], role: 'title' }],
    definitions: { program: { id: 'program', version: '1.0.0', role: 'content',
      implementation: { kind: 'source', language: 'javascript', workspace: { ownerId: 'source', entry: 'main.js' } } } },
    example: { rootIds: ['first', 'second'], instances: {
      first: { id: 'first', definitionId: 'program', data: { title: '第一组' } },
      second: { id: 'second', definitionId: 'program', data: { title: '第二组' } },
    } }, assets: { sample: { id: 'sample', path: 'assets/sample.txt', byteLength: 6 } },
    resources: { assets: { sample: new TextEncoder().encode('sample') }, components: { source: {
      'main.js': new TextEncoder().encode('export default {mount(){return {dispose(){}}}}'),
      'helper.js': new TextEncoder().encode('export const scale=1'),
    } } } }
}

async function fixture(metadata: (sha256: string) => Record<string, unknown> = () => ({})) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-catalog-evidence-'))
  roots.push(root)
  const bytes = exportComponentLibraryArchive(entry(), '1.0.0'), sha256 = createHash('sha256').update(bytes).digest('hex')
  await fs.writeFile(path.join(root, 'program.h5component'), bytes)
  await fs.writeFile(path.join(root, 'catalog.json'), JSON.stringify({ catalogVersion: 1, packages: [
    { packageId: 'test.evidence-program', version: '1.0.0', ...metadata(sha256) },
  ] }))
  return { root, bytes, sha256 }
}

it('derives archive facts without trusting catalog claims or inventing declared inputs', async () => {
  const { root, bytes } = await fixture(() => ({ library: { kind: 'structure', inputs: [{ role: 'invented' }] } }))
  const scanned = await scanComponentCatalogDirectory(root, 'trusted'), pkg = scanned.packages[0]
  expect(scanned.issues).toEqual([])
  expect(pkg.library).toEqual({ kind: 'objects', usage: entry().usage, inputs: entry().inputs,
    counts: { objects: 2, definitions: 1, assets: 1, sourceFiles: 2 } })
  expect((await readCatalogComponentPackage(scanned, pkg.packageId, pkg.version)).bytes).toEqual(bytes)

  const original = entry()
  delete original.inputs
  const builtin = createBuiltInCatalogSource(root, [original]).packages[0]
  expect(builtin.library?.inputs).toEqual([])
  expect(builtin.library?.usage?.editable).toContain('source')
  builtin.library!.usage!.editable!.push('structure')
  expect(original.usage?.editable).toEqual(['parameters', 'source'])
})

it('accepts quality and verification together only for the exact current archive bytes', async () => {
  const verifiedAt = '2026-11-09T00:00:00.000Z'
  const { root, sha256 } = await fixture(hash => ({ sha256: hash, quality: 'stable', license: { status: 'declared', expression: 'MIT' },
    verifiedCases: ['local-edit-and-cold-open'], verifiedAt, releaseBlockers: [] }))
  const scanned = await scanComponentCatalogDirectory(root, 'trusted')
  expect(scanned.issues).toEqual([])
  expect(scanned.packages[0]).toMatchObject({ sha256, quality: 'stable', verifiedCases: ['local-edit-and-cold-open'], verifiedAt, releaseBlockers: [] })
})

it.each([
  { label: 'missing byte binding', metadata: { quality: 'stable', license: { status: 'declared', expression: 'MIT' }, verifiedCases: ['case'] }, bound: false, message: 'SHA-256' },
  { label: 'missing license', metadata: { quality: 'stable', verifiedCases: ['case'] }, bound: true, message: '许可证' },
  { label: 'remaining release blocker', metadata: { quality: 'candidate', license: { status: 'declared', expression: 'MIT' }, verifiedCases: ['case'], releaseBlockers: ['unreviewed'] }, bound: true, message: '阻断' },
  { label: 'verification time without a case', metadata: { verifiedAt: '2026-11-09T00:00:00.000Z' }, bound: true, message: '验证课例' },
  { label: 'invalid verification cases', metadata: { quality: 'stable', license: { status: 'declared', expression: 'MIT' }, verifiedCases: [42] }, bound: true, message: 'verifiedCases' },
])('retains usable bytes without promoting invalid evidence: $label', async ({ metadata, bound, message }) => {
  const { root, bytes } = await fixture(sha256 => ({ ...metadata, ...(bound ? { sha256 } : {}) }))
  const scanned = await scanComponentCatalogDirectory(root, 'trusted'), pkg = scanned.packages[0]
  expect(pkg).toMatchObject({ quality: 'experimental', verifiedCases: [] })
  expect(pkg.verifiedAt).toBeUndefined()
  expect(scanned.issues).toContainEqual(expect.objectContaining({ code: 'catalog-invalid', packageId: pkg.packageId, message: expect.stringContaining(message) }))
  const read = await readCatalogComponentPackage(scanned, pkg.packageId, pkg.version)
  expect(read.bytes).toEqual(bytes)
  expect(importComponentLibraryArchive(read.bytes).entry.example.instances.first.data).toEqual({ title: '第一组' })
})

it('does not convert technical test evidence into a quality upgrade or apply another version\'s evidence', async () => {
  const { root } = await fixture(sha256 => ({ sha256, quality: 'experimental', verifiedCases: ['technical-roundtrip'],
    verifiedAt: '2026-11-09T00:00:00.000Z', releaseBlockers: ['artistic-review-pending'] }))
  const scanned = await scanComponentCatalogDirectory(root, 'trusted')
  expect(scanned.issues).toEqual([])
  expect(scanned.packages[0]).toMatchObject({ quality: 'experimental', verifiedCases: ['technical-roundtrip'], releaseBlockers: ['artistic-review-pending'] })
  const other = await fixture(sha256 => ({ sha256, version: '2.0.0', quality: 'stable', license: { status: 'declared', expression: 'MIT' }, verifiedCases: ['new-version'] }))
  expect((await scanComponentCatalogDirectory(other.root, 'trusted')).packages[0]).toMatchObject({ version: '1.0.0', quality: 'experimental', verifiedCases: [] })
})
