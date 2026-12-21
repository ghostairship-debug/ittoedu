import { deepStrictEqual, strictEqual } from 'node:assert'
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { buildToc, parseProject, type ProjectData } from '../../src/core/v2/guolingProject'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'

export const book = 'originals/票房数据.xlsx', doc = 'originals/晚场简报.docx', ppt = 'originals/票房快报.pptx'
export const dashboard = 'seats.html', glx = '星河剧场 · 票房联动.glx'

type Field = { assetId: string; sheet: string; cell: string }
type LegacySample = {
  id: string; title: string; rootIds: string[]
  assets: Record<string, { filename: string; officeCells?: Record<string, Field> }>
  instances: Record<string, {
    childIds: string[]; data: { html: string }; container: { designSize: { width: number; height: number } }
    frame: { transform: number[]; width: number; height: number }
    authoring: { workbook?: { assetId: string }; officeView?: { assetId: string }; workbookProgram?: { read: string[] } }
  }>
}

export async function ticketProject(dir: string) {
  const source = 'docs/creative-production/works/light-boundary/production/票房联动'
  for (const name of [glx, '票房数据.xlsx', '晚场简报.docx', '票房快报.pptx'])
    copyFileSync(join(source, name), join(dir, name))
  const zip = unzipSync(readFileSync(join(dir, glx)), { filter: part => part.name === 'project.json' })
  const sample: LegacySample = JSON.parse(strFromU8(zip['project.json']))
  const root = sample.instances[sample.rootIds[0]]
  const pages = [{ id: 'tickets', title: sample.title, path: 'index.html', ...root.container.designSize }]
  const blocks = root.childIds.map((id, z) => {
    const { frame, authoring } = sample.instances[id]
    const asset = authoring.workbook ?? authoring.officeView
    const path = asset ? 'originals/' + sample.assets[asset.assetId].filename : dashboard
    return { id, path, pageId: pages[0].id, shared: true,
      frame: { x: frame.transform[4], y: frame.transform[5], w: frame.width, h: frame.height, z } }
  })
  deepStrictEqual(blocks.map(b => b.path), [book, doc, ppt, dashboard])
  const program = sample.instances[blocks[3].id]
  const links: ProjectData['bindings']['links'] = []
  const workbookBytes = readFileSync(join(dir, '票房数据.xlsx'))
  // A separate field exercises static HTML linkage. The seat chart below
  // reads the reader workbook API and never uses this additional output.
  const files: ProjectData['files'] = {
    'index.html': '<!doctype html><title>晚场</title>',
    [dashboard]: program.data.html.replace('</body>', `<output id="revenue">${tickets(workbookBytes).C4}</output></body>`),
    [book]: workbookBytes,
  }
  // Retain the actual displayed values when moving the live fields into the project.
  // The supplied Word and PPT describe 136 tickets while the XLSX starts at 135.
  for (const asset of Object.values(sample.assets)) {
    if (!asset.officeCells) continue
    const path = 'originals/' + asset.filename
    const input = { id: path, bytes: readFileSync(join(dir, asset.filename)), format: path === doc ? 'docx' as const : 'pptx' as const }
    const fields = (await projectEmbeddedOffice(input)).fieldInfo!.fields
    const values = Object.fromEntries(fields.map(f => [f.id, f.value]))
    files[path] = (await projectEmbeddedOffice({ ...input, fieldEdit: { type: 'convertMany', values } })).bytes
    for (const [field, ref] of Object.entries(asset.officeCells)) {
      strictEqual(sample.assets[ref.assetId].filename, '票房数据.xlsx')
      links.push({ id: field, from: { path: book, field: ref.cell, sheet: ref.sheet }, to: { path, field } })
    }
  }
  links.push({ id: 'income', from: { path: book, sheet: '晚场', field: 'C4' }, to: { path: dashboard, field: 'revenue' } })
  return parseProject({
    manifest: { schemaVersion: 2, projectId: sample.id, title: sample.title, entry: 'index.html', exportPolicy: 'safe' },
    deck: { pages, toc: buildToc(pages) }, canvas: { blocks, cameras: [], states: [] },
    bindings: { links, publicCells: [{ path: book, sheet: '晚场', cells: program.authoring.workbookProgram!.read }] }, files,
  })
}

export function tickets(bytes: Uint8Array) {
  const cells = inspectXlsx(new OfficePackage(bytes)).sheets[0].cells
  return Object.fromEntries(cells.map(c => [c.cell, c.value]))
}
