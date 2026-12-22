import { z } from 'zod'
import { officeFileKinds, textFileKinds } from './ordinaryTools'
import { filePatchEdit, filePatchEdits } from './textPatchMatch'

const text = z.string().min(1)
const location = { source: z.literal('project').optional(), project: text.optional() }
const page = { ...location, offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional(),
  refresh: z.boolean().optional() }
const read = { ...page, path: text, version: text.optional() }
const write = { ...location, path: text, expectedVersion: text.optional() }

export const ordinaryProjectSchemas = {
  'file.list': z.strictObject({ ...page, path: text.optional(), query: text.optional() }),
  'file.read': z.union([
    z.strictObject({ ...read, query: text.optional(), full: z.boolean().optional() }),
    z.strictObject({ ...location, source: z.literal('project'), section: z.enum(['deck', 'canvas', 'bindings']) }),
  ]),
  'file.grep': z.strictObject({ ...read, path: text.optional(), query: z.union([text, z.array(text).min(1)]) }),
  'file.patch': z.union([filePatchEdit.extend(write), filePatchEdits.extend(write)]),
  'file.write': z.union([
    z.strictObject({ ...write, mode: z.enum(['create', 'replace']), kind: z.enum(textFileKinds).optional(), content: z.string() }),
    z.strictObject({ ...location, path: text.regex(new RegExp(`\\.(${officeFileKinds.join('|')})$`, 'i')), mode: z.literal('create'), kind: z.enum(officeFileKinds).optional(),
      content: z.literal('').optional(), from: text.optional() }),
  ]),
}
type ProjectAction = keyof typeof ordinaryProjectSchemas
function isProjectAction(name: string): name is ProjectAction { return Object.hasOwn(ordinaryProjectSchemas, name) }

export function parseOrdinaryProjectInput(name: string, input: unknown) {
  if (!isProjectAction(name)) throw new Error('此操作不适用于工程文件')
  return ordinaryProjectSchemas[name].parse(input)
}
