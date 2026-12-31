import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkImportBoundaries, scanImportBoundaries, type ImportEdge } from '../../scripts/check-g20-import-boundaries'

const root = resolve(__dirname, '../..')
const catalog = 'src/core/tools/ToolCatalog.ts'
const gateway = 'src/core/tools/DocumentToolGateway.ts'
const engine = 'src/main/workbench/execution/thin/ThinExecutionEngine.ts'
const external = 'src/main/workbench/external/ExternalMcpService.ts'
const transport = 'src/main/workbench/external/ResidentMcpServer.ts'
const sourceChain: ImportEdge[] = [
  { from: gateway, specifier: './ToolCatalog', to: catalog },
  { from: engine, specifier: '../../../../core/tools/DocumentToolGateway', to: gateway },
  { from: external, specifier: '../../../core/tools/DocumentToolGateway', to: gateway },
]

describe('S11 determined import boundaries', () => {
  it('resolves the real TypeScript source graph and preserves the domain schema source chain', () => {
    const report = scanImportBoundaries(root)
    expect(report.files).toBeGreaterThan(0)
    expect(report.edges).toBeGreaterThan(0)
    expect(report.violations).toEqual([])
  }, 60000)

  it('reports retired files and executable references, including missing modules, while allowing historical receipt display', () => {
    const sample = mkdtempSync(join(tmpdir(), 'glx-imports-'))
    try {
      for (const file of ['tsconfig.json', 'tsconfig.electron.json'])
        writeFileSync(join(sample, file), JSON.stringify({ compilerOptions: { noLib: true }, include: ['src'] }))
      mkdirSync(join(sample, 'src', 'renderer'), { recursive: true })
      mkdirSync(join(sample, 'src', 'player'), { recursive: true })
      writeFileSync(join(sample, 'src/player/unused.ts'), 'export const orphan = true')
      writeFileSync(join(sample, 'src/renderer/entry.ts'), [
        "import type { T } from '../core/course/missing'",
        "const lazy = import('@/core/publish/old.js')",
        "const make = { kind: 'course-v10' }",
        "const tool = { name: 'project.apply' }",
        "const display = receipt.toolName === 'project.apply'",
      ].join('\n'))
      writeFileSync(join(sample, 'src/call.ts'), "call('project.apply', input)")
      const issues = scanImportBoundaries(sample).violations.filter(item => item.rule === 'retired-authoring')
      expect(issues.map(item => item.detail).sort()).toEqual([
        'src/player/unused.ts',
        'src/renderer/entry.ts -> src/core/course/missing',
        'src/renderer/entry.ts -> src/core/publish/old.js',
        'src/renderer/entry.ts -> course-v10',
        'src/renderer/entry.ts -> project.apply',
        'src/call.ts -> project.apply',
      ].sort())
    } finally { rmSync(sample, { recursive: true, force: true }) }
  })

  it('reports each forbidden edge and a missing schema source edge', () => {
    const edges: ImportEdge[] = [
      sourceChain[0]!, sourceChain[1]!,
      { from: 'src/core/tools/example.ts', specifier: '../../renderer/ui/Canvas', to: 'src/renderer/ui/Canvas.tsx' },
      { from: 'src/renderer/example.ts', specifier: '../../main/localAgent/harness', to: 'src/main/localAgent/harness.ts' },
      { from: 'src/renderer/other.ts', specifier: 'node:child_process', to: null },
      { from: 'src/main/workbench/providers/OpenAIChatProvider.ts', specifier: '../../../renderer/glx/GlxSurface', to: 'src/renderer/glx/GlxSurface.tsx' },
      { from: transport, specifier: 'zod', to: null },
    ]
    const violations = checkImportBoundaries(edges, new Set([catalog, gateway, engine, external, transport,
      'src/main/workbench/providers/OpenAIChatProvider.ts',
      'src/main/workbench/providers/ChatGPTResponsesProvider.ts']))
    expect(violations.filter(value => value.rule !== 'semantic-owner').map(value => value.rule)).toEqual([
      'core-runtime', 'renderer-cli', 'renderer-cli', 'tool-schema-source', 'tool-schema-source', 'wrapper-canvas',
    ])
    expect(violations.some(value => value.detail.includes(`${external} -> ${gateway}`))).toBe(true)
    expect(violations.some(value => value.detail === `${transport} -> zod`)).toBe(true)
    // This synthetic graph omits the independently required semantic consumers.
    expect(violations).toContainEqual({ rule: 'semantic-owner', detail: `shared authoring edge missing: ${gateway} -> src/core/v2/glxDocumentModel.ts` })
    expect(violations).toContainEqual({ rule: 'semantic-owner', detail: 'shared authoring edge missing: src/main/workbench/glx/GlxV2ProjectAdapter.ts -> src/core/v2/projectEdit.ts' })
  })
})
