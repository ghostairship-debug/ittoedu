// @vitest-environment node
import { expect, it } from 'vitest'
import { applyLinkagePlan, planOfficeLink, SourceLinkConflict, WorkspaceViewConflict,
  type OfficeRenderer, type LinkageProjectSnapshot } from '../../src/core/office/linkage'
import { projectEmbeddedOffice as run } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

const render: OfficeRenderer = async ({ inspection }, view) => {
  if (inspection.format === 'docx' && view.format === 'docx') return inspection.paragraphs
    .slice((view.start ?? 1) - 1, view.end).map(p => p.text).join(' ')
  if (inspection.format === 'pptx' && view.format === 'pptx')
    return inspection.slides.find(s => s.part === view.slidePart)!.shapes.map(s => s.text).join(' ')
  throw new Error('原件与视图不一致')
}

it.each(['docx', 'pptx'] as const)('uses a revision-specific review for %s, blocks a late change and keeps the original on unlink', async format => {
  const file = '原稿.' + format, path = '新稿.' + format
  const make = async (text: string) => (format === 'docx'
    ? await applyOfficeContent(undefined, { format, operation: 'create', blocks: [
      { type: 'paragraph', text: '背景' }, { type: 'paragraph', text }] })
    : await applyOfficeContent(undefined, { format, operation: 'create', slides: [{ title: '背景' }, { title: text }] })).bytes
  const [old, next, later] = await Promise.all(['原文', '第二稿', '第三稿'].map(make))
  const version = resourceContentSha256(old)
  const view = format === 'docx' ? { assetId: file, format, start: 2, end: 2 } as const
    : { assetId: file, format, slidePart: 'ppt/slides/slide2.xml' } as const
  const model: LinkageProjectSnapshot = {
    assets: { [file]: { id: file, path: file, officeVersion: version } }, bytes: { [file]: old },
    placements: { a: { id: 'a', officeView: view }, b: { id: 'b', officeView: { ...view } } },
  }
  const link = (bytes: Uint8Array, confirmView?: string) => planOfficeLink(model, 'a',
    { action: 'link', mode: 'manual', path, bytes, confirmView }, run, render)
  const review = await link(next).catch((reason: unknown) => reason)
  if (!(review instanceof WorkspaceViewConflict)) throw Error('未核实原稿位置')
  expect(review.message).toMatch(/原文.*第二稿/)
  await expect(link(later, review.version)).rejects.toThrow(WorkspaceViewConflict)
  const incoming = await link(next, review.version)
  const adopted = applyLinkagePlan(model, incoming).snapshot
  for (const p of Object.values(adopted.placements)) expect(p.html).toContain('第二稿')
  expect(() => applyLinkagePlan(adopted, incoming)).toThrow('已改变')
  const changed: LinkageProjectSnapshot = { ...adopted, bytes: { [file]: old },
    assets: { [file]: { ...adopted.assets[file], officeVersion: version } } }
  await expect(planOfficeLink(changed, 'a', { action: 'refresh', bytes: later }, run, render)).rejects.toThrow(SourceLinkConflict)
  const local = applyLinkagePlan(adopted, await planOfficeLink(adopted, 'b', { action: 'unlink' }, run, render)).snapshot
  expect(local.assets[file].workspaceLink).toBeUndefined()
  const saved = await run({ id: file, format, bytes: local.bytes[file] })
  expect(saved.inspection.format === 'docx' ? saved.inspection.paragraphs.map(p => p.text)
    : saved.inspection.slides.map(s => s.shapes.map(shape => shape.text).join(''))).toEqual(['背景', '第二稿'])
}, 30000)
