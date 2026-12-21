// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse } from 'yaml'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { workbenchReferenceLibrary } from '../../src/main/workbench/referenceLibrary'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import type { OfficeContentInspection } from '../../src/shared/workbench/officeFiles'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'

it('follows the staged reference library, opens the editable copies and runs its Office examples', async () => {
  const root = await fs.mkdtemp(path.join(process.env.GUOLING_TEST_WORKSPACE_PARENT ?? tmpdir(), 'editable-guides-'))
  const hosts: DocumentHostService[] = []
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
    const host = () => {
      const service = new DocumentHostService(path.join(root, 'journal-' + hosts.length), {}, { readOnlyFileRoots: location.readOnlyRoots })
      hosts.push(service)
      return service
    }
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
    const indexLinks = [...new Set(links(index, await read(index)))]
    const harbor = indexLinks.find(file => path.basename(file) === 'harbor.md')!
    const guides = indexLinks.filter(file => path.basename(path.dirname(file)) === 'samples')
    const packagedProjects = filters.filter(pattern => pattern.endsWith('.glx')).sort()
    expect(filters.some(pattern => pattern.endsWith('.h5component'))).toBe(false)
    const openedProjects: string[] = []
    const cold = host()
    async function checkEditableCopy(source: string, copy: string) {
      const label = path.basename(source)
      openedProjects.push(path.relative(location.referenceRoot, source).replaceAll('\\', '/'))
      const opened = await files.execute(context, 'file.read', { path: copy }, 'open-' + label)
      expect(opened.opened).toMatchObject({ writable: true })
      expect(opened.data).toMatchObject({ kind: 'glx-v2' })
      const { documentId } = opened.opened!
      const { model, revision } = await documents.internalAPI.read(documentId)
      const project = modelToProjectData(model)
      const observed = await files.execute(context, 'file.observe', { path: copy }, 'observe-' + label)
      const summary = { kind: 'glx-v2', pages: project.deck.pages.map(({ id, path, title }) => ({ id, path, title })) }
      expect(observed.data).toMatchObject({ current: summary, disk: summary, changed: false })
      if (label.startsWith('自然馆')) {
        expect(project.manifest.title).toBe('自然馆')
        expect(project.deck.pages).toHaveLength(1)
        expect(project.files['title.html']).toContain(label === '自然馆原稿.glx' ? '灯熄以后' : '灯熄之后')
      } else if (label === '纸桥实验室.glx') {
        expect(project.manifest.title).toBe('纸桥实验室')
        expect(project.deck.pages.map(page => page.path)).toEqual(['guess.html', 'trial.html', 'result.html'])
      } else {
        expect(label).toBe('雾港夜报·闭版前二十分钟.glx')
        expect(project.deck.pages).toHaveLength(1)
      }
      const page = project.deck.pages[0]!, title = page.title + '·副本'
      const runId = 'edit-' + documentId
      await documents.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
      try {
        expect(await documents.tools.execute(runId, 'rename', { name: 'project.edit', input: {
          operationId: 'rename', expectedRevision: revision, operations: [{ op: 'page.update', pageId: page.id, patch: { title } }],
        } })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      } finally { await documents.tools.stop(runId) }
      expect((await documents.saveToPath(documentId)).dirty).toBe(false)
      expect(modelToProjectData((await cold.open(copy)).model).deck.pages[0].title).toBe(title)
      expect(modelToProjectData((await cold.open(source)).model).deck.pages[0].title).toBe(page.title)
    }
    expect(guides.map(file => path.basename(file))).toEqual(expect.arrayContaining([
      'docx.md', 'glx.md', 'native-composition.md', 'pptx.md', 'xlsx.md',
    ]))
    for (const guide of [...guides, harbor]) {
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
      const assets = [...new Set(links(guide, text))].filter(file => file.endsWith('.glx')
        || file.includes(path.join('creative-production', 'quality')) || file.includes(path.join('creative-production', 'editions')))
      await Promise.all(assets.map(stage))
      const examples = assets.filter(file => /\.(glx|docx|pptx|xlsx)$/.test(file))
      expect(examples.length).toBeGreaterThan(0)
      const composition = path.basename(guide) === 'native-composition.md'
      if (composition) expect(examples.map(file => path.basename(file))).toEqual(expect.arrayContaining(['自然馆原稿.glx', '自然馆改稿.glx']))
      if (guide === harbor) expect(examples).toHaveLength(6)
      for (const source of examples) {
        const name = '副本-' + path.basename(source), copy = path.join(workspaceRoot, name)
        const copied = await files.execute(context, 'file.copy', { sources: [source], destination: '.', name }, 'copy-' + name)
        expect(copied.data).toMatchObject({ operation: { status: 'success' } })
        if (source.endsWith('.glx')) {
          await checkEditableCopy(source, copy)
          continue
        }
        const initial = await files.executeOffice(context, 'office.inspect', { path: copy }, 'inspect-' + name)
        expect(initial.data).toMatchObject({ writable: true })
        if (guide === harbor) {
          expect(initial.data).toMatchObject({ inspection: { format: path.extname(source).slice(1) } })
          continue
        }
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
    expect(openedProjects.sort()).toEqual(packagedProjects)
    expect(openedProjects).toHaveLength(4)
  } finally {
    for (const host of hosts) await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60_000)
