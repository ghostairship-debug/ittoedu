// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse } from 'yaml'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { workbenchReferenceLibrary } from '../../src/main/workbench/referenceLibrary'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import type { OfficeContentInspection } from '../../src/shared/workbench/officeFiles'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'

it('follows the staged reference library, opens the editable copies and runs its Office examples', async () => {
  const root = await fs.mkdtemp(path.join(process.env.GUOLING_TEST_WORKSPACE_PARENT ?? tmpdir(), 'editable-guides-'))
  try {
    const workspaceRoot = path.join(root, 'work'), library = path.join(root, 'reference-library')
    await Promise.all([fs.mkdir(library), fs.mkdir(workspaceRoot)])
    const config = parse(await fs.readFile('electron-builder.yml', 'utf8'))
    const filters: string[] = config.extraResources.find((entry: { to: string }) => entry.to === 'reference-library').filter
    const location = workbenchReferenceLibrary({ isPackaged: true, resourcesPath: root, appPath: path.join(root, 'app.asar') })
    const skills = new BundledSkillService(bundledSkills, location)
    const guide = await skills.read({ skill: 'orchestrate-courseware', path: 'references/creative-reference.md', offset: 0, limit: 64000 })
    if (guide.status !== 'read') throw new Error(guide.status)
    const index = path.join(location.referenceRoot, 'creative-reference', 'README.md')
    expect(guide.content).toContain(index.replaceAll('\\', '/'))
    const host = () => new DocumentHostService(path.join(root, 'journal'), {}, { readOnlyFileRoots: location.readOnlyRoots })
    const documents = host(), files = documents.agentFiles
    const context = { runId: 'samples', permission: 'workspace' as const, workspaceRoot }
    // Stage only files reached from the guide, with no access to repository siblings.
    async function stage(file: string) {
      const relative = path.relative(location.referenceRoot, file).replaceAll('\\', '/')
      expect(filters.some(pattern => path.matchesGlob(relative, pattern)), relative).toBe(true)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.copyFile(path.resolve(relative), file)
    }
    async function read(file: string) {
      await stage(file)
      const { data } = await files.execute(context, 'file.read', { path: file }, 'read-' + path.basename(file))
      return (data as { text: string }).text
    }
    const links = (owner: string, text: string) => [...text.matchAll(/\]\(([^)#]+)\)/g)].map(match => path.resolve(path.dirname(owner), match[1]!))
    const guides = links(index, await read(index)).filter(file => path.basename(path.dirname(file)) === 'samples')
    expect(guides.map(file => path.basename(file))).toEqual(expect.arrayContaining([
      'docx.md', 'glx.md', 'native-composition.md', 'pptx.md', 'xlsx.md',
    ]))
    for (const guide of guides) {
      const text = await read(guide)
      if (guide.endsWith('pptx.md')) {
        const resources = links(guide, text)
        const sketches = resources.filter(file => file.endsWith('.json'))
        expect(sketches).toHaveLength(4)
        const gallery = resources.find(file => file.endsWith(path.join('drawings', 'index.md')))!
        const collection = links(gallery, await read(gallery))
        const sample = collection.find(file => file.endsWith('evidence.md'))!
        const example = await read(sample)
        await stage(links(sample, example).find(file => file.endsWith('.png'))!)
        const evidence = JSON.parse(example.match(/```json\s+([^]+?)```/)![1]!)
        const drawings = collection.filter(file => file.endsWith('.json'))
        const scenes = collection.filter(file => file.endsWith('.svg') && path.dirname(file) !== path.dirname(gallery))
        expect(drawings).toHaveLength(6)
        expect(scenes.map(file => path.basename(file)).sort()).toEqual(['hands.svg', 'kite.svg'])
        await Promise.all(scenes.map(stage))
        sketches.push(...drawings)
        await Promise.all(sketches.map(stage))
        const name = '笔画借用.pptx'
        const made = await files.executeOffice(context,'office.create',{ name,
          content: { format: 'pptx', design: { accent: 'BE4428' },
            slides: [...sketches.map(sketchFrom => ({ title: '观察', sketchFrom })),
              ...scenes.map(svgFrom => ({ title: '', artPosition: 'bleed', svgFrom,
                svg: '<svg viewBox="0 0 960 540"><use href="#' + (svgFrom.endsWith('hands.svg') ? 'release' : 'before') + '"/></svg>' })),
              evidence] } },'sketch')
        expect(made.data).toMatchObject({ saved: true })
        const opened = await host().agentFiles.executeOffice(context,'office.inspect',{ path: name, preview: false },'sketch-read')
        const { inspection } = opened.data as { inspection: OfficeContentInspection }
        if (inspection.format !== 'pptx') throw Error(inspection.format)
        expect(inspection.slides).toHaveLength(sketches.length + scenes.length + 1)
        const last = inspection.slides.at(-1)!
        expect(last.shapes.find(s => s.kind === 'table')?.cells).toEqual(evidence.table.rows)
        expect(last.shapes.find(s => s.chart)?.chart?.series[0].values.map(v => v.value)).toEqual([20, 5])
        for (const slide of inspection.slides.slice(0, -1)) {
          expect(slide.shapes.some(s => s.name.startsWith('sketch-') && s.editable.includes('transform'))).toBe(true)
          if (slide.index >= 4 && slide.index < sketches.length)
            expect(slide.shapes.some(s => s.fill === 'BE4428' || s.stroke === 'BE4428')).toBe(true)
        }
      }
      // Follow the guide's links even when a work lives in a later round of examples.
      const assets = [...new Set(links(guide, text))].filter(file => file.includes(path.join('creative-production', 'quality')))
      await Promise.all(assets.map(stage))
      const examples = assets.filter(file => /\.(glx|docx|pptx|xlsx)$/.test(file))
      expect(examples.length).toBeGreaterThan(0)
      const composition = path.basename(guide) === 'native-composition.md'
      if (composition) expect(examples.map(file => path.basename(file))).toEqual(expect.arrayContaining(['original.glx', 'changed.glx']))
      for (const source of examples) {
        const name = '副本-' + path.basename(source), copy = path.join(workspaceRoot, name)
        const copied = await files.execute(context, 'file.copy', { sources: [source], destination: '.', name }, 'copy-' + name)
        expect(copied.data).toMatchObject({ operation: { status: 'success' } })
        if (source.endsWith('.glx')) {
          const opened = await files.execute(context, 'file.open', { path: copy }, 'open-' + name)
          expect(opened.opened).toMatchObject({ kind: 'course-v10', writable: true })
          const view = await files.execute(context, 'file.observe', { path: copy }, 'observe-' + name)
          if (composition) {
            expect(view.data).toMatchObject({ current: { surfaces: 1, title: '自然馆' } })
            const { model } = await documents.open(copy)
            if (model.kind !== 'course-v10') throw new Error(model.kind)
            const text = path.basename(source) === 'original.glx' ? '灯熄以后' : '灯熄之后'
            expect(model.project.instances.title?.data).toMatchObject({ content: { inlines: [{ type: 'text', text }] } })
          } else expect(view.data).toMatchObject({ current: { surfaces: 3, title: '纸桥实验室' } })
          continue
        }
        const initial = await files.executeOffice(context, 'office.inspect', { path: copy }, 'inspect-' + name)
        expect(initial.data).toMatchObject({ writable: true })
        if (source.endsWith(path.join('museum', 'E.docx'))) {
          expect(initial.data).toMatchObject({ inspection: { tables: [expect.arrayContaining([['榕桥修伞铺的二十秒', '值班员']])] } })
          continue
        }
        const content = JSON.parse(text.match(/```json\s+([^]+?)```/)![1]!)
        const edited = await files.executeOffice(context, 'office.edit', { path: copy, content }, 'edit-' + name)
        expect(edited.data).toMatchObject({ saved: true })
        const reread = await host().agentFiles.executeOffice(context, 'office.inspect', { path: copy }, 'reopen-' + name)
        const { inspection } = reread.data as { inspection: OfficeContentInspection }
        expect(inspection.format).toBe(content.format)
        if (inspection.format === 'docx') expect(inspection.tables[0][3]).toEqual(['我的线索', '十位是 3。'])
        if (inspection.format === 'pptx') {
          const chart = inspection.slides[1].shapes.find(shape => shape.chart)?.chart
          const series = chart?.series.find(item => item.name === '乙线')
          expect(series?.xValues?.map(point => point.value)).toEqual([1, 6, 8])
          expect(series?.yValues?.map(point => point.value)).toEqual([1, 1, 1])
        }
        if (inspection.format === 'xlsx') {
          const values = Object.fromEntries(inspection.sheets[0].cells.map(cell => [cell.cell, cell.value]))
          expect(values).toMatchObject({ C5: 8, F5: '不够', H5: -4, E6: '若不补水，西园至少要少浇 1 畦。' })
        }
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)
