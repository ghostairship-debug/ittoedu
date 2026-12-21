// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { describeTools, toolCatalog } from '../../src/core/tools/ToolCatalog'
import { projectEditInputSchema, projectEditJSONSchema } from '../../src/core/v2/projectEdit'
import { containsTarget, mapMarkdownRange } from '../../src/core/tools/ToolTargets'

const schemaPropertyNames = (value: unknown): string[] => !value || typeof value !== 'object' ? []
  : Array.isArray(value) ? value.flatMap(schemaPropertyNames)
    : Object.entries(value).flatMap(([key, child]) => [
      ...(key === 'properties' && child && typeof child === 'object' ? Object.keys(child) : []), ...schemaPropertyNames(child)])

describe('G20 tool catalog and target mapping', () => {
  it('exports the executable registry as strict model schemas and manual metadata', () => {
    const tools = describeTools()
    expect(tools.map(tool => tool.name)).toEqual(toolCatalog.map(tool => tool.name))
    for (const tool of tools) {
      expect(tool.schema.type).toBe('object')
      const variants = tool.schema.oneOf ?? tool.schema.anyOf
      if (Array.isArray(variants)) {
        for (const variant of variants) {
          const resolved = typeof variant.$ref === 'string' && variant.$ref.startsWith('#/$defs/')
            ? (tool.schema.$defs as Record<string, Record<string, unknown>>)[variant.$ref.slice('#/$defs/'.length)] : variant
          expect(resolved, tool.name).toBeDefined()
          expect(resolved.type, tool.name).toBe('object')
          expect(resolved.additionalProperties, tool.name).toBe(false)
        }
      } else expect(tool.schema.additionalProperties).toBe(false)
      expect(tool.manual.label.length).toBeGreaterThan(0)
      // project.edit has an explicit idempotency key. Host-granted document identities remain internal.
      const names = schemaPropertyNames(tool.schema)
      expect(names.filter(name => /^(documentId|epoch|baseRevision|grantId)$/.test(name))).toEqual([])
      expect(names.filter(name => name === 'operationId')).toEqual(tool.name === 'project.edit' ? ['operationId'] : [])
    }
    expect(describeTools(['component.package', 'object.insert', 'object.update', 'project.apply'])).toEqual([])
    expect(describeTools(['project.edit'])).toMatchObject([{ name: 'project.edit', schema: projectEditJSONSchema }])
    const resize = { op: 'block.resize', blockId: 'chart', w: 180, h: 120 }
    const request = { operationId: 'resize-chart', expectedRevision: 1, operations: [resize] }
    expect(projectEditInputSchema.parse(request)).toEqual(request)
    expect(projectEditInputSchema.safeParse({ ...request, operations: [{ ...resize, w: -1 }] }).success).toBe(false)
    expect(projectEditInputSchema.safeParse({ ...request, projectId: 'forged' }).success).toBe(false)
    expect(projectEditInputSchema.safeParse({ ...request, operations: [{ ...resize, projectId: 'forged' }] }).success).toBe(false)
    const surface = { kind: 'course-surface' as const, surfaceId: 'start', stateId: 'current' }
    expect(containsTarget(surface, { ...surface, surfaceId: 'other' })).toBe(false)
    expect(containsTarget(surface, { ...surface, stateId: 'other' })).toBe(false)
    expect(containsTarget(surface, { ...surface })).toBe(true)
  })

  it('maps proven disjoint edits and refuses overlap or ambiguous edits', () => {
    const range = { kind: 'markdown-range' as const, from: 3, to: 6 }
    expect(mapMarkdownRange('abcDEFghi', 'a-long-bcDEFghi', range)).toEqual({ ...range, from: 9, to: 12 })
    expect(mapMarkdownRange('abcDEFghi', 'abcDEF-more', range)).toEqual(range)
    expect(() => mapMarkdownRange('abcDEFghi', 'abcDE!Fghi', range)).toThrow('重叠')
    expect(mapMarkdownRange('abcDEFghi', '!abcDEFghi!', range)).toEqual({ ...range, from: 4, to: 7 })
    expect(() => mapMarkdownRange('aaaa', 'aaaaa', { kind: 'markdown-range', from: 1, to: 2 })).toThrow('不唯一')
  })
})
