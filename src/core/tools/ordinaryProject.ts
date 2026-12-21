import { z } from 'zod'
import type { ModelToolCall, ToolResult } from '../../shared/workbench/tools'
import type { ComponentProjectFileCoordinator, ComponentProjectSnapshot } from '../projectFiles/componentPlatform/coordinator'
import { filePatchEdit, filePatchEdits } from './textPatchMatch'

const text = z.string().min(1)
const location = { source: z.literal('project').optional(), project: text.optional() }
const page = { ...location, offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional(),
  refresh: z.boolean().optional() }
const read = { ...page, path: text, version: text.optional() }
const write = { ...location, path: text, expectedVersion: text.optional() }

export const ordinaryProjectSchemas = {
  'file.list': z.strictObject({ ...page, path: text.optional(), query: text.optional() }),
  'file.read': z.strictObject({ ...read, query: text.optional(), full: z.boolean().optional() }),
  'file.grep': z.strictObject({ ...read, path: text.optional(), query: z.union([text, z.array(text).min(1)]) }),
  'file.patch': z.union([filePatchEdit.extend(write), filePatchEdits.extend(write)]),
  'file.write': z.strictObject({ ...write, mode: z.enum(['create', 'replace']), content: z.string() }),
}
type ProjectAction = keyof typeof ordinaryProjectSchemas
function isProjectAction(name: string): name is ProjectAction { return Object.hasOwn(ordinaryProjectSchemas, name) }

export function parseOrdinaryProjectInput(name: string, input: unknown) {
  if (!isProjectAction(name)) throw new Error('此操作不适用于工程文件')
  return ordinaryProjectSchemas[name].parse(input)
}

export function executeOrdinaryProject(files: ComponentProjectFileCoordinator, runId: string, operationId: string,
  requestDigest: string, call: ModelToolCall, preparedDocument?: ComponentProjectSnapshot): Promise<ToolResult> {
  if (!isProjectAction(call.name)) throw new Error('此操作不适用于工程文件')
  return files.execute(runId, operationId, requestDigest, call.name, call.input, undefined, preparedDocument)
}
